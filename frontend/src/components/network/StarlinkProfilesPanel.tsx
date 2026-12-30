'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Satellite, RefreshCw, MessageCircle, Search } from 'lucide-react'
import { ApiError, apiAdmin } from '@/lib/api'
const path = '/api/network/starlink/profiles'
const label = {
  PAID: 'مدفوع',
  SOON: 'قريب الاستحقاق',
  TODAY: 'مستحق اليوم',
  OVERDUE: 'متأخر',
  DUE: 'مستحق لاحقًا',
  UNKNOWN: 'غير معروف',
}
const tabs = { ALL: 'الكل', ...label, STALE: 'يحتاج تحديث', ARCHIVE: 'الأرشيف' }
type Filter = keyof typeof tabs
type Invoice = { reference?: string; amount: number; currency: string; due?: string }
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
  whatsapp?: string
  source?: string
  syncFailed: boolean
}
type Action = 'add' | 'edit' | 'link' | 'invoice' | 'open' | 'details'
type Popup = { action: Action; row?: Row }
const field = 'min-w-0 w-full rounded-xl border border-border bg-background px-3 py-2'
const button =
  'rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const green = 'rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50'
const date = (t?: string) => typeof t === 'string' ? t.slice(0, 10) : undefined
const match = (r: Row, f: Filter) =>
  r.archived ? f === 'ARCHIVE' : f === 'ALL' || r.billingStatus === f || (f === 'STALE' && r.needsUpdate)
type BillingTotals = { minorUnits: Record<string, number>; review: number }
type Directory = { success: boolean; profiles: Row[]; grants: string[]; billingTotals?: BillingTotals }

function validProfile(row: Row) {
  return typeof row?.id === 'string' && !!row.id && typeof row.name === 'string' &&
    typeof row.version === 'string' && Number.isFinite(Date.parse(row.version)) &&
    typeof row.billingStatus === 'string' && Object.prototype.hasOwnProperty.call(label, row.billingStatus) &&
    [row.phone, row.accountNumber, row.group, row.region, row.kit, row.notes, row.serviceLine,
      row.subscription, row.terminalId, row.servicePlan, row.currency, row.source, row.whatsapp,
      row.dueDate, row.lastSyncedAt].every(value => value == null || typeof value === 'string') &&
    (row.balanceDue == null || Number.isFinite(row.balanceDue)) &&
    (row.days == null || Number.isSafeInteger(row.days))
}

function validDirectory(data: Directory) {
  if (data?.success !== true || !Array.isArray(data.grants) ||
      !data.grants.every(key => typeof key === 'string') || !data.grants.includes('view') ||
      !Array.isArray(data.profiles) || !data.profiles.every(validProfile)) return false
  const totals = data.billingTotals
  return totals == null || (Number.isSafeInteger(totals.review) && totals.review >= 0 &&
    totals.minorUnits != null && typeof totals.minorUnits === 'object' && !Array.isArray(totals.minorUnits) &&
    Object.values(totals.minorUnits).every(value => Number.isSafeInteger(value) && value >= 0))
}

