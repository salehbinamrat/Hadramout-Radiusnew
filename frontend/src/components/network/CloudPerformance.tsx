'use client'
import { useEffect, useState } from 'react'

type PathMetrics = {
  auth: number
  accounting: number
  loss: number
  timeouts: number
  accountingTimeouts: number
  recovery: number | null
  variation: number
}
type Comparison =
  | { decision: 'insufficient'; advice: string }
  | {
      decision: 'review' | 'keep'
      advice: string
      secondary: string
      expires: number
      current: PathMetrics
      alternate: PathMetrics
      slots: number
      interval: number
      minimumGainMs: number
      at: number
    }
export type Measurement = {
  comparison?: Comparison
  serverTime?: number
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
function Advice({ result, requested }: { result: Measurement; requested: number }) {
  const data = result.comparison
  const [expired, expire] = useState(false)
  const deadline = data && data.decision !== 'insufficient' && result.serverTime
    ? requested + data.expires - result.serverTime : 0
  useEffect(() => {
    if (!deadline) return
    // Count only server-confirmed time, less transport delay. Hide the advice
    // when the browser leaves the foreground and the record may have changed.
    const timer = setTimeout(() => expire(true), Math.max(0, deadline - performance.now()))
    const hide = () => { if (document.hidden) expire(true) }
    document.addEventListener('visibilitychange', hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [deadline])
  if (!data) return <p>البيانات غير كافية لاختيار أفضل مسار. اختر موقعًا وأعد اختبار الأداء لمراجعة قياساته.</p>
  if (data.decision === 'insufficient') return <p>{data.advice}</p>
  if (expired || !deadline || deadline <= performance.now()) return <p>انتهت صلاحية المقارنة. أعد اختبار الأداء.</p>
  return (
    <>
      <p>سجل ميداني حتى {new Date(data.at).toLocaleString('ar')} · {data.slots} عينة لكل خدمة ومسار بفاصل {data.interval / 1000} ثانية.</p>
      <div className="hr-status-grid">
        {[data.current, data.alternate].map((path, i) => (
          <div key={i} className="hr-status-box">
            <strong>{i ? 'البديل · ' + data.secondary : 'المسار الحالي'}</strong>
            <small>زمن المصادقة P95 · {path.auth} مللي ثانية</small>
            <small>زمن المحاسبة P95 · {path.accounting} مللي ثانية</small>
            <small>فقد الحزم {path.loss.toLocaleString('ar', { maximumSignificantDigits: 3 })}٪ · متوسط تغيّر زمن المصادقة {path.variation} مللي ثانية</small>
            <small>مهل المصادقة {path.timeouts} · مهل المحاسبة {path.accountingTimeouts}</small>
            {path.recovery != null && <small>متوسط استعادة المصادقة {path.recovery / 1000} ثانية</small>}
          </div>
        ))}
      </div>
      <p>{data.advice} الحد المطلوب لتحسن المصادقة {data.minimumGainMs} مللي ثانية.</p>
      <small>مقارنة للقراءة فقط. لم تتغير البوابة أو مسارات الإنترنت.</small>
    </>
  )
}

export function CloudPerformance({
  selected,
  sites,
  busy,
  now,
  measure,
}: {
  selected?: string
  sites: Peer[]
  busy: boolean
  now: number
  measure: (window: string) => Promise<Measurement | undefined>
}) {
  const [period, setPeriod] = useState('168')
  const [result, setResult] = useState<Measurement>()
  const [requested, setRequested] = useState(0)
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
          فترة قياس الوكيل{' '}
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
            setRequested(performance.now())
            setResult(await measure(period))
          }}
        >
          اختبار الأداء
        </button>
      </div>
      <small>
        فحص واحد من الخادم إلى وكيل البوابة. يشمل تشغيل المساعد والاتصال المشفّر. لا يقيس زمن مصادقة الكروت.
      </small>
      {selected && <small>تُراجع قياسات الراديوس المستقلة للموقع {selected} عند توفر سجل ميداني معتمد.</small>}
      {s && r && result && (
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
            ) : !selected && fresh.length < sites.length ? (
              <p>أعد فحص المواقع التي لم يتأكد اتصال إدارتها حديثًا.</p>
            ) : !selected && fresh.some((x) => !x.accounting) ? (
              <p>تحقق من وصول المحاسبة قبل التفكير في التحويل.</p>
            ) : null}
            <Advice result={result} requested={requested} />
          </details>
        </div>
      )}
    </section>
  )
}
