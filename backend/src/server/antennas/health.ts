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