export function StarlinkProfilesPanel() {
  const [directory, setDirectory] = useState<Directory>()
  const [loadError, setLoadError] = useState('')
  const rows = directory?.profiles ?? []
  const billing = directory?.billingTotals
  const [search, find] = useState(''),
    [filter, select] = useState<Filter>('ALL')
  const [checked, check] = useState<string[]>([]),
    [note, say] = useState(''),
    [busy, wait] = useState(false)
  const [popup, show] = useState<Popup>(),
    [queue, enqueue] = useState<Row[]>([]),
    [progress, step] = useState([0, 0])
  const modal = useRef<HTMLDialogElement>(null),
    seq = useRef(0)
  const can = (p: string) => directory?.grants.includes(p) === true
  const close = useCallback(() => {
    show(undefined)
    enqueue([])
    step([0, 0])
  }, [])
  const load = useCallback(async (q: string, signal?: AbortSignal) => {
    const n = ++seq.current
    setLoadError('')
    try {
      const data = await apiAdmin<Directory>(path + '?q=' + encodeURIComponent(q), { cache: 'no-store', signal })
      if (signal?.aborted || seq.current !== n) return
      if (!validDirectory(data)) throw new Error('Invalid Starlink directory')
      setDirectory(data)
    } catch (error) {
      if (signal?.aborted || seq.current !== n) return
      setDirectory(undefined)
      check([])
      close()
      setLoadError(error instanceof ApiError && error.status === 403
        ? 'ليست لديك صلاحية عرض حسابات ستارلينك.'
        : error instanceof ApiError && error.status === 429
          ? 'تكررت طلبات الحسابات. انتظر قليلًا ثم أعد المحاولة.'
          : 'تعذّر تحميل حسابات ستارلينك أو التحقق من بياناتها.')
    }
  }, [close])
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
  const list = rows.filter((r) => match(r, filter))
  const active = rows.filter((r) => !r.archived)
  const accounts = new Set(active.flatMap((r) => r.group ? [r.group] : []))
  const services = new Set(active.flatMap((r) => r.group && r.subscription ? [r.group + '|' + r.subscription] : []))
  const stale = active.filter((r) => r.needsUpdate)
  const chosen = active.filter((r) => checked.includes(r.id))
  const patch = (r: Row, action: string, data: object = {}) =>
    apiAdmin<{ join?: boolean }>(`/api/network/starlink/profiles/${r.id}`, {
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
  function nextManual(pending: Row[]) {
    if (!pending.length) {
      close()
      return
    }
    const [row, ...tail] = pending
    enqueue(tail)
    show({ action: row.group ? 'invoice' : 'link', row })
  }
  async function refresh(items: Row[]) {
    const manual = items.filter((r) => !r.enterprise || !r.group)
    const official = [
      ...new Map(items.filter((r) => r.enterprise && r.group).map((r) => [r.group, r])).values(),
    ]
    const total = official.length + manual.length
    step([0, total])
    let done = 0,
      bad = 0
    for (const r of official) {
      try {
        await patch(r, 'sync_enterprise')
      } catch {
        bad++
      }
      step([++done, total])
    }
    if (bad) say('تعذر التحقق من ' + bad + ' حساب. احتفظنا بآخر بيانات مؤكدة.')
    nextManual(manual)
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
        step(([i, n]) => [i + 1, n])
        nextManual(queue)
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
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{loadError}</span>
          <button type="button" className={button} onClick={() => void load(search)}>إعادة تحميل الحسابات</button>
          {search && <button type="button" className={button} onClick={() => find('')}>مسح البحث</button>}
        </div>
      ) : !directory && <p role="status" className="text-sm">جارٍ تحميل حسابات ستارلينك…</p>}
      {note && !popup && !loadError && <p role="status">{note}</p>}
      {can('view') && (
        <>
          <div className="flex flex-wrap gap-4 rounded-2xl bg-teal-500/10 p-4 text-sm">
            <strong>{active.length} جهاز</strong>
            <span>{accounts.size} حساب</span>
            <span>{services.size} اشتراك</span>
            {Object.entries(billing?.minorUnits ?? {}).map(([k, v]) => (
              <span key={k}>
                مستحق{' '}
                <bdi>
                  {(v / 100).toFixed(2)} {k}
                </bdi>
              </span>
            ))}
          </div>
          {!!billing?.review && (
            <p role="status" className="text-sm">
              لم تُحسب مستحقات {billing.review} من الحسابات. راجع المبالغ والعملات والتواريخ واستخدم مرجع الفاتورة نفسه للأجهزة المشتركة فيها.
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
          {can('edit') && !!active.length && (
            <fieldset disabled={busy} className="flex flex-wrap gap-2">
              {!!stale.length && (
                <button
                  className={button + ' grow bg-amber-500/10'}
                  onClick={() => request(() => refresh(stale))}
                >
                  {stale.length} بحاجة للتحديث
                </button>
              )}
              <button className={button} onClick={() => request(() => refresh(active))}>
                {search ? 'تحديث نتائج البحث' : 'تحديث الكل'}
              </button>
              {!!chosen.length && (
                <button className={green} onClick={() => request(() => refresh(chosen))}>
                  تحديث المحدد ({chosen.length})
                </button>
              )}
            </fieldset>
          )}
          {!popup && progressBar}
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
                      (r.billingStatus === 'PAID'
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
                    <button disabled={busy} className={button} onClick={() => request(() => refresh([r]))}>
                      <RefreshCw size={14} className="inline" /> تحديث
                    </button>
                  )}
                  {r.whatsapp?.startsWith('https://wa.me/') && !r.archived && (
                    <button
                      className={button}
                      onClick={() => {
                        if (confirm('فتح مسودة تذكير واتساب إلى ' + r.phone + '؟'))
                          location.assign(r.whatsapp!)
                      }}
                    >
                      <MessageCircle className="inline" size={14} /> واتساب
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
                          {!r.archived && r.enterprise && r.group && (
                            <button className={button} onClick={() => show({ action: 'invoice', row: r })}>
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
                  {can('edit') && <p className="text-sm text-muted-foreground">
                    {selected?.group
                      ? 'للتحديث اليدوي جهّز رقم الحساب ومعلومات الفاتورة من ستارلينك.'
                      : 'للربط اليدوي جهّز رقم الحساب الذي يبدأ بـ ACC من ستارلينك.'}
                  </p>}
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
                  {selected?.invoices != null && (!Array.isArray(selected.invoices) ||
                    selected.invoices.some(i => !Number.isFinite(i?.amount) || typeof i.currency !== 'string' ||
                      (i.reference != null && typeof i.reference !== 'string'))) ? (
                    <p role="alert">تعذّر التحقق من تفاصيل الفواتير. أعد تحديث الحساب.</p>
                  ) : selected?.invoices?.length ? (
                    selected.invoices.map((i, k) => (
                      <p key={k}>
                        <bdi>
                          {i.reference} {i.amount} {i.currency} {date(i.due)}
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
