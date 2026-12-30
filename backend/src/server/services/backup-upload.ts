import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { BackupCheckError, BackupLimitError, BackupSpaceError, bounded, checkSpace, maxArchiveBytes, openScratchFile, sink } from '../crypto/backup-stream.ts'

import busboy from 'next/dist/compiled/busboy/index.js'

export class InvalidArchive extends BackupCheckError {
  constructor() { super('أرفق ملف SQL أو GZ أو ENC واحدًا كاملًا وغير فارغ.') }
}

export function uploadFailure(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (error instanceof BackupSpaceError || code === 'ENOSPC' || code === 'EDQUOT') {
    return { status: 507, message: new BackupSpaceError().message }
  }
  if (error instanceof BackupCheckError) {
    const status = error instanceof BackupLimitError ? 413 : error instanceof InvalidArchive ? 400 : 422
    return { status, message: error.message }
  }
  if (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR') {
    return { status: 422, message: 'تعذّر فك ضغط الملف. تأكد من اكتمال النسخة وصحة تنسيقها.' }
  }
  return { status: 422, message: 'تعذّر إتمام فحص النسخة. تحقّق من جاهزية قاعدة الاختبار المعزولة على الخادم.' }
}

export async function saveBackupUpload(request: Request, dir: string, out: FileHandle) {
  const maxBody = maxArchiveBytes + 65536
  const contentType = request.headers.get('content-type') ?? ''
  if (Number(request.headers.get('content-length')) > maxBody) throw new BackupLimitError()
  if (!request.body || !/^multipart\/form-data;/i.test(contentType)) throw new InvalidArchive()
  const bytes = bounded(dir, maxBody)
  let parser: ReturnType<typeof busboy>
  try {
    parser = busboy({
      headers: { 'content-type': contentType },
      limits: { files: 1, fields: 0, parts: 2, fileSize: maxArchiveBytes + 1 },
    })
  } catch {
    throw new InvalidArchive()
  }
  let suffix = ''
  let invalid = false
  let failure: unknown
  let saving: Promise<void> | undefined
  for (const event of ['filesLimit', 'fieldsLimit', 'partsLimit']) {
    parser.on(event, () => { invalid = true })
  }
  parser.on('file', (field: string, file: Readable, info: { filename: string }) => {
    const name = info.filename?.toLowerCase() ?? ''
    // The legacy endpoint consumes 'file' and writes to the live database.
    // Use a different field so mixed client/server releases fail closed in both directions.
    if (field !== 'preview' || saving || name.endsWith('.tar.gz') || !/\.(sql|gz|enc)$/.test(name)) {
      invalid = true
      file.resume()
      return
    }
    suffix = name.slice(name.lastIndexOf('.'))
    file.on('limit', () => { failure = new BackupLimitError() })
    saving = pipeline(file, bounded(dir, maxArchiveBytes), sink(out)).catch(error => {
      failure ??= error
      parser.destroy(error)
    })
  })
  try {
    await pipeline(Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0]), bytes, parser)
  } catch (error) {
    failure ??= error
  } finally {
    await saving
  }
  if (failure instanceof BackupCheckError || (failure as NodeJS.ErrnoException)?.code) throw failure
  if (failure || !suffix || invalid || !(await out.stat()).size) throw new InvalidArchive()
  return suffix
}

// The deployed backend is one PM2 worker. The db_backup lease serializes calls.
// Hold one anonymous descriptor between requests, never a named SQL file. A
// restart, idle timeout or failed write discards it. No partial file is verified.
const partBytes = 4 * 1024 * 1024
type Upload = {
  owner: string, id: string, suffix: string, size: number, received: number,
  file: FileHandle, expiry?: NodeJS.Timeout
}
let pending: Upload | undefined

async function discard() {
  const previous = pending
  pending = undefined
  if (previous) {
    clearTimeout(previous.expiry)
    await previous.file.close()
  }
}

export async function receiveBackupPart(request: Request, owner: string, command: string) {
  const start = /^start (sql|gz|enc) ([1-9]\d{0,10})$/.exec(command)
  const next = /^(append|verify|save) ([0-9a-f-]{36}) ([1-9]\d{0,10})$/.exec(command)
  if (start) {
    const size = Number(start[2])
    if (size > maxArchiveBytes) throw new BackupLimitError()
    if (pending && pending.owner !== owner) throw new BackupCheckError('هناك نسخة أخرى قيد الرفع. حاول لاحقًا.')
    await discard()
    await checkSpace(tmpdir(), size)
    pending = { owner, id: randomUUID(), suffix: '.' + start[1], size, received: 0, file: await openScratchFile(tmpdir()) }
  } else if (!next || !pending || pending.owner !== owner || pending.id !== next[2] || pending.received !== Number(next[3])) {
    throw new BackupCheckError('انتهت مهلة الرفع أو تغيّر ترتيب الأجزاء. أعد رفع النسخة من البداية.')
  }

  const upload = pending
  clearTimeout(upload.expiry)
  try {
    const remaining = upload.size - upload.received
    if (next && next[1] !== 'append') {
      // Next.js can expose an empty ReadableStream for a bodyless POST.
      if (remaining !== 0 || Number(request.headers.get('content-length')) > 0 ||
          request.headers.has('transfer-encoding')) throw new InvalidArchive()
      pending = undefined // consume exactly once, even if validation subsequently fails
      return { file: upload.file, suffix: upload.suffix, save: next[1] === 'save' }
    }
    if (!request.body || !remaining || request.headers.get('content-type') !== 'application/octet-stream') {
      throw new InvalidArchive()
    }
    const expected = Math.min(partBytes, remaining)
    const body = Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0])
    await pipeline(body, bounded(tmpdir(), expected), sink(upload.file, upload.received), {
      signal: AbortSignal.timeout(120_000),
    })
    upload.received += expected
    if ((await upload.file.stat()).size !== upload.received) throw new InvalidArchive()
    upload.expiry = setTimeout(() => {
      if (pending === upload) void discard().catch(() => {})
    }, 120_000).unref()
    return { uploadId: upload.id, received: upload.received }
  } catch (error) {
    await discard()
    throw error
  }
}
