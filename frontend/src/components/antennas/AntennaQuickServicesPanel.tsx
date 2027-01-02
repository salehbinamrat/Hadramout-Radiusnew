'use client'
import { useState, useEffect, useRef, type FormEvent } from 'react'
import { RadioTower, RefreshCw, Timer, Power, Plus, Pencil } from 'lucide-react'
import { FieldComparison } from './FieldComparison'
import { ApiError, apiAdmin } from '@/lib/api'

const states = {
  ONLINE: 'متصل',
  BLOCKED: 'محظور',
  DEGRADED: 'إدارة غير مؤكدة',
  OFFLINE: 'غير متصل',
  UNKNOWN: 'تعذر التحقق',
  REBOOTING: 'جارٍ إعادة التشغيل',
}
const colors = {
  BLOCKED: '#9f1239',
  DEGRADED: '#b45309',
  ONLINE: '#047857',
  OFFLINE: '#b91c1c',
  UNKNOWN: '#475569',
  REBOOTING: '#1d4ed8',
}
const modes = {
  minutes: 'بعد دقائق',
  hours: 'بعد ساعات',
  once: 'مرة واحدة',
  daily: 'يوميًا',
  weekly: 'أسبوعيًا',
  days: 'كل عدد من الأيام',
}
const messages: Record<string, string> = {
  SENT: 'تم إرسال الأمر، بانتظار عودة الجهاز',
  FAILED: 'تعذر تنفيذ إعادة التشغيل، راجع الهوية والاتصال والصلاحيات',
  UNKNOWN: 'تم إرسال الأمر وتعذر تأكيد إعادة التشغيل.',
  CONFIRMED: 'تأكد بدء دورة تشغيل جديدة',
  SAVED: 'تم حفظ المؤقت',
}
type NodeCard = {
  id: string
  name: string
  routerId: string
  link: string
  fingerprint?: string
  model?: string
  firmware?: string
  build?: string
  assignable?: boolean
  detail?: string
  ping?: boolean | null
  pingOnly?: boolean
  mode?: string
  stations?: { mac: string; signal: number | null }[]
  area: string
  address: string
  port: number
  managed: boolean
  revision: number
  state: keyof typeof states
  at?: number
  signal?: number
  uptime?: number
  linked?: boolean
  pending: boolean
  issue?: string
  legacy: boolean
  version: string | null
  next?: string
  count: number
  confirmed?: string
  status: string
  outage?: { at: string; resolved?: string }
  rule?: { mode: keyof typeof modes; time: string; day: number; date?: string; every: number; zone: string }
}
type Dashboard = {
  sites: { id: string; name: string; stamp: string | null }[]
  heartbeat?: number
  items: NodeCard[]
  online: boolean
  serverTime: number
  global: boolean
  grants: string[]
  alerts: { external: boolean; networks: string[] }
  management?: {
    external: boolean
    policies: {
      routerId: string
      revision: string
      policy?: { ssh: number[]; cidrs: string[]; https: number[]; snmp: number[]; isolatedV2: boolean }
    }[]
  }
}
const date = (t: string | number, zone = 'Asia/Aden') =>
  new Date(t).toLocaleString('ar-YE', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' })
function duration(s: number) {
  const n = Math.max(0, Math.floor(s))
  return (
    (n >= 86400 ? Math.floor(n / 86400) + ' يوم ' : '') +
    [Math.floor(n / 3600) % 24, Math.floor(n / 60) % 60, n % 60]
      .map((x) => String(x).padStart(2, '0'))
      .join(':')
  )
}
const url = '/api/antennas'
const local = 'airOS-local'
type Editor = { kind: 'device'; row?: NodeCard; credentials: boolean } | { kind: 'timer'; row: NodeCard }
function stillAllowed(editor: Editor, next: Dashboard) {
  const can = (grant: string) => next.grants.includes(grant)
  if (!can('view') || (editor.row && !next.items.some((n) => n.id === editor.row?.id))) return false
  if (editor.kind === 'timer') return can('schedule')
  return (
    can('monitor') &&
    (editor.row ? can('update') : next.global && can('create')) &&
    (!editor.credentials || can('manage_credentials'))
  )
}
export function AntennaQuickServicesPanel() {
  const [data, set] = useState<Dashboard>(),
    [error, fail] = useState(''),
    [note, say] = useState('')
  const [now, clock] = useState(0),
    [search, find] = useState(''),
    [busy, lock] = useState(false)
  const [dialog, open] = useState<Editor>(),
    [mode, choose] = useState('minutes')
  const offset = useRef(0),
    sequence = useRef(0),
    modal = useRef<HTMLDialogElement>(null)
  async function load() {
    const request = ++sequence.current
    try {
      const next = await apiAdmin<Dashboard>(url + '?cards=1', { cache: 'no-store' })
      if (request !== sequence.current) return
      if (!Array.isArray(next?.grants) || !Array.isArray(next.items)) throw new Error('Invalid dashboard')
      open((editor) => (editor && stillAllowed(editor, next) ? editor : undefined))
      offset.current = next.serverTime - Date.now()
      clock(next.serverTime)
      set(next)
      fail('')
    } catch (error) {
      if (request === sequence.current) {
        if (error instanceof ApiError && [401, 403].includes(error.status)) open(undefined)
        set(undefined)
        fail('تعذر تحميل الأجهزة. تحقق من اتصالك وصلاحيات العرض.')
      }
    }
  }
  useEffect(() => {
    const start = setTimeout(load, 0)
    const poll = setInterval(() => {
      if (!document.hidden) void load()
    }, 10000)
    const tick = setInterval(() => clock(Date.now() + offset.current), 1000)
    return () => {
      clearTimeout(start)
      clearInterval(poll)
      clearInterval(tick)
    }
  }, [])
  useEffect(() => {
    if (dialog) modal.current?.showModal()
  }, [dialog])
  const row = dialog?.row
  const can = (key: string) => data?.grants.includes(key)
  const [network, chooseNetwork] = useState(local)
  const sites = data?.sites ?? []
  const policy = data?.management?.policies.find((p) => p.routerId === network)
  const trusted = !!data && typeof window !== 'undefined' && window.isSecureContext
  const https =
    typeof window !== 'undefined' && location.protocol === 'http:'
      ? 'https://' + location.hostname + location.pathname
      : ''
  const alerts = data?.alerts.networks.includes(network)
  async function send(action: string, body: object) {
    if (busy) return
    lock(true)
    say('')
    try {
      const call = (payload: object) =>
        apiAdmin<{ verify?: string; changed?: boolean; result?: string }>(url, {
          method: 'POST',
          body: JSON.stringify({ action, data: payload }),
        })
      let result = await call(body)
      if (result.verify) {
        if (
          !confirm(
            (result.changed ? 'هذه إعادة اعتماد لهوية تغيّرت أو حُظرت.\n' : 'تسجيل أول لهوية SSH.\n') +
              'تأكد من مطابقة هوية الجهاز مع سجل موثوق قبل الاعتماد\n' +
              result.verify +
              '\nهل تحققت منها؟',
          )
        )
          return
        result = await call({ ...body, approval: result.verify })
        if (result.verify) throw Error('تغيرت الهوية أثناء الاعتماد. أعد التحقق.')
      }
      say(messages[result.result ?? ''] ?? (action === 'probe' ? 'أُرسل طلب الفحص للعامل' : 'تم الحفظ'))
      open(undefined)
      await load()
    } catch (e) {
      say(e instanceof Error ? e.message : 'تعذر إتمام الطلب')
    } finally {
      lock(false)
    }
  }
  const timer = (n: NodeCard, mode: string, rule?: object) =>
    send('timer', { id: n.id, version: n.version, mode, rule })
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!dialog || !data || !stillAllowed(dialog, data)) return
    const v = Object.fromEntries(new FormData(e.currentTarget))
    if (dialog?.kind === 'timer' && row) {
      void timer(row, 'save', {
        mode,
        zone: v.zone,
        time: v.time,
        date: v.date,
        every: v.every ? Number(v.every) : 1,
        day: Number(v.day ?? 0),
      })
    } else {
      const { siteId, ...values } = v
      const site = sites.find((s) => s.id === siteId)
      if (!row && !site?.stamp) return say('اختر موقعًا له مسار إدارة مثبت.')
      if (site && !site.stamp) return say('مسار هذا الموقع غير متاح.')
      if (
        site &&
        !confirm(
          'اعتماد الموقع «' +
            site.name +
            '» لهذا الجهاز؟ ' +
            (row ? 'سيُثبّت الإسناد ويُوقف المؤقت القديم.' : 'لن تتغير مسارات الشبكة.'),
        )
      )
        return
      void send('enroll', {
        ...values,
        ...(site ? { siteId: site.id, siteStamp: site.stamp, assign: !!row } : {}),
        id: row?.id,
        revision: row?.revision,
        port: Number(v.port),
      })
    }
  }
  const list = data?.items ?? []
  const shown = list.filter((n) =>
    [n.name, n.address, n.area].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  return (
    <>
      <header>
        <div>
          <h1>إدارة الانتينات</h1>
          <p>مراقبة الوصول والربط اللاسلكي</p>
        </div>
        {trusted && can('create') && data?.global && can('monitor') && (
          <button
            className="ant-primary"
            onClick={() => {
              say('')
              open({ kind: 'device', credentials: !!can('manage_credentials') })
            }}
          >
            <Plus className="inline" size={18} /> إضافة انتينا
          </button>
        )}
      </header>
      {error && (
        <div role="alert">
          {error} <button onClick={load}>إعادة المحاولة</button>
        </div>
      )}
      {data && (
        <>
          <div className="ant-grid">
            {(['ALL', 'ONLINE', 'OFFLINE', 'UNKNOWN'] as const).map((s) => (
              <div key={s}>
                {s === 'ALL' ? 'الإجمالي' : states[s]}
                <bdi>{s === 'ALL' ? list.length : list.filter((n) => n.state === s).length}</bdi>
              </div>
            ))}
          </div>
          {!trusted && (
            <div role="alert">
              العرض متاح. افتح قناة موثوقة قبل إدخال بيانات الإدارة أو إرسال أوامر.
              {https && <a href={https}>فتح العنوان عبر HTTPS</a>}
            </div>
          )}
          <div className="ant-row">
            <small>آخر نبضة للعامل {data.heartbeat ? date(data.heartbeat) : 'غير متاحة'}</small>
            {sites.length > 0 && (
              <label>
                موقع الإدارة للنطاق والتنبيهات
                <select className="w-full" value={network} onChange={(e) => chooseNetwork(e.target.value)}>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {!data.online && (
            <div role="alert">عامل المراقبة لا يرسل تحديثات. تحقق من تشغيل الخدمة على الخادم.</div>
          )}
          <div className="ant-row">
            <input
              className="grow"
              type="search"
              aria-label="بحث"
              placeholder="الاسم أو IP أو المنطقة"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
            {trusted && data.global && !data.alerts.external && (
              <button
                disabled={busy}
                onClick={() => send('subscribe', { routerId: network, subscribed: !alerts })}
              >
                {alerts ? 'إيقاف تنبيهاتي' : 'تفعيل تنبيهاتي'}
              </button>
            )}
          </div>
          {data.management?.external && <p>سياسة الخادم هي المعتمدة. تعيين النطاق لا يضيف مسارًا.</p>}
          {trusted && data.management && !data.management.external && (
            <details className="ant-box">
              <summary>نطاق الإدارة المسموح {policy ? '' : '· حدده قبل إضافة أول جهاز'}</summary>
              <p>
                للسماح بجهاز واحد مثل <bdi>192.168.2.13</bdi> اكتب <bdi>192.168.2.13/32</bdi>. يلزم مسار إدارة
                وعودة مستقلان مسبقًا.
              </p>
              <form
                key={network + '-' + (policy?.revision ?? 'new')}
                className="ant-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  const next = String(f.get('nets')).trim()
                  const ports = String(f.get('ports')).trim()
                  const old = policy?.policy
                  if (
                    !confirm(
                      'نطاق ' +
                        (sites.find((s) => s.id === network)?.name ?? network) +
                        '\n' +
                        (old?.cidrs.join(' ') ?? 'غير مهيأ') +
                        ' ← ' +
                        next +
                        '\nSSH ' +
                        (old?.ssh.join(' ') ?? '—') +
                        ' ← ' +
                        ports +
                        '\nلن تتغيّر إعدادات HTTPS وSNMP والعزل.',
                    )
                  )
                    return
                  void send('management', {
                    routerId: network,
                    revision: policy?.revision ?? null,
                    policy: {
                      cidrs: String(f.get('nets')).trim().split(/[ ,]+/),
                      ssh: String(f.get('ports')).trim().split(/[ ,]+/).map(Number),
                      https: old?.https ?? [],
                      snmp: old?.snmp ?? [],
                      isolatedV2: old?.isolatedV2 ?? false,
                    },
                  })
                }}
              >
                <label>
                  الشبكات الخاصة من ‎/24 إلى ‎/32{' '}
                  <input required name="nets" dir="ltr" defaultValue={policy?.policy?.cidrs.join(' ')} />
                </label>
                <label>
                  منافذ SSH{' '}
                  <input
                    required
                    name="ports"
                    dir="ltr"
                    defaultValue={policy?.policy?.ssh.join(' ') ?? '22'}
                  />
                </label>
                <button disabled={busy || (!!policy && !policy.policy)}>حفظ النطاق</button>
              </form>
            </details>
          )}
          {note && !dialog && <p role="status">{note}</p>}
          {!shown.length && (
            <section className="ant-box text-center">
              {search ? 'لا توجد نتائج مطابقة' : 'لا توجد انتينات مسجلة'}
            </section>
          )}
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {shown.map((n) => (
              <article className="ant-box grid content-start gap-3" key={n.id}>
                <div className="ant-row justify-between">
                  <h3>
                    <RadioTower size={21} className="inline text-teal-600" /> {n.name}
                  </h3>
                  <span
                    className="rounded-full px-3 py-1 text-xs font-bold text-white"
                    style={{ background: colors[n.state] }}
                  >
                    {states[n.state]}
                  </span>
                </div>
                <div className="ant-row justify-between">
                  <bdi dir="ltr">
                    {n.address}:{n.port}
                  </bdi>
                  {n.area && <span>{n.area}</span>}
                </div>
                {n.assignable && <small>سجل محلي سابق، راجع الموقع من التعديل.</small>}
                <small>
                  {sites.find((s) => s.id === n.routerId)?.name} ·{' '}
                  {n.link === 'unknown' ? 'نمط غير معروف' : n.link}
                </small>
                <small>
                  وصول IP {n.ping == null ? 'غير مرصود' : n.ping ? 'استجاب' : 'لم يستجب'} ·{' '}
                  {n.pingOnly ? 'مراقبة فقط' : n.managed ? 'إدارة موثّقة' : 'لم تثبت الإدارة'}
                </small>
                {n.model && (
                  <bdi>
                    {n.model} · {n.firmware} {n.build} {n.mode}
                  </bdi>
                )}
                {n.detail && <small>{n.detail}</small>}
                {n.fingerprint && (
                  <details>
                    <summary>بصمة SSH المحفوظة</summary>
                    <bdi className="select-all break-all">{n.fingerprint}</bdi>
                    {trusted && (
                      <button
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(n.fingerprint!)
                            say('نُسخت البصمة')
                          } catch {
                            say('حدّد البصمة وانسخها يدويًا')
                          }
                        }}
                      >
                        نسخ البصمة
                      </button>
                    )}
                  </details>
                )}
                {n.stations && n.stations.length > 0 && (
                  <details>
                    <summary>محطات نقطة الوصول ({n.stations.length})</summary>
                    {n.stations.map((s) => (
                      <div key={s.mac}>
                        <bdi>
                          {s.mac} · {s.signal == null ? 'غير متاحة' : s.signal + ' dBm'}
                        </bdi>
                      </div>
                    ))}
                  </details>
                )}
                {can('diagnostics') && n.managed && <FieldComparison id={n.id} />}
                {(n.linked != null || n.signal != null) && (
                  <div className="ant-row justify-between">
                    <span>
                      {n.linked == null
                        ? 'الإشارة'
                        : n.linked
                          ? 'الربط اللاسلكي قائم'
                          : 'الربط اللاسلكي منقطع'}
                    </span>
                    {n.signal != null && <bdi dir="ltr">{n.signal} dBm</bdi>}
                  </div>
                )}
                {n.uptime != null && (
                  <p>
                    مدة التشغيل <bdi>{duration(n.uptime)}</bdi>
                  </p>
                )}
                {n.state === 'ONLINE' && (n.issue === 'SSH' || n.issue === 'TIMEOUT') && (
                  <small>الجهاز يستجيب، وتعذر اتصال الإدارة عبر SSH.</small>
                )}
                {n.issue === 'FINGERPRINT' && (
                  <p role="alert">تغيّرت هوية SSH. أوقفت الإدارة لحماية الجهاز.</p>
                )}
                {n.issue === 'AUTH' && <p role="alert">تعذّر تسجيل دخول SSH. راجع بيانات الإدارة.</p>}
                {n.outage && (
                  <small>
                    {n.outage.resolved
                      ? 'عاد الاتصال ' + date(n.outage.resolved)
                      : 'بدأ الانقطاع ' + date(n.outage.at)}{' '}
                    ·{' '}
                    <bdi>
                      {duration(
                        ((n.outage.resolved ? Date.parse(n.outage.resolved) : now) -
                          Date.parse(n.outage.at)) /
                          1000,
                      )}
                    </bdi>
                  </small>
                )}
                {n.next && (
                  <div className="rounded-xl bg-teal-500/10 p-3">
                    التشغيل القادم · {date(n.next, n.rule?.zone)}{' '}
                    <strong className="block text-xl tabular-nums">
                      {Date.parse(n.next) > now ? (
                        <bdi>{duration((Date.parse(n.next) - now) / 1000)}</bdi>
                      ) : (
                        'بانتظار نتيجة الخادم'
                      )}
                    </strong>
                  </div>
                )}
                {n.legacy && <p role="alert">مؤقت سابق يحتاج إعادة اعتماد الموعد.</p>}
                {n.rule && !n.next && <small>المؤقت غير نشط</small>}
                {n.confirmed && (
                  <small>
                    آخر إعادة تشغيل مؤكدة {date(n.confirmed)} · العدد {n.count}
                  </small>
                )}
                {messages[n.status] && <small>{messages[n.status]}</small>}
                <small>{n.pending ? 'جارٍ الفحص' : n.at ? 'آخر فحص ' + date(n.at) : 'بانتظار أول فحص'}</small>
                <fieldset disabled={busy || !trusted} className="grid grid-cols-2 gap-2">
                  {can('reboot') && n.managed && (
                    <button
                      disabled={n.state === 'REBOOTING'}
                      onClick={() => {
                        if (
                          confirm(
                            'إعادة تشغيل ' + n.name + ' (' + n.address + ') الآن؟ ستنقطع الخدمة مؤقتًا.',
                          )
                        )
                          void timer(n, 'now')
                      }}
                    >
                      <Power size={15} className="inline" /> إعادة التشغيل الآن
                    </button>
                  )}
                  {can('schedule') && (n.managed || n.rule || n.legacy) && (
                    <button
                      onClick={() => {
                        say('')
                        choose(n.rule?.mode ?? 'minutes')
                        open({ kind: 'timer', row: n })
                      }}
                    >
                      <Timer size={15} className="inline" /> ضبط المؤقت
                    </button>
                  )}
                  {can('monitor') && (
                    <button
                      disabled={n.pending || (n.state === 'BLOCKED' && n.issue !== 'POLICY')}
                      onClick={() => send('probe', { id: n.id, revision: n.revision })}
                    >
                      <RefreshCw className="inline" size={15} /> تحديث
                    </button>
                  )}
                  {can('update') && can('monitor') && (
                    <button
                      onClick={() => {
                        say('')
                        open({ kind: 'device', row: n, credentials: !!can('manage_credentials') })
                      }}
                    >
                      <Pencil className="inline" size={15} /> تعديل
                    </button>
                  )}
                </fieldset>
                {trusted && can('delete') && (
                  <details>
                    <summary>خيارات</summary>
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (confirm('حذف ' + n.name + ' من المراقبة وإيقاف مؤقته؟'))
                          void send('archive', { id: n.id, revision: n.revision })
                      }}
                    >
                      حذف من المراقبة
                    </button>
                  </details>
                )}
              </article>
            ))}
          </div>
        </>
      )}
      {dialog && (
        <dialog
          ref={modal}
          onCancel={() => open(undefined)}
          className="m-auto max-h-[90dvh] w-[min(94%,420px)] overflow-auto rounded-2xl bg-background p-5 text-foreground backdrop:bg-black/60"
        >
          <form onSubmit={submit}>
            {error && (
              <div role="alert">
                تعذّر تحديث بيانات الانتينا. بقيت مدخلاتك في هذه النافذة. أعد التحقق قبل الحفظ.
                <button type="button" disabled={busy} onClick={load}>
                  إعادة التحقق
                </button>
                <button type="button" disabled={busy} onClick={() => open(undefined)}>
                  إغلاق دون حفظ
                </button>
              </div>
            )}
            <fieldset disabled={busy || !data} className="grid gap-3 [&_input]:w-full">
              {dialog.kind === 'device' ? (
                <>
                  <h2>{row ? 'تعديل الانتينا' : 'إضافة انتينا'}</h2>
                  {(!row || row.assignable) && (
                    <label>
                      المالك والشبكة والراوتر أو موقع الإدارة
                      <select required={!row} name="siteId" defaultValue="" className="w-full">
                        <option value="">{row ? 'احتفظ بالموقع الحالي' : 'اختر الموقع'}</option>
                        {sites.map((site) => (
                          <option key={site.id} value={site.id} disabled={!site.stamp}>
                            {site.name} {!site.stamp ? '· يلزم تثبيت مسار العامل' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    نمط الربط
                    <select name="link" defaultValue={row?.link ?? 'unknown'} className="w-full">
                      <option value="unknown">غير معروف</option>
                      <option value="PtP">PtP</option>
                      <option value="PtMP">PtMP</option>
                    </select>
                  </label>
                  <label>
                    اسم الانتينا
                    <input name="name" required maxLength={100} defaultValue={row?.name} />
                  </label>
                  <label>
                    عنوان IP
                    <input
                      dir="ltr"
                      name="address"
                      required
                      inputMode="decimal"
                      defaultValue={row?.address}
                    />
                  </label>
                  <label>
                    المنطقة (اختياري)
                    <input name="area" maxLength={100} defaultValue={row?.area} />
                  </label>
                  {dialog.credentials && (
                    <>
                      <small>
                        {row && !row.pingOnly
                          ? 'اترك الاعتماد فارغًا للاحتفاظ به. تغييره يوقف المؤقت.'
                          : 'اترك بيانات SSH فارغة للمراقبة بواسطة Ping فقط.'}
                      </small>
                      <label>
                        اسم المستخدم
                        <input name="username" dir="ltr" autoComplete="off" />
                      </label>
                      <label>
                        كلمة المرور
                        <input type="password" name="password" dir="ltr" autoComplete="new-password" />
                      </label>
                    </>
                  )}
                  <details>
                    <summary>إعداد الاتصال</summary>
                    <label>
                      منفذ SSH
                      <input
                        type="number"
                        min="1"
                        max="65535"
                        name="port"
                        defaultValue={row?.port ?? 22}
                        required
                      />
                    </label>
                  </details>
                </>
              ) : (
                <>
                  <h2>مؤقت {row?.name}</h2>
                  <select aria-label="التكرار" value={mode} onChange={(e) => choose(e.target.value)}>
                    {Object.entries(modes).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  {['minutes', 'hours', 'days'].includes(mode) && (
                    <label>
                      العدد
                      <input
                        type="number"
                        name="every"
                        defaultValue={row?.rule?.every ?? 1}
                        required
                        min="1"
                        max="365"
                      />
                    </label>
                  )}
                  {mode === 'once' && (
                    <label>
                      التاريخ
                      <input name="date" type="date" required defaultValue={row?.rule?.date} />
                    </label>
                  )}
                  {mode === 'weekly' && (
                    <select name="day" aria-label="اليوم" defaultValue={row?.rule?.day}>
                      {['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'].map(
                        (s, i) => (
                          <option key={i} value={i}>
                            {s}
                          </option>
                        ),
                      )}
                    </select>
                  )}
                  {!['minutes', 'hours'].includes(mode) && (
                    <label>
                      الوقت
                      <input type="time" name="time" required defaultValue={row?.rule?.time ?? '03:00'} />
                    </label>
                  )}
                  <label>
                    المنطقة الزمنية
                    <input dir="ltr" name="zone" required defaultValue={row?.rule?.zone ?? 'Asia/Aden'} />
                  </label>
                  <small>ستتوقف الخدمة مؤقتًا عند الموعد. تُتخطى المواعيد الفائتة.</small>
                  {row?.rule && (
                    <button
                      type="button"
                      disabled={!row.next && !row.managed}
                      onClick={() => timer(row, row.next ? 'pause' : 'resume')}
                    >
                      {row.next ? 'إيقاف مؤقت' : 'إعادة تفعيل'}
                    </button>
                  )}
                  {row && (row.rule || row.legacy) && (
                    <button type="button" onClick={() => timer(row, 'cancel')}>
                      إلغاء المؤقت
                    </button>
                  )}
                </>
              )}
              {note && <p role="status">{note}</p>}
              <button disabled={dialog.kind === 'timer' && !row?.managed} className="ant-primary">
                {busy
                  ? 'جارٍ التنفيذ…'
                  : dialog.kind === 'timer'
                    ? 'تفعيل المؤقت'
                    : row
                      ? 'حفظ التعديل'
                      : 'اختبار الاتصال وإضافة الانتينا'}
              </button>
              <button type="button" onClick={() => open(undefined)}>
                إغلاق
              </button>
            </fieldset>
          </form>
        </dialog>
      )}
    </>
  )
}
