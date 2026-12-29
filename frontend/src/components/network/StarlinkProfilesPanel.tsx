'use client'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Satellite, RefreshCw, MessageCircle, Search } from 'lucide-react'
import { apiAdmin } from '@/lib/api'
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
const date = (t?: string) => t?.slice(0, 10)
const match = (r: Row, f: Filter) =>
  r.archived ? f === 'ARCHIVE' : f === 'ALL' || r.billingStatus === f || (f === 'STALE' && r.needsUpdate)
function totals(items: Row[]) {
  const accounts = new Set<string>(),
    services = new Set<string>(),
    bills = new Set<string>(),
    sum = new Map<string, number>()
  for (const r of items) {
    if (r.archived) continue
    if (r.group) accounts.add(r.group)
    if (r.subscription) services.add(r.group + '|' + r.subscription)
    const key =
      r.source === 'ENTERPRISE'
        ? r.group
        : r.invoices?.[0]?.reference
          ? r.group + '|' + r.invoices[0].reference
          : r.id
    if (key && !bills.has(key) && r.balanceDue != null) {
      bills.add(key)
      sum.set(r.currency, (sum.get(r.currency) ?? 0) + Math.round(r.balanceDue * 100))
    }
  }
  return { accounts: accounts.size, services: services.size, sum: [...sum] }
}
export function StarlinkProfilesPanel() {
  const [rows, set] = useState<Row[]>([]),
    [permissions, grant] = useState<string[]>([])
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
  const can = (p: string) => permissions.includes(p)
  async function load(q: string) {
    const n = ++seq.current
    try {
      const r = await apiAdmin<{ profiles: Row[]; grants: string[] }>(path + '?q=' + encodeURIComponent(q), {
        cache: 'no-store',
      })
      if (seq.current === n) {
        set(r.profiles)
        grant(r.grants)
      }
    } catch {
      if (seq.current === n) {
        set([])
        grant([])
        say('تعذّر تحميل حسابات ستارلينك. راجع صلاحية العرض والاتصال.')
      }
    }
  }
  useEffect(() => {
    const t = setTimeout(() => void load(search), 280)
    return () => {
      clearTimeout(t)
    }
  }, [search])
  useEffect(() => {
    if (popup) modal.current?.showModal()
  }, [popup])
  const selected = popup?.row
  const totalsNow = totals(rows)
  const list = rows.filter((r) => match(r, filter))
  const active = rows.filter((r) => !r.archived)
  const stale = active.filter((r) => r.needsUpdate)
  const chosen = active.filter((r) => checked.includes(r.id))
  const patch = (r: Row, action: string, data: object = {}) =>
    apiAdmin<{ join?: boolean }>(`/api/network/starlink/profiles/${r.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ version: r.version, action, ...data }),
    })
  function close() {
    show(undefined)
    enqueue([])
    step([0, 0])
  }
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
        show({ action: 'open', row: created.profile })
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
      {note && !popup && <p role="status">{note}</p>}
      {can('view') && (
        <>
          <div className="flex flex-wrap gap-4 rounded-2xl bg-teal-500/10 p-4 text-sm">
            <strong>{active.length} جهاز</strong>
            <span>{totalsNow.accounts} حساب</span>
            <span>{totalsNow.services} اشتراك</span>
            {totalsNow.sum.map(([k, v]) => (
              <span key={k}>
                مستحق{' '}
                <bdi>
                  {(v / 100).toFixed(2)} {k}
                </bdi>
              </span>
            ))}
          </div>
          <label className="flex min-w-0 items-center gap-2">
            <Search size={20} />
            <input
              type="search"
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
                  {r.whatsapp && !r.archived && (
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
                    الويب لا يضمن عزل الجلسات. افتح الجهاز من تطبيق الإدارة على هاتف يدعم العزل. لن نفتح
                    حسابًا في جلسة مشتركة.
                  </p>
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
                  {selected?.invoices?.length ? (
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
                            مرجع الفاتورة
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
