import { apiAdmin, ApiError } from './api/client'

const MiB = 1024 * 1024
const telegramPart = 45 * MiB
const chunk = 4 * MiB
const maxSize = (8192 + 64) * MiB

type Selection = { name: string, content: Blob, count: number, format: string }
type Proof = {
  success: boolean, verified: boolean, applied: boolean, savedFilename?: string,
  sha256: string, schema: string, counts: { subscribers: number, invoices: number, payments: number }
}

export function selectBackup(files: File[]): Selection {
  if (!files.length) throw new Error('اختر ملف النسخة أولًا.')
  let name = files[0].name
  let content: Blob = files[0]
  const split = /^(.+)\.part(\d{2,3})$/i
  const first = split.exec(name)
  if (files.length > 1 || first) {
    if (!first) throw new Error('اختر نسخة واحدة أو جميع أجزاء نسخة واحدة من تيليجرام.')
    name = first[1]
    const ordered = files.map(file => {
      const part = split.exec(file.name)
      if (part?.[1] !== name) throw new Error('اختر أجزاء النسخة نفسها فقط.')
      return { number: Number(part[2]), file }
    }).sort((a, b) => a.number - b.number)
    if (ordered.length < 2) throw new Error('هذه النسخة مجزأة. اختر جميع أجزائها معًا بدءًا من part01.')
    ordered.forEach(({ number, file }, i) => {
      if (i && number === ordered[i-1].number) throw new Error('أحد الأجزاء مكرر. اختر كل جزء مرة واحدة.')
      if (number !== i + 1) throw new Error('جزء مفقود من النسخة. اختر الجزء رقم ' + (i + 1) + ' مع بقية الأجزاء.')
      if (!file.size || file.size > telegramPart || (i < ordered.length - 1 && file.size !== telegramPart)) {
        throw new Error('حجم أحد الأجزاء غير صحيح. أعد تنزيله من البوت.')
      }
    })
    // Blob slices preserve binary contents without reading all parts into JS memory.
    content = new Blob(ordered.map(part => part.file))
  }
  if (!content.size) throw new Error('ملف النسخة فارغ. أعد تنزيله.')
  if (content.size > maxSize) throw new Error('النسخة أكبر من الحد المسموح به للرفع.')
  if (/\.tar\.gz$/i.test(name)) throw new Error('هذا أرشيف إعدادات. استخدم صفحة نسخ FreeRADIUS إذا كان خاصًا بها.')
  const format = /\.(sql|gz|enc)$/i.exec(name)?.[1].toLowerCase()
  if (!format) throw new Error('اختر نسخة قاعدة بيانات بصيغة SQL أو SQL.GZ أو ENC.')
  return { content, name, count: files.length, format }
}

async function send<T>(command: string, signal: AbortSignal, body?: Blob) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) abort()
  signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, body ? 150_000 : 330_000)
  try {
    return await apiAdmin<T>('/api/backup/restore', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: controller.signal, body,
      headers: { 'X-Backup-Upload': command, ...(body && { 'Content-Type': 'application/octet-stream' }) },
    })
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

export async function uploadBackup(selection: Selection, save: boolean, signal: AbortSignal,
  progress: (received: number) => void) {
  const { content, format } = selection
  let id = ''
  for (let offset = 0; offset < content.size; offset += chunk) {
    const end = Math.min(offset + chunk, content.size)
    const command = offset ? 'append ' + id + ' ' + offset : 'start ' + format + ' ' + content.size
    const ack = await send<{ uploadId: string, received: number }>(command, signal, content.slice(offset, end))
    if (!ack || !/^[a-f0-9-]{36}$/.test(ack.uploadId) || (id && id !== ack.uploadId) || ack.received !== end) {
      throw new Error('لم يؤكد الخادم استلام الجزء المطلوب. أعد المحاولة.')
    }
    id = ack.uploadId
    progress(end)
  }
  const proof = await send<Proof>((save ? 'save ' : 'verify ') + id + ' ' + content.size, signal)
  if (proof?.success !== true || proof.verified !== true || proof.applied !== false ||
      !/^[a-f0-9]{64}$/.test(proof.sha256) || !/^[a-f0-9]{64}$/.test(proof.schema) ||
      ![proof.counts?.subscribers, proof.counts?.invoices, proof.counts?.payments].every(n => Number.isSafeInteger(n) && n >= 0) ||
      (save ? !proof.savedFilename?.endsWith('.sql.gz.enc') : Boolean(proof.savedFilename))) {
    throw new Error('تعذّر إثبات نتيجة الفحص أو الحفظ. راجع السجل قبل إعادة المحاولة.')
  }
  return proof
}

export function backupError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'انتهت الجلسة. سجّل الدخول مجددًا.'
    if (error.status === 403) return 'لا تملك صلاحية رفع نسخة قاعدة البيانات.'
    if (error.status === 413) return 'تجاوز الملف حد الحجم المسموح به في مسار الرفع أو بعد فك الضغط.'
    if (error.status === 504 || error.status === 524) return 'انتهت مهلة الاتصال بالخادم. راجع السجل قبل إعادة المحاولة.'
    return error.message
  }
  if (error instanceof SyntaxError) return 'تعذّرت قراءة رد الخادم. تحقّق من جلسة الدخول.'
  if (error instanceof TypeError || error instanceof DOMException) {
    return 'تعذّر استكمال الرفع. تحقق من الاتصال واكتمال تنزيل الملف، وراجع السجل قبل إعادة المحاولة.'
  }
  return error instanceof Error ? error.message : 'تعذّر رفع النسخة. أعد المحاولة.'
}
