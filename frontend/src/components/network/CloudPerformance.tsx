'use client'
import { useState } from 'react'

export type Measurement = {
  sample: { at: number; outcome: string; ms: number; dbMs: number; ramTotal?: number; ramUsed?: number }
  summary: {
    n: number
    answered: number
    timeouts: number
    p50: number | null
    p95: number | null
    p99: number | null
    variation: number | null
    cpu: number | null
    bytes: { rx: number; tx: number; bytesDuration: number } | null
  }
  truncated: boolean
}
type Peer = {
  lastVerifiedAt: string | null
  age: number | null
  authenticated: boolean
  accounting: boolean
  route: boolean
}
export function CloudPerformance({
  sites,
  busy,
  now,
  measure,
}: {
  sites: Peer[]
  busy: boolean
  now: number
  measure: (window: string) => Promise<Measurement | undefined>
}) {
  const [period, setPeriod] = useState('168')
  const [result, setResult] = useState<Measurement>()
  const fresh = sites.filter((s) => {
    const elapsed = now - Date.parse(s.lastVerifiedAt || '')
    return (
      s.route &&
      s.authenticated &&
      s.age !== null &&
      s.age >= 0 &&
      elapsed >= 0 &&
      elapsed + s.age * 1000 <= 180000
    )
  })
  const { sample: r, summary: s } = result || {}
  const mb = (n: number) => (n / 1048576).toLocaleString('ar', { maximumFractionDigits: 3 })
  return (
    <section className="hr-step" aria-label="مختبر أداء الربط السحابي">
      <h3>مختبر أداء الربط السحابي</h3>
      <div className="hr-status-grid">
        <div className="hr-status-box">
          <small>المواقع</small>
          <strong>{sites.length}</strong>
        </div>
        <div className="hr-status-box">
          <small>إدارة مؤكدة حديثًا</small>
          <strong>{fresh.length}</strong>
        </div>
        <div className="hr-status-box">
          <small>محاسبة مثبتة في الفحص</small>
          <strong>{fresh.filter((x) => x.accounting).length}</strong>
        </div>
      </div>
      <div className="hr-actions">
        <label>
          فترة المقارنة{' '}
          <select
            value={period}
            disabled={busy}
            onChange={(e) => {
              setPeriod(e.target.value)
              setResult(undefined)
            }}
          >
            <option value="1">ساعة</option>
            <option value="24">يوم</option>
            <option value="168">أسبوع</option>
          </select>
        </label>
        <button
          disabled={busy}
          onClick={async () => {
            setResult(undefined)
            setResult(await measure(period))
          }}
        >
          اختبار الأداء
        </button>
      </div>
      <small>
        فحص واحد من الخادم إلى وكيل البوابة. يشمل تشغيل المساعد والاتصال المشفّر. لا يقيس زمن مصادقة الكروت.
      </small>
      {s && r && (
        <div aria-live="polite">
          <small>
            آخر فحص {new Date(r.at).toLocaleString('ar')} {result?.truncated && '· آخر 512 محاولة'}
          </small>
          <div className="hr-status-grid">
            <div className="hr-status-box">
              <small>{r.outcome === 'reply' ? 'رد الوكيل' : 'محاولة غير مكتملة'}</small>
              <strong dir="ltr">{r.ms} ms</strong>
            </div>
            <div className="hr-status-box">
              <small>قاعدة البيانات</small>
              <strong dir="ltr">{r.dbMs} ms</strong>
            </div>
            <div className="hr-status-box">
              <small>ردود موثقة</small>
              <strong>
                {s.answered} من {s.n}
              </strong>
            </div>
            <div className="hr-status-box">
              <small>مهل مؤكدة</small>
              <strong>{s.timeouts}</strong>
            </div>
          </div>
          {s.p50 != null && (
            <p dir="ltr">
              P50 {s.p50} ms · P95 {s.p95} ms · P99 {s.p99} ms
            </p>
          )}
          {s.variation != null && <p>متوسط التغير بين الردود المتتابعة {s.variation} مللي ثانية</p>}
          {s.bytes && (
            <p>
              حركة نظير الخادم خلال {Math.round(s.bytes.bytesDuration / 1000)} ثانية مقاسة · استقبال{' '}
              {s.bytes.rx} بايت · إرسال {s.bytes.tx} بايت
            </p>
          )}
          {r.ramTotal != null && r.ramUsed != null && (
            <p>
              ذاكرة البوابة {mb(r.ramUsed)} من {mb(r.ramTotal)} ميبيبايت
            </p>
          )}
          {s.cpu != null && <p>متوسط استخدام معالج البوابة بين الفحصين {s.cpu}٪</p>}
          <details>
            <summary>عرض التوصية</summary>
            {r.outcome !== 'reply' ? (
              <p>تحقق من المساعد والنفق ومن استجابة الوكيل أولًا.</p>
            ) : fresh.length < sites.length ? (
              <p>أعد فحص المواقع التي لم يتأكد اتصال إدارتها حديثًا.</p>
            ) : fresh.some((x) => !x.accounting) ? (
              <p>تحقق من وصول المحاسبة قبل التفكير في التحويل.</p>
            ) : null}
            <p>
              البيانات غير كافية لاختيار أفضل مسار. يتطلب التحويل قياسات متكافئة للموقع نفسه وإثبات العزل
              والمصادقة والمحاسبة عبر البديل.
            </p>
          </details>
        </div>
      )}
    </section>
  )
}
