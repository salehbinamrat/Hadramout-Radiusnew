'use client'
import { useState } from 'react'

const apps = {
  admin: 'الإدارة',
  customer: 'المشترك',
  agent: 'الوكيل',
  collector: 'المحصل',
  technician: 'الفني',
}
export async function probeApp(origin: string, role: keyof typeof apps) {
  if (!origin.startsWith('https://') || window.location.origin !== origin)
    return 'افتح اللوحة عبر النطاق السحابي المحفوظ أولًا.'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6500)
  const start = performance.now()
  try {
    const response = await fetch('/api/public/mobile-connection?role=' + role, {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      mode: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (response.headers.get('cf-mitigated') === 'challenge') return 'تحدي تفاعلي يعترض طلب التطبيق.'
    if (response.status === 429) return 'بلغت حد الفحص. انتظر قبل الإعادة.'
    if (!response.ok) return 'تعذّرت الخدمة برمز ' + response.status
    if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || ''))
      return 'استجابة غير متوافقة. راجع صفحات التحقق.'
    if (
      !/\bno-store\b/i.test(response.headers.get('cache-control') || '') ||
      response.headers.get('cf-cache-status') === 'HIT'
    )
      return 'تحقق من منع تخزين استجابة الخدمة.'
    const data = await response.json()
    if (
      data?.success !== true ||
      data.product !== 'hadramout-radius' ||
      data.apiVersion !== 1 ||
      data.role !== role ||
      data.databaseReady !== true ||
      data.cloudOrigin !== origin ||
      !/^[a-f0-9]{64}$/.test(data.installation)
    )
      return 'تعذّر إثبات هوية الخدمة وتوافقها مع التطبيق.'
    if (data.loginConfigured !== true) return 'خدمة الدخول غير مهيأة.'
    return 'استجابة متوافقة خلال ' + Math.round(performance.now() - start) + ' مللي ثانية'
  } catch {
    return controller.signal.aborted ? 'انتهت مهلة الفحص.' : 'تعذر الاتصال الآمن أو حدثت إعادة توجيه.'
  } finally {
    clearTimeout(timer)
  }
}
export function CloudAppProbe({ origin }: { origin: string }) {
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<string[]>([])
  async function check() {
    if (busy) return
    setBusy(true)
    setRows([])
    try {
      if (!origin.startsWith('https://') || window.location.origin !== origin) {
        setRows(['افتح اللوحة عبر نطاق HTTPS العام المعتمد على الخادم لإجراء الفحص.'])
        return
      }
      for (const role of Object.keys(apps) as (keyof typeof apps)[]) {
        const message = await probeApp(origin, role)
        setRows((old) => [...old, apps[role] + ' · ' + message])
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="rounded-xl border border-border bg-card p-4 text-sm">
      <summary>فحص الوصول الخارجي للتطبيقات الخمسة</summary>
      <p className="my-3 text-muted-foreground">
        يفحص استجابة الخدمة عبر عنوان هذه اللوحة دون إرسال جلسة الإدارة. يظل الدخول الفعلي بحاجة إلى اختبار من
        التطبيق.
      </p>
      <button
        disabled={busy}
        onClick={check}
        className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
      >
        {busy ? 'جارٍ الفحص…' : 'فحص واجهات التطبيقات'}
      </button>
      <ul className="mt-3 space-y-2" aria-live="polite">
        {rows.map((row) => (
          <li key={row}>{row}</li>
        ))}
      </ul>
    </details>
  )
}
