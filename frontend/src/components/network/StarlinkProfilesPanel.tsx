'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Satellite, RefreshCw, Search } from 'lucide-react'
import {
  AssignmentList,
  BillActions,
  ImportBills,
  ImportPdfs,
  type Bill,
  type Assignment,
} from './StarlinkDocuments'
import { ApiError, apiAdmin } from '@/lib/api'
const path = '/api/network/starlink/profiles'
const label = {
  PAID: 'فاتورة مدفوعة',
  NO_DUE: 'لا مستحق حاليًا',
  CREDIT: 'رصيد دائن',
  SOON: 'قريب الاستحقاق',
  TODAY: 'مستحق اليوم',
  OVERDUE: 'متأخر',
  DUE: 'مستحق لاحقًا',
  UNKNOWN: 'غير معروف',
}
const tabs = { ALL: 'الكل', ...label, STALE: 'يحتاج تحديث', ARCHIVE: 'الأرشيف' }
type Filter = keyof typeof tabs
type Job = { id: string; profileId: string; version: string; batch: string }
type Dish = { id: string; name: string; site: string; updatedAt: string; linked: boolean }
type Invoice = {
  status?: string
  paid?: number
  reference?: string
  amount: number
  currency: string
  due?: string
}
type Row = {
  id: string
  name: string
  phone?: string
  accountNumber?: string
  group?: string
  region?: string
  kit?: string
  notes?: string
  serviceLine?: string
  subscription?: string
  terminalId?: string
  servicePlan?: string
  invoices?: Invoice[]
  version: string
  billingStatus: keyof typeof label
  balanceDue: number | null
  currency: string
  days: number | null
  dueDate?: string
  lastSyncedAt?: string
  needsUpdate: boolean
  enterprise: boolean
  archived: boolean
  sessionState?: string
  balances?: { currency: string; dueAmount: number; due: string | null }[]
  verifiedAt?: string
  lastAttemptAt?: string
  failure?: string
  source?: string
  syncFailed: boolean
}
type Action = 'add' | 'edit' | 'link' | 'invoice' | 'open' | 'details'
type Popup = { action: Action; row?: Row }
const field = 'min-w-0 w-full rounded-xl border border-border bg-background px-3 py-2'
const button =
  'rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const green = 'rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50'
const date = (t?: string) =>
  typeof t === 'string' && Number.isFinite(Date.parse(t))
    ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Aden' }).format(new Date(t))
    : undefined
const match = (r: Row, f: Filter) =>
  r.archived ? f === 'ARCHIVE' : f === 'ALL' || r.billingStatus === f || (f === 'STALE' && r.needsUpdate)
type BillingTotals = { minorUnits: Record<string, number>; review: number }
type Directory = {
  success: boolean
  profiles: Row[]
  grants: string[]
  billingTotals?: BillingTotals
  jobs?: Job[]
  confirmed?: BillingTotals & {
    forecast: Record<string, number>
    drafts: {
      key: string
      group: string
      reference: string
      amount: number
      currency: string
      when: number
    }[]
  }
  history?: Bill[]
  assignments?: Assignment[]
  assignAccess?: boolean
  dishAccess?: boolean
}

function validProfile(row: Row) {
  return (
    typeof row?.id === 'string' &&
    !!row.id &&
    typeof row.name === 'string' &&
    typeof row.version === 'string' &&
    Number.isFinite(Date.parse(row.version)) &&
    typeof row.billingStatus === 'string' &&
    Object.prototype.hasOwnProperty.call(label, row.billingStatus) &&
    [
      row.phone,
      row.accountNumber,
      row.group,
      row.region,
      row.kit,
      row.notes,
      row.serviceLine,
      row.subscription,
      row.terminalId,
      row.servicePlan,
      row.currency,
      row.source,
      row.failure,
      row.verifiedAt,
      row.lastAttemptAt,
      row.dueDate,
      row.lastSyncedAt,
    ].every((value) => value == null || typeof value === 'string') &&
    (row.balanceDue == null || Number.isFinite(row.balanceDue)) &&
    (row.days == null || Number.isSafeInteger(row.days))
  )
}

function validDirectory(data: Directory) {
  if (
    data?.success !== true ||
    !Array.isArray(data.grants) ||
    !data.grants.every((key) => typeof key === 'string') ||
    !data.grants.includes('view') ||
    !Array.isArray(data.profiles) ||
    !data.profiles.every(validProfile)
  )
    return false
  if (
    (data.jobs != null && !Array.isArray(data.jobs)) ||
    (data.history != null && !Array.isArray(data.history)) ||
    data.profiles.some((r) => r.balances != null && !Array.isArray(r.balances))
  )
    return false
  const totals = data.confirmed ?? data.billingTotals
  return (
    totals == null ||
    (Number.isSafeInteger(totals.review) &&
      totals.review >= 0 &&
      totals.minorUnits != null &&
      typeof totals.minorUnits === 'object' &&
      !Array.isArray(totals.minorUnits) &&
      Object.values(totals.minorUnits).every((value) => Number.isSafeInteger(value) && value >= 0))
  )
}

