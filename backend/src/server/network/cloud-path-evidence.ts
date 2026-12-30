import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'

// Optional input from the authorized field qualification process. The app never
// writes it. The producer publishes by atomic rename, without credentials or IDs
// for subscribers. Ownership is checked before parsing, including on the open fd.
export async function readFieldEvidence(site: string): Promise<unknown> {
  if (!/^c[a-z0-9]{24}$/.test(site)) throw Error('SITE')
  const dir = '/etc/hadramout-cloud'
  const directory = await lstat(dir)
  if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o022)) throw Error('OWNER')
  const path = dir + '/' + site + '.json'
  const stat = await lstat(path)
  // Seven days at 60 s, two paths and both services with packet counters.
  if (!stat.isFile() || stat.size < 1 || stat.size > 8 * 1024 * 1024 ||
    stat.uid !== 0 || (stat.mode & 0o022) || stat.nlink !== 1) throw Error('RECORD')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await file.stat()
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.ctimeMs !== stat.ctimeMs ||
      opened.uid !== 0 || (opened.mode & 0o022) || !opened.isFile()) throw Error('REPLACED')
    const bytes = Buffer.alloc(stat.size)
    let n = 0
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n)
      if (!bytesRead) throw Error('INCOMPLETE')
      n += bytesRead
    }
    if ((await file.stat()).ctimeMs !== stat.ctimeMs) throw Error('REPLACED')
    return JSON.parse(bytes.toString('utf8'))
  } finally {
    await file.close()
  }
}

export function receiptExpiry(raw: string | null, now: number) {
  try {
    const event = JSON.parse(raw ?? 'null')
    if (event.source === 'agent-v1' && event.outcome === 'reply' &&
      Number.isSafeInteger(event.at) && event.at <= now &&
      Number.isSafeInteger(event.checkedThrough) && event.checkedThrough > now &&
      event.checkedThrough <= event.at + 180000) return event.checkedThrough as number
  } catch {
    // Measurements from earlier versions carry no qualified health receipt.
  }
  return 0
}
