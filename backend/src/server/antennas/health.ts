import { Denied, pin, type Settings } from './policy.ts'
import type { Last } from './worker.ts'

const faults: Record<string, string> = {
  REFUSED: 'رفض الجهاز اتصال SSH. تحقق من المنفذ وتشغيل الخدمة.',
  ROUTE: 'مسار الإدارة غير متاح. راجع الربط ومسار العودة من العامل.',
  TIMEOUT: 'انتهت مهلة اتصال الإدارة. تحقق من المسار والمنفذ وجدار الحماية.',
  SSH: 'تعذر اتصال الإدارة عبر SSH. تحقق من الخدمة والمسار.',
  AUTH: 'رفض الجهاز بيانات الدخول بعد التحقق من البصمة.',
  STATUS: 'تعذرت قراءة حالة airOS. راجع دعم أوامر القراءة.',
  FINGERPRINT: 'تغيّرت بصمة SSH. أوقف التحكم حتى المطابقة عبر قناة موثوقة.',
  IDENTITY: 'لم تثبت هوية الجهاز أو اختلف عنوانه الفيزيائي.',
  UNSUPPORTED: 'الطراز أو إصدار البرنامج غير مدعوم.',
  POLICY: 'منع نطاق السماح أو مسار الموقع الاتصال. صحّح الإعداد ثم أعد الفحص.',
  DUPLICATE: 'هوية الجهاز مرتبطة بسجل آخر.',
}
export function fault(code?: string | null) {
  return code ? (Object.hasOwn(faults, code) ? faults[code] : 'تعذّر التحقق من حالة الإدارة.') : undefined
}
export function failedConnection(error: unknown): never {
  const code = error instanceof Error && Object.hasOwn(faults, error.message) ? error.message : 'SSH'
  throw new Denied(faults[code], 409)
}
export const alive = (at: number, now: number) =>
  Number.isFinite(at) && at > 0 && at <= now && now - at < 45000
export function managementReady(
  node: {
    routerId?: string
    state: string
    mac?: string | null
    fingerprint: string
    request?: string | null
  },
  cfg: Settings,
  m: Last,
  now: number,
) {
  return (
    (node.routerId !== 'airOS-local' || cfg.routeStamp === 'local') &&
    node.state === 'ONLINE' &&
    !node.request &&
    !!node.mac &&
    !cfg.pingOnly &&
    pin.safeParse(node.fingerprint).success &&
    !m.issue &&
    m.ssh === true &&
    typeof m.collectedAt === 'number' &&
    m.collectedAt <= now &&
    now - m.collectedAt <= Math.min(90000, cfg.poll * 1500)
  )
}

// Project only an authenticated sample newer than this owner's binding. Never
// expose device identifiers, raw output or an AP client's RSSI as radio RSSI.
export function ownerReading(
  value: unknown,
  since: Date,
  state: string,
  config: unknown,
  heartbeat: number,
  now: number,
) {
  if (!alive(heartbeat, now) || !value || typeof value !== 'object' || Array.isArray(value)) return null
  const m = value as Record<string, unknown>
  const at = m.collectedAt
  const poll = (config as { poll?: unknown } | null)?.poll ?? 60
  if (
    typeof poll !== 'number' ||
    !Number.isInteger(poll) ||
    poll < 30 ||
    poll > 3600 ||
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    at < +since ||
    at > now ||
    now - at > poll * 1500
  )
    return null
  const ssh = m.ssh === true && state === 'ONLINE' && !m.issue
  const fallback = state === 'DEGRADED' && m.ssh === false && m.snmp === true && m.snmpFallback === true
  if (!ssh && !fallback) return null
  const metrics: Record<string, number> = {}
  for (const field of ssh
    ? ['signal', 'noise', 'ccq', 'quality', 'capacity', 'txRate', 'rxRate', 'txMbps', 'rxMbps', 'uptime']
    : ['snmpSignal', 'snmpNoise', 'uptime']) {
    const n = m[field]
    if (typeof n !== 'number' || !Number.isFinite(n)) continue
    if (field === 'signal' && (m.mode !== 'Station' || m.associated !== true)) continue
    if ((field === 'signal' || field === 'snmpSignal') && (n >= 0 || n < -130)) continue
    metrics[field] = n
  }
  return { at: new Date(at), metrics }
}