export function StarlinkProfilesPanel({
  selectedDish,
  dismissAction,
}: {
  selectedDish?: Dish
  dismissAction?: () => void
}) {
  const [directory, setDirectory] = useState<Directory>()
  const [loadError, setLoadError] = useState('')
  const rows = directory?.profiles ?? []
  const billing = directory?.confirmed
  const [section, setSection] = useState('الرئيسية')
  const [health, setHealth] = useState('')
  const [session, setSession] = useState('')
  const [technical, setTechnical] = useState('')
  const [picker, setPicker] = useState<{ row: string; page: number; more: boolean; dishes: Dish[] }>()
  const queued = directory?.jobs ?? []
  const [search, find] = useState(''),
    [filter, select] = useState<Filter>('ALL')
  const [checked, check] = useState<string[]>([]),
    [note, say] = useState(''),
    [busy, wait] = useState(false)
  const [popup, show] = useState<Popup>(),
    [progress, step] = useState([0, 0])
  const modal = useRef<HTMLDialogElement>(null),
    seq = useRef(0)
  const can = (p: string) => directory?.grants.includes(p) === true
  const close = useCallback(() => {
    show(undefined)

    step([0, 0])
  }, [])
  const load = useCallback(
    async (q: string, signal?: AbortSignal) => {
      const n = ++seq.current
      setLoadError('')
      try {
        const data = await apiAdmin<Directory>(path + '?q=' + encodeURIComponent(q), {
          cache: 'no-store',
          signal,
        })
        if (signal?.aborted || seq.current !== n) return
        if (!validDirectory(data)) throw new Error('Invalid Starlink directory')
        setDirectory(data)
      } catch (error) {
        if (signal?.aborted || seq.current !== n) return
        setDirectory(undefined)
        check([])
        close()
        setLoadError(
          error instanceof ApiError && error.status === 403
            ? 'ليست لديك صلاحية عرض حسابات ستارلينك.'
            : error instanceof ApiError && error.status === 429
              ? 'تكررت طلبات الحسابات. انتظر قليلًا ثم أعد المحاولة.'
              : 'تعذّر تحميل حسابات ستارلينك أو التحقق من بياناتها.',
        )
      }
    },
    [close],
  )
  useEffect(() => {
    const controller = new AbortController()
    const t = setTimeout(() => void load(search, controller.signal), search ? 280 : 0)
    return () => {
      clearTimeout(t)
      controller.abort()
    }
  }, [search, load])
  useEffect(() => {
    const dialog = modal.current
    if (popup && dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    }
  }, [popup])
  const selected = popup?.row
  const list = rows.filter(
    (r) =>
      match(r, filter) &&
      (!health || (health === 'failed' ? r.syncFailed : health === 'ready' ? r.enterprise : !r.enterprise)) &&
      (!session || r.sessionState === session) &&
      (!technical || (technical === 'linked') === !!r.terminalId),
  )
  const groups = new Map<string, Row[]>()
  for (const r of list) {
    const key = r.group ?? r.id
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const failed = rows.filter((r) => !r.archived && r.syncFailed && r.enterprise)
  const nameOf = (group: string) => rows.find((r) => r.group === group)?.name ?? 'حساب'
  const sections = ['الرئيسية', 'الحسابات', 'الأجهزة', 'الفواتير', 'التنبيهات', 'الصلاحيات']
  const active = rows.filter((r) => !r.archived)
  const accounts = new Set(active.flatMap((r) => (r.group ? [r.group] : [])))
  const services = new Set(
    active.flatMap((r) => (r.group && r.subscription ? [r.group + '|' + r.subscription] : [])),
  )
  const stale = active.filter((r) => r.needsUpdate)
  const chosen = active.filter((r) => checked.includes(r.id))
  const patch = (r: Row, action: string, data: object = {}) =>
    apiAdmin<{ success: boolean; join?: boolean }>(`/api/network/starlink/profiles/${r.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ version: r.version, action, ...data }),
    })
  async function request(work: () => Promise<void>) {
    if (busy) return
    wait(true)
    say('')
    try {
      await work()
      await load(search)
    } catch (e) {
      say(e instanceof Error ? e.message : 'تعثرت العملية، أعد المحاولة')
    } finally {
      wait(false)
    }
  }
  async function processQueue(jobs: Job[]) {
    let done = 0,
      bad = 0,
      login = 0
    step([0, jobs.length])
    for (const job of jobs) {
      try {
        await apiAdmin(`/api/network/starlink/profiles/${encodeURIComponent(job.profileId)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            action: 'sync_enterprise',
            version: job.version,
            task: job.id,
          }),
        })
      } catch (e) {
        bad++
        const code = e instanceof ApiError ? (e.body as { code?: string } | undefined)?.code : undefined
        if (code === 'AUTH' || code === 'SCOPE') login++
        if (!code || code === 'RATE') {
          say('توقفت الدفعة مؤقتًا. راجع النطاق ثم استأنف المهام المتبقية.')
          return
        }
      }
      step([++done, jobs.length])
    }
    say(`نجح ${done - bad} · تعثر ${bad} · يحتاج تجديد التفويض ${login}`)
  }
  async function refresh(items: Row[]) {
    const targets = [
      ...new Map(
        items.filter((r) => r.enterprise && r.group).map((r) => [r.group, { id: r.id, version: r.version }]),
      ).values(),
    ]
    const manual = new Set(items.map((r) => r.group ?? r.id)).size - targets.length
    if (!targets.length) {
      say('لا توجد حسابات مؤسسية مفوّضة في هذا النطاق. لن تُفتح نماذج يدوية.')
      return
    }
    if (targets.length > 100) {
      say('حدد حتى 100 حساب في الدفعة.')
      return
    }
    if (
      !confirm(
        `قراءة فواتير ${targets.length} حساب مؤسسي؟ سيُستثنى ${manual} دون تفويض آلي. لن يُعدّل أي صحن.`,
      )
    )
      return
    const result = await apiAdmin<{ jobs: Job[] }>(path, {
      method: 'POST',
      body: JSON.stringify({ action: 'queue', targets }),
    })
    await processQueue(result.jobs)
  }
  async function chooseDish(row: Row, page = 1) {
    const result = await apiAdmin<{ success: boolean; terminals: Dish[]; page: number; hasMore: boolean }>(
      `/api/network/starlink?page=${page}`,
      {
        cache: 'no-store',
      },
    )
    if (!result.success || result.page !== page || !Array.isArray(result.terminals))
      throw Error('تعذّر التحقق من صفحة الجرد')
    const dishes = result.terminals.filter(
      (d) => d.linked && d.id && d.updatedAt && !rows.some((r) => r.terminalId === d.id),
    )
    setPicker({ row: row.id, page, more: result.hasMore, dishes })
  }
  async function attachDish(row: Row, d: Dish) {
    if (
      !confirm(
        `إسناد ${d.name} في ${d.site} إلى ${row.name} · ${row.accountNumber ?? ''}؟ هذا الربط لا يثبت هوية UT.`,
      )
    )
      return
    const result = await patch(row, 'dish', { terminalId: d.id, updatedAt: d.updatedAt })
    if (result?.success !== true) throw Error('لم يؤكد الخادم إسناد الصحن.')
    setPicker(undefined)
    dismissAction?.()
    say('تم ربط الصحن بالملف المحدد.')
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const v = Object.fromEntries(new FormData(e.currentTarget))
    await request(async () => {
      const r = selected
      if (!r) {
        const created = await apiAdmin<{ profile: Row }>(path, { method: 'POST', body: JSON.stringify(v) })
        if (!validProfile(created?.profile) || !can('open')) close()
        else show({ action: 'open', row: created.profile })
        return
      }
      if (popup?.action === 'link') {
        const payload = { number: v.number, confirmed: true }
        if ((await patch(r, 'link', payload)).join) {
          if (!confirm('هذا الحساب معتمد لجهاز آخر. هل تريد إضافة الجهاز لنفس الحساب؟')) return
          await patch(r, 'link', { ...payload, join: true })
        }
        const res = await apiAdmin<{ profile: Row }>(`/api/network/starlink/profiles/${r.id}`, {
          cache: 'no-store',
        })
        if (!validProfile(res?.profile) || res.profile.id !== r.id) {
          close()
          say('أعد تحميل الحساب للتحقق من الربط قبل تأكيد الفاتورة.')
          return
        }
        show({ action: 'invoice', row: res.profile })
        return
      }
      if (popup?.action === 'invoice') {
        await patch(r, 'billing', {
          confirmed: true,
          number: v.number,
          invoice: {
            amount: Number(v.amount),
            currency: String(v.currency).toUpperCase(),
            due: v.due || null,
            reference: v.reference,
          },
        })
        close()
      } else {
        await patch(r, 'update', v)
        close()
      }
    })
  }
  const progressBar = progress[1] > 0 && (
    <div>
      <progress className="w-full" max={progress[1]} value={progress[0]} /> {progress.join(' / ')}
    </div>
  )
  const titles = {
    open: 'فتح الحساب الرسمي',
    link: 'ربط الحساب يدويًا',
    add: 'إضافة جهاز',
    edit: 'تعديل الجهاز',
    details: 'الاشتراكات والفواتير',
    invoice: 'تأكيد الفاتورة يدويًا',
  }
  return (
    <section dir="rtl" className="ao-card min-w-0 space-y-4 p-4" aria-label="حسابات ستارلينك">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">الحسابات والاشتراكات</h2>
        {can('create') && (
          <button
            className={green + ' shadow-md'}
            onClick={() => {
              say('')
              show({ action: 'add' })
            }}
          >
            <Plus className="inline" size={16} /> إضافة جهاز
          </button>
        )}
      </div>
      {selectedDish && (
        <fieldset disabled={busy} className="rounded-xl border border-border p-3 space-y-2">
          <legend className="font-bold break-words">
            ربط {selectedDish.name} · {selectedDish.site}
          </legend>
          {can('edit') && directory?.dishAccess ? (
            rows.some((r) => r.terminalId === selectedDish.id) ? (
              <p>الصحن مسند إلى ملف بالفعل.</p>
            ) : (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  const id = new FormData(e.currentTarget).get('profile')
                  const row = active.find((r) => r.id === id && r.group && !r.terminalId)
                  if (row) void request(() => attachDish(row, selectedDish))
                }}
              >
                <p className="text-sm">اختر ملفًا مرتبطًا بحساب ولم يُسند إليه صحن ضمن نتائج البحث.</p>
                <select
                  required
                  name="profile"
                  aria-label="ملف الحساب للصحن"
                  className={field}
                  defaultValue=""
                  key={selectedDish.id}
                >
                  <option value="">اختر ملف الحساب</option>
                  {active
                    .filter((r) => r.group && !r.terminalId)
                    .map((r) => (
                      <option value={r.id} key={r.id}>
                        {r.name} · {r.accountNumber} · {r.serviceLine || r.kit || r.region}
                      </option>
                    ))}
                </select>
                <button className={green}>تأكيد إسناد الصحن</button>
              </form>
            )
          ) : (
            <p>يلزم تحميل الملفات وصلاحية تعديل الحسابات والجرد.</p>
          )}
          <button type="button" className={button} onClick={dismissAction}>
            إلغاء الإسناد
          </button>
        </fieldset>
      )}
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{loadError}</span>
          <button type="button" className={button} onClick={() => void load(search)}>
            إعادة تحميل الحسابات
          </button>
          {search && (
            <button type="button" className={button} onClick={() => find('')}>
              مسح البحث
            </button>
          )}
        </div>
      ) : (
        !directory && (
          <p role="status" className="text-sm">
            جارٍ تحميل حسابات ستارلينك…
          </p>
        )
      )}
      {note && !popup && !loadError && <p role="status">{note}</p>}
      {can('view') && (
        <>
          <nav className="flex flex-wrap gap-2" aria-label="أقسام ستارلينك">
            {sections.map((t) => (
              <button
                type="button"
                key={t}
                className={section === t ? green : button}
                aria-pressed={section === t}
                onClick={() => setSection(t)}
              >
                {t}
              </button>
            ))}
          </nav>
          <p className="text-sm text-muted-foreground">
            القراءة السكنية غير متاحة حاليًا. الدخول الرسمي والمستندات اليدوية لا يثبتان الرصيد. القراءة
            المؤسسية قيد الاختبار.
          </p>
          <div className="flex flex-wrap gap-4 rounded-2xl bg-teal-500/10 p-4 text-sm">
            <strong>{active.length} جهاز</strong>
            <span>{accounts.size} حساب</span>
            <span>{services.size} اشتراك</span>
            {Object.entries(billing?.minorUnits ?? {}).map(([k, v]) => (
              <span key={k}>
                مستحق مؤسسي{' '}
                <bdi>
                  {(v / 100).toFixed(2)} {k}
                </bdi>
              </span>
            ))}
          </div>
          {section === 'الرئيسية' && (
            <div className="flex flex-wrap gap-3 text-sm">
              <span>التوقع خلال 30 يومًا بتوقيت عدن</span>
              {Object.entries(billing?.forecast ?? {}).map(([c, v]) => (
                <bdi key={c}>
                  {(v / 100).toFixed(2)} {c}
                </bdi>
              ))}
              {!Object.keys(billing?.forecast ?? {}).length && <span>لا توجد فواتير مطابقة للفترة</span>}
            </div>
          )}
          {section === 'الحسابات' &&
            [...groups.entries()].map(([key, devices]) => (
              <details className="rounded-xl border border-border p-3" key={key}>
                <summary>
                  {devices[0].name} · {devices[0].accountNumber ?? 'غير مربوط'} · {devices.length} جهاز
                </summary>
                {devices[0].balances?.map((v) => (
                  <p key={v.currency}>
                    <bdi>
                      {v.dueAmount} {v.currency}
                    </bdi>{' '}
                    · {v.due ? date(v.due) : 'بلا تاريخ مؤكد'}
                  </p>
                ))}
                {devices.map((r) => (
                  <p key={r.id}>
                    {r.name} · {r.serviceLine ?? 'دون خط مسجل'} · {r.kit ?? 'دون KIT'}
                  </p>
                ))}
              </details>
            ))}
          {section === 'الفواتير' && (
            <div className="space-y-2 text-sm">
              {can('edit') && (
                <fieldset disabled={busy}>
                  <ImportBills rows={active} run={request} />
                  <ImportPdfs bills={directory?.history ?? []} rows={active} run={request} />
                </fieldset>
              )}
              <p>أحدث 100 مستند في النطاق. السجل التاريخي منفصل عن الرصيد الحالي.</p>
              {directory?.history?.map((b) => (
                <div key={b.id} className="rounded-xl border border-border p-3 break-words">
                  <strong>{nameOf(b.group)}</strong> ·{' '}
                  {b.origin === 'ENTERPRISE' ? 'مؤسسي' : b.origin === 'LEGACY' ? 'سابق' : 'يدوي'}
                  <p>
                    {b.reference.includes(':') ? 'مرجع يحتاج مراجعة' : b.reference} ·{' '}
                    {b.current?.status ?? 'حالة غير مؤكدة'}
                  </p>
                  <bdi>
                    {b.current?.amount} {b.current?.currency} {date(b.current?.due)}
                  </bdi>{' '}
                  {b.review && '· للمراجعة'}
                  {can('edit') && b.origin !== 'LEGACY' && (
                    <fieldset disabled={busy}>
                      <BillActions b={b} canAssign={directory?.assignAccess === true} run={request} />
                    </fieldset>
                  )}
                </div>
              ))}
              {!directory?.history?.length && <p>لا توجد مستندات محفوظة في النطاق</p>}
            </div>
          )}
          {section === 'التنبيهات' && (
            <div className="space-y-2 text-sm">
              <p>مسودات داخلية فقط. الإرسال الخارجي والجدولة معطّلان.</p>
              {billing?.drafts?.map((d) => (
                <p key={d.key}>
                  {nameOf(d.group)} · {d.reference} ·{' '}
                  <bdi>
                    {d.amount} {d.currency}
                  </bdi>{' '}
                  · {d.when < 0 ? 'متأخر' : `بعد ${d.when} أيام`}
                </p>
              ))}
              {active
                .filter((r) => r.failure || r.sessionState === 'EXPIRED')
                .map((r) => (
                  <p key={r.id}>
                    {r.name} · {r.failure ?? 'انتهت الجلسة'}
                  </p>
                ))}
            </div>
          )}
          {section === 'الصلاحيات' && (
            <div className="space-y-2 text-sm">
              <fieldset disabled={busy}>
                <AssignmentList items={directory?.assignments ?? []} run={request} />
              </fieldset>
              <p>
                صلاحياتك في النظام ·{' '}
                {directory?.grants
                  .map(
                    (g) =>
                      ({ view: 'عرض', edit: 'تعديل', open: 'دخول رسمي', create: 'إضافة', delete: 'حذف' })[
                        g
                      ] ?? g,
                  )
                  .join(' · ')}
              </p>
              <p>تُدار الجلسة على جهاز المالك. لا يمنح النظام صلاحية دفع أو تحكم في اشتراك ستارلينك.</p>
            </div>
          )}
          {!!billing?.review && (
            <p role="status" className="text-sm">
              تحتاج {billing.review} من الحسابات إلى مراجعة المصدر أو الفواتير أو جهة الدفع.
            </p>
          )}
          <label className="flex min-w-0 items-center gap-2">
            <Search size={20} />
            <input
              type="search"
              maxLength={100}
              disabled={busy}
              placeholder="اسم، هاتف، منطقة، ACC، KIT أو اشتراك"
              aria-label="البحث في حسابات ستارلينك"
              className={field}
              value={search}
              onChange={(e) => {
                seq.current++
                find(e.target.value)
                check([])
              }}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(tabs) as Filter[]).map((f) => (
              <button
                key={f}
                className={f === filter ? green : button}
                aria-pressed={filter === f}
                onClick={() => select(f)}
              >
                {tabs[f]} · {rows.filter((r) => match(r, f)).length}
              </button>
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <select
              aria-label="المزامنة"
              className={field}
              value={health}
              onChange={(e) => setHealth(e.target.value)}
            >
              <option value="">كل طرق المزامنة</option>
              <option value="failed">متعثر</option>
              <option value="ready">مؤسسي</option>
              <option value="manual">يدوي</option>
            </select>
            <select
              aria-label="الجلسة"
              className={field}
              value={session}
              onChange={(e) => setSession(e.target.value)}
            >
              <option value="">كل الجلسات</option>
              <option value="UNBOUND">غير مربوط</option>
              <option value="SIGNED_OUT">دون جلسة على هذا الجهاز</option>
              <option value="EXPIRED">منتهية</option>
            </select>
            <select
              aria-label="الجرد الفني"
              className={field}
              value={technical}
              onChange={(e) => setTechnical(e.target.value)}
            >
              <option value="">كل الأجهزة</option>
              <option value="linked">مرتبط بالجرد</option>
              <option value="missing">دون صحن</option>
            </select>
          </div>
          {can('edit') && queued.length > 0 && (
            <fieldset className="flex flex-wrap gap-2" disabled={busy}>
              <button className={green} onClick={() => request(() => processQueue(queued))}>
                استئناف الدفعة ({queued.length})
              </button>
              <button
                className={button}
                onClick={() =>
                  request(async () => {
                    if (confirm('إلغاء المهام المتبقية؟'))
                      await apiAdmin(path, {
                        method: 'POST',
                        body: JSON.stringify({ action: 'cancel', batch: queued[0].batch }),
                      })
                  })
                }
              >
                إلغاء الدفعة
              </button>
            </fieldset>
          )}
          {can('edit') && !queued.length && !!active.length && (
            <fieldset disabled={busy} className="flex flex-wrap gap-2">
              {!!failed.length && (
                <button className={button} onClick={() => request(() => refresh(failed))}>
                  إعادة محاولة المتعثر فقط
                </button>
              )}
              {!!stale.length && (
                <button
                  className={button + ' grow bg-amber-500/10'}
                  disabled={!stale.some((r) => r.enterprise && r.group)}
                  onClick={() => request(() => refresh(stale))}
                >
                  {stale.length} بحاجة للتحديث
                </button>
              )}
              <button
                disabled={!active.some((r) => r.enterprise && r.group)}
                className={button}
                onClick={() => request(() => refresh(active))}
              >
                {search ? 'تحديث نتائج البحث' : 'تحديث الكل'}
              </button>
              {!!chosen.length && (
                <button
                  disabled={!chosen.some((r) => r.enterprise && r.group)}
                  className={green}
                  onClick={() => request(() => refresh(chosen))}
                >
                  تحديث المحدد ({chosen.length})
                </button>
              )}
            </fieldset>
          )}
          {!popup && progressBar}
          {['الأجهزة', 'الرئيسية'].includes(section) && (
            <>
              {!list.length && <p className="p-4 text-center text-sm">لا توجد أجهزة في هذه القائمة</p>}
              <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {list.map((r) => (
                  <article
                    key={r.id}
                    className="min-w-0 space-y-3 rounded-2xl border border-border bg-background p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {can('edit') && !r.archived && (
                        <input
                          type="checkbox"
                          aria-label={'تحديد ' + r.name}
                          checked={checked.includes(r.id)}
                          onChange={(e) =>
                            check(e.target.checked ? [...checked, r.id] : checked.filter((k) => k !== r.id))
                          }
                        />
                      )}
                      <Satellite size={19} />
                      <button
                        className="min-w-0 flex-1 break-all text-start font-bold text-teal-700 disabled:text-foreground dark:text-teal-300"
                        disabled={r.archived || !can('open')}
                        onClick={() => show({ row: r, action: 'open' })}
                      >
                        {r.name}
                      </button>
                      <span
                        className={
                          'rounded-full px-3 py-1 text-xs ' +
                          (r.billingStatus === 'NO_DUE'
                            ? 'bg-green-500/15'
                            : r.billingStatus === 'OVERDUE'
                              ? 'bg-red-500/15'
                              : 'bg-muted')
                        }
                      >
                        {label[r.billingStatus]}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 max-w-full break-all text-sm">
                        <bdi>{r.accountNumber ?? 'بانتظار الربط'}</bdi>
                        <p>
                          <bdi>{r.phone}</bdi> {r.region}
                        </p>
                        {r.balances &&
                          r.balances.length > 1 &&
                          r.balances.map((v) => (
                            <p key={v.currency}>
                              <bdi>
                                {v.dueAmount} {v.currency} {date(v.due ?? undefined)}
                              </bdi>
                            </p>
                          ))}
                        {r.balanceDue != null && (
                          <strong className="block text-xl">
                            <bdi>
                              {r.balanceDue} {r.currency}
                            </bdi>
                          </strong>
                        )}
                        {r.dueDate && (
                          <div>
                            الاستحقاق <bdi>{date(r.dueDate)}</bdi>
                          </div>
                        )}
                      </div>
                      {r.days != null && (
                        <div
                          className="grid h-20 w-20 shrink-0 place-content-center rounded-full"
                          style={{
                            background:
                              'conic-gradient(#0d9488 ' +
                              Math.min(100, Math.max(0, (r.days / 30) * 100)) +
                              '%,#94a3b833 0)',
                          }}
                        >
                          <span className="grid h-[68px] w-[68px] place-content-center rounded-full bg-background text-center text-xs">
                            <b>{Math.abs(r.days)} يوم</b>
                            {r.days < 0 ? 'تأخير' : 'متبقي'}
                          </span>
                        </div>
                      )}
                    </div>
                    {r.lastAttemptAt && (
                      <p className="text-xs">
                        آخر محاولة {date(r.lastAttemptAt)} · آخر تحقق {date(r.verifiedAt) ?? 'غير متاح'}{' '}
                        {r.failure}
                      </p>
                    )}
                    {r.needsUpdate && r.source && (
                      <p className="text-xs">قراءة سابقة أو يدوية، راجع المصدر</p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {r.syncFailed
                        ? 'تعذرت المزامنة'
                        : r.source === 'MANUAL'
                          ? 'تأكيد يدوي'
                          : r.source === 'ENTERPRISE'
                            ? 'Starlink'
                            : 'بانتظار التحقق'}{' '}
                      {date(r.lastSyncedAt)}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {!r.archived && can('edit') && (
                        <button
                          disabled={busy || (r.enterprise && queued.length > 0)}
                          className={button}
                          onClick={() =>
                            r.enterprise
                              ? request(() => refresh([r]))
                              : show({ action: r.group ? 'invoice' : 'link', row: r })
                          }
                        >
                          <RefreshCw size={14} className="inline" />{' '}
                          {r.enterprise ? 'قراءة الفاتورة' : r.group ? 'تسجيل مستند يدوي' : 'ربط يدوي'}
                        </button>
                      )}
                      <details className="w-full">
                        <summary className="cursor-pointer py-1 text-sm">خيارات الجهاز</summary>
                        <fieldset disabled={busy} className="flex flex-wrap gap-2">
                          <button className={button} onClick={() => show({ action: 'details', row: r })}>
                            التفاصيل والفواتير
                          </button>
                          {can('edit') && (
                            <>
                              {!r.archived && (
                                <button className={button} onClick={() => show({ action: 'edit', row: r })}>
                                  تعديل
                                </button>
                              )}
                              {!r.archived && !r.enterprise && r.group && (
                                <button
                                  className={button}
                                  onClick={() => {
                                    if (confirm('فصل الجهاز ومسح بيانات فاتورته المحلية للربط بحساب جديد؟'))
                                      void request(async () => {
                                        await patch(r, 'unlink')
                                      })
                                  }}
                                >
                                  إعادة الربط
                                </button>
                              )}
                              {!r.archived && r.enterprise && (
                                <button
                                  className={button}
                                  onClick={() =>
                                    request(async () => {
                                      if (confirm('إزالة التفويض المحلي عن كل أجهزة هذا الحساب؟'))
                                        await patch(r, 'revoke')
                                    })
                                  }
                                >
                                  إزالة التفويض المحلي
                                </button>
                              )}
                              {directory?.dishAccess && !r.archived && r.group && !r.terminalId && (
                                <>
                                  <button className={button} onClick={() => request(() => chooseDish(r))}>
                                    اختيار صحن من الجرد
                                  </button>
                                  {picker?.row === r.id && (
                                    <div className="flex w-full flex-wrap gap-2">
                                      {picker.dishes.map((d) => (
                                        <button
                                          key={d.id}
                                          className={button}
                                          onClick={() => request(() => attachDish(r, d))}
                                        >
                                          {d.name} · {d.site}
                                        </button>
                                      ))}
                                      {!picker.dishes.length && <p>لا توجد صحون متاحة في هذه الصفحة.</p>}
                                      {picker.page > 1 && (
                                        <button
                                          className={button}
                                          onClick={() => request(() => chooseDish(r, picker.page - 1))}
                                        >
                                          الصحون السابقة
                                        </button>
                                      )}
                                      {picker.more && (
                                        <button
                                          className={button}
                                          onClick={() => request(() => chooseDish(r, picker.page + 1))}
                                        >
                                          الصحون التالية
                                        </button>
                                      )}
                                      <button className={button} onClick={() => setPicker(undefined)}>
                                        إغلاق الجرد
                                      </button>
                                    </div>
                                  )}
                                </>
                              )}
                              {!r.archived && r.enterprise && r.group && (
                                <button
                                  className={button}
                                  onClick={() => show({ action: 'invoice', row: r })}
                                >
                                  تحديث يدوي
                                </button>
                              )}
                              <button
                                className={button}
                                onClick={() =>
                                  request(async () => {
                                    await patch(r, r.archived ? 'restore' : 'archive')
                                  })
                                }
                              >
                                {r.archived ? 'استعادة' : 'أرشفة'}
                              </button>
                            </>
                          )}
                          {can('delete') && (
                            <button
                              className={button}
                              onClick={() => {
                                if (confirm('حذف ' + r.name + ' محليًا؟ لن يُلغى اشتراك ستارلينك.'))
                                  void request(async () => {
                                    await apiAdmin(`/api/network/starlink/profiles/${r.id}`, {
                                      method: 'DELETE',
                                      headers: { 'If-Match': r.version },
                                    })
                                  })
                              }}
                            >
                              حذف
                            </button>
                          )}
                        </fieldset>
                      </details>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {popup && (
        <dialog
          ref={modal}
          onCancel={close}
          className="m-auto max-h-[92dvh] w-[min(92%,430px)] overflow-y-auto rounded-2xl bg-background p-5 text-foreground backdrop:bg-black/60"
        >
          <form key={popup.action + selected?.id} onSubmit={submit}>
            <fieldset disabled={busy} className="grid gap-3">
              <h3 className="text-lg font-bold">
                {titles[popup.action]} {selected?.name}
              </h3>
              {progressBar}
              {popup.action === 'open' ? (
                <>
                  <p>
                    الويب لا يضمن عزل الجلسات. لفتح الحساب الرسمي استخدم تطبيق الإدارة على هاتف يدعم العزل.
                  </p>
                  {can('edit') && (
                    <p className="text-sm text-muted-foreground">
                      {selected?.group
                        ? 'للتحديث اليدوي جهّز رقم الحساب ومعلومات الفاتورة من ستارلينك.'
                        : 'للربط اليدوي جهّز رقم الحساب الذي يبدأ بـ ACC من ستارلينك.'}
                    </p>
                  )}
                  {can('edit') && (
                    <button
                      type="button"
                      className={green}
                      onClick={() => show({ action: selected?.group ? 'invoice' : 'link', row: selected })}
                    >
                      متابعة يدوية
                    </button>
                  )}
                </>
              ) : popup.action === 'details' ? (
                <>
                  {[
                    selected?.notes,
                    selected?.servicePlan,
                    selected?.kit,
                    selected?.terminalId,
                    selected?.subscription,
                    selected?.serviceLine,
                  ].map((v, i) => v && <p key={i}>{v}</p>)}
                  {selected?.invoices != null &&
                  (!Array.isArray(selected.invoices) ||
                    selected.invoices.some(
                      (i) =>
                        !Number.isFinite(i?.amount) ||
                        typeof i.currency !== 'string' ||
                        (i.reference != null && typeof i.reference !== 'string'),
                    )) ? (
                    <p role="alert">تعذّر التحقق من تفاصيل الفواتير. أعد تحديث الحساب.</p>
                  ) : selected?.invoices?.length ? (
                    selected.invoices.map((i, k) => (
                      <p key={k}>
                        <bdi>
                          {i.reference} {i.amount} {i.currency} {date(i.due)} {i.status}
                        </bdi>
                      </p>
                    ))
                  ) : (
                    <p>لا توجد فواتير مؤكدة</p>
                  )}
                </>
              ) : (
                <>
                  {['add', 'edit'].includes(popup.action) ? (
                    <>
                      <label>
                        اسم الجهاز
                        <input
                          required
                          className={field}
                          maxLength={150}
                          name="name"
                          defaultValue={selected?.name}
                        />
                      </label>
                      <label>
                        الهاتف
                        <input type="tel" className={field} name="phone" defaultValue={selected?.phone} />
                      </label>
                      <label>
                        المنطقة
                        <input className={field} name="region" defaultValue={selected?.region} />
                      </label>
                      <label>
                        ملاحظات
                        <input className={field} name="notes" defaultValue={selected?.notes} />
                      </label>
                      {selected && (
                        <>
                          <label>
                            KIT
                            <input name="kit" className={field} defaultValue={selected.kit} />
                          </label>
                          <label>
                            رقم خط الخدمة
                            <input name="serviceLine" className={field} defaultValue={selected.serviceLine} />
                          </label>
                          <label>
                            رقم الاشتراك
                            <input
                              name="subscription"
                              className={field}
                              defaultValue={selected.subscription}
                            />
                          </label>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <label>
                        رقم الحساب كما يظهر في ستارلينك <bdi>{selected?.accountNumber}</bdi>
                        <input required name="number" placeholder="ACC-…" dir="ltr" className={field} />
                      </label>
                      {popup.action === 'invoice' && (
                        <>
                          <label>
                            المستحق
                            <input
                              type="number"
                              name="amount"
                              required
                              min="0"
                              step="0.01"
                              className={field}
                            />
                          </label>
                          <label>
                            العملة الأصلية
                            <input name="currency" required pattern="[A-Za-z]{3}" className={field} />
                          </label>
                          <label>
                            تاريخ الاستحقاق
                            <input type="date" name="due" className={field} />
                          </label>
                          <label>
                            مرجع الفاتورة (وحّده للأجهزة المشتركة فيها)
                            <input name="reference" className={field} maxLength={80} />
                          </label>
                        </>
                      )}
                      <label>
                        <input type="checkbox" required /> تحققت من البيانات في الحساب الرسمي
                      </label>
                    </>
                  )}
                  <button className={green}>حفظ</button>
                </>
              )}
              {note && <p role="alert">{note}</p>}
              <button type="button" className={button} onClick={close}>
                إغلاق
              </button>
            </fieldset>
          </form>
        </dialog>
      )}
    </section>
  )
}
