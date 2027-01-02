import { execFile } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import { ensure, InterfaceInspectionUnavailable } from './policy.ts'
const run = promisify(execFile)
export async function verifySourceRoute(path: { source: string; device: string }, address: string) {
  let interfaces: ReturnType<typeof networkInterfaces>
  try {
    interfaces = networkInterfaces()
  } catch {
    throw new InterfaceInspectionUnavailable()
  }
  ensure(
    interfaces[path.device]?.some((i) => i.family === 'IPv4' && !i.internal && i.address === path.source),
    'لا يتوفر مصدر الإدارة المثبّت على واجهة الموقع.',
    409,
  )
  let result
  try {
    const { stdout } = await run('/usr/sbin/ip', ['-j', '-4', 'route', 'get', address, 'from', path.source], {
      timeout: 1500,
      maxBuffer: 8192,
      env: { NODE_ENV: process.env.NODE_ENV, LC_ALL: 'C' },
    })
    result = JSON.parse(stdout)
  } catch {
    result = null
  }
  ensure(
    Array.isArray(result) &&
      result.length === 1 &&
      result[0]?.dev === path.device &&
      result[0].dst === address,
    'لم يثبت مسار الإدارة من العامل. افحص التوجيه والعودة.',
    409,
  )
  return path.source
}
