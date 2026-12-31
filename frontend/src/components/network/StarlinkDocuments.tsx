'use client'
import { useState } from 'react'
import { apiAdmin } from '@/lib/api'

const endpoint = '/api/network/starlink/profiles'
const button =
  'rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const field = 'min-w-0 w-full rounded-xl border border-border bg-background p-2'
type Run = (work: () => Promise<void>) => Promise<void>
type Invoice = {
  reference?: string
  amount: number
  currency: string
  due?: string
  status?: string
  paid?: number
  total?: number
}
export type Bill = {
  id: string
  group: string
  origin: string
  review: boolean
  reference: string
  updatedAt: string
  current: Invoice
  events: { kind: string; data: { amount: number; currency: string } }[]
  attachments: { id: string }[]
}
export type Assignment = { id: string; incoming: boolean; expiresAt: string }
const post = (body: object, upload = false) =>
  apiAdmin<{ success: boolean; pdf?: string; invoice?: Invoice }>(endpoint, {
    method: 'POST',
    headers: upload ? { 'X-Starlink-Document': 'redacted' } : {},
    body: JSON.stringify(body),
  }).then((result) => {
    if (result?.success !== true) throw Error('لم يؤكد الخادم العملية.')
    return result
  })
async function pdfData(file: File) {
  if (file.size > 524288 || file.type !== 'application/pdf')
    throw Error('اختر ملف PDF منقحًا بحد أقصى 512 كيلوبايت')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let result = ''
  for (const b of bytes) result += String.fromCharCode(b)
  return btoa(result)
}
export function AssignmentList({ items, run }: { items: Assignment[]; run: Run }) {
  return items.map((a) => (
    <div key={a.id} className="flex flex-wrap items-center gap-2">
      <bdi>{a.id.slice(0, 8)}</bdi> · ينتهي{' '}
      {new Date(a.expiresAt).toLocaleString('ar', { timeZone: 'Asia/Aden' })}
      <button
        className={button}
        onClick={() =>
          run(async () => {
            if (!a.incoming && !confirm('إلغاء هذا التكليف فورًا؟')) return
            const { invoice: i } = await post({
              action: a.incoming ? 'assigned' : 'withdraw',
              assignment: a.id,
            })
            if (i) alert([i.reference, i.status, i.amount, i.currency, i.due].join(' · '))
          })
        }
      >
        {a.incoming ? 'قراءة الفاتورة المكلّف بها' : 'إلغاء التكليف'}
      </button>
    </div>
  ))
}

export function BillActions({ b, canAssign, run }: { b: Bill; canAssign: boolean; run: Run }) {
  const key = { billId: b.id, version: b.updatedAt }
  const notes = (kind: string) =>
    b.events.filter((e) => e.kind === kind).reduce((v, e) => v + Math.round(e.data.amount * 100), 0)
  return (
    <details className="mt-2">
      <summary className="cursor-pointer">أرشيف المستند والدفعات</summary>
      <div className="grid gap-3 py-3">
        <p>
          ملاحظات داخلية فقط · للمزوّد {(notes('PROVIDER_NOTE') / 100).toFixed(2)} · من العملاء{' '}
          {(notes('CUSTOMER_NOTE') / 100).toFixed(2)} {b.current.currency}
        </p>
        <p>السداد الرسمي {b.current.paid ?? 'غير متاح'} · لا تعدّل الملاحظات الرصيد أو حالة الفاتورة.</p>
        {!b.review && (
          <form
            className="grid gap-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.currentTarget))
              const form = e.currentTarget
              void run(async () => {
                if (!confirm('حفظ ملاحظة داخلية فقط؟ لن تُنفّذ أي دفعة.')) return
                await post({
                  ...key,
                  action: 'entry',
                  kind: data.kind,
                  receipt: data.receipt,
                  amount: Number(data.amount),
                  currency: b.current.currency,
                })
                form.reset()
              })
            }}
          >
            <select className={field} name="kind" aria-label="مصدر الملاحظة">
              <option value="CUSTOMER_NOTE">تحصيل من العميل</option>
              <option value="PROVIDER_NOTE">دفع للمزوّد</option>
            </select>
            <input className={field} name="receipt" required placeholder="مرجع الإيصال" maxLength={60} />
            <input
              className={field}
              type="number"
              name="amount"
              min=".01"
              step=".01"
              required
              placeholder={b.current.currency}
            />
            <button className={button}>حفظ ملاحظة</button>
          </form>
        )}
        <label>
          إرفاق PDF منقح لهذا المرجع فقط، دون بيانات بطاقات أو دخول
          <input
            className={field}
            type="file"
            accept="application/pdf"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file)
                void run(async () => {
                  const pdf = await pdfData(file)
                  if (confirm(`أؤكد تنقيح ${file.name} وإسناده إلى ${b.reference}`))
                    await post({ ...key, action: 'attach', pdf, redacted: true }, true)
                })
            }}
          />
        </label>
        {b.attachments.map((a, i) => (
          <button
            key={a.id}
            className={button}
            onClick={() =>
              run(async () => {
                const { pdf } = await post({ ...key, action: 'download', attachment: a.id })
                if (!pdf) return
                const link = document.createElement('a')
                link.href = URL.createObjectURL(
                  new Blob([Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0))], {
                    type: 'application/octet-stream',
                  }),
                )
                link.download = 'archive-' + (i + 1) + '.pdf'
                link.click()
                setTimeout(() => URL.revokeObjectURL(link.href), 10000)
              })
            }
          >
            تنزيل مستند غير موثّق {i + 1}
          </button>
        ))}
        {canAssign && b.origin === 'ENTERPRISE' && !b.review && (
          <form
            className="grid gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.currentTarget))
              void run(async () => {
                if (
                  confirm(`السماح للموظف ${data.employee} بقراءة ${b.reference} فقط لمدة ${data.hours} ساعة؟`)
                )
                  await post({ ...key, action: 'assign', employee: data.employee, hours: Number(data.hours) })
              })
            }}
          >
            <input
              name="employee"
              className={field}
              required
              placeholder="اسم مستخدم الموظف"
              maxLength={100}
            />
            <input
              name="hours"
              className={field}
              required
              type="number"
              min="1"
              max="24"
              defaultValue="1"
              aria-label="المدة بالساعات"
            />
            <button className={button}>تكليف بالقراءة فقط</button>
          </form>
        )}
      </div>
    </details>
  )
}

export function ImportBills({
  rows,
  run,
}: {
  rows: { id: string; name: string; version: string; group?: string; accountNumber?: string }[]
  run: Run
}) {
  const [records, set] = useState<Invoice[]>([])
  return (
    <details>
      <summary className="cursor-pointer">استيراد مستندات CSV لحساب واحد</summary>
      <form
        className="grid gap-2 pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget,
            data = Object.fromEntries(new FormData(form))
          const row = rows.find((r) => r.id === data.id)
          if (row && records.length && confirm(`إضافة ${records.length} مستند تاريخي إلى ${row.name}؟`))
            void run(async () => {
              await apiAdmin(`/api/network/starlink/profiles/${encodeURIComponent(row.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  action: 'import',
                  confirmed: true,
                  version: row.version,
                  number: data.number,
                  records,
                }),
              })
              set([])
              form.reset()
            })
        }}
      >
        <select className={field} required name="id" aria-label="حساب الأرشيف">
          <option value="">اختر الحساب</option>
          {[...new Map(rows.filter((r) => r.group).map((r) => [r.group, r])).values()].map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} · {r.accountNumber}
            </option>
          ))}
        </select>
        <input
          className={field}
          name="number"
          required
          placeholder="تأكيد رقم ACC كاملًا"
          autoComplete="off"
        />
        <p>
          حتى 50 سطرًا، بفواصل دون علامات اقتباس. العنوان <bdi>reference,amount,currency,due</bdi> والتاريخ
          YYYY-MM-DD.
        </p>
        <input
          className={field}
          type="file"
          accept=".csv"
          onChange={(e) => {
            const file = e.target.files?.[0]
            set([])
            if (file)
              void run(async () => {
                if (file.size > 12000) throw Error('الملف أكبر من الحد المسموح')
                const [header, ...lines] = (await file.text()).trim().split(/\r?\n/)
                if (header !== 'reference,amount,currency,due' || !lines.length || lines.length > 50)
                  throw Error('راجع العنوان أو عدد الأسطر')
                const seen = new Set<string>()
                set(
                  lines.map((line) => {
                    const [reference, amount, currency, due, ...rest] = line.split(',')
                    if (
                      rest.length ||
                      !/^[A-Za-z0-9._/-]{1,80}$/.test(reference) ||
                      seen.has(reference.toUpperCase()) ||
                      !/^\d{1,10}(\.\d\d?)?$/.test(amount) ||
                      !/^[A-Z]{3}$/.test(currency) ||
                      !/^\d{4}-\d\d-\d\d$/.test(due)
                    )
                      throw Error('مرجع مكرر أو سطر غير صالح')
                    seen.add(reference.toUpperCase())
                    return { reference, amount: Number(amount), currency, due }
                  }),
                )
              })
          }}
        />
        {records.map((r) => (
          <bdi className="break-all" key={r.reference}>
            {r.reference} · {r.amount} {r.currency} · {r.due}
          </bdi>
        ))}
        <button disabled={!records.length} className={button}>
          اعتماد المستندات التاريخية بعد المعاينة
        </button>
      </form>
    </details>
  )
}

// These are local, operator-reviewed attachments. No file name is a billing identity.
type PendingDocument = { file: File; target: string; failed?: boolean }
export function ImportPdfs({
  bills,
  rows,
  run,
}: {
  bills: Bill[]
  rows: { name: string; group?: string; accountNumber?: string }[]
  run: Run
}) {
  const [pending, setPending] = useState<PendingDocument[]>([])
  const [message, report] = useState('')
  const targets = new Map<string, { bill: Bill; label: string }>()
  for (const bill of bills) {
    const account = rows.find((r) => r.group === bill.group)
    if (!account || bill.review || bill.origin === 'LEGACY') continue
    const label = [
      account.name,
      account.accountNumber,
      bill.reference,
      bill.current.amount,
      bill.current.currency,
    ].join(' · ')
    targets.set(JSON.stringify([bill.group, bill.id, bill.updatedAt]), { bill, label })
  }
  if (!targets.size && !pending.length) return null
  const ready = pending.length > 0 && pending.every((p) => targets.has(p.target))
  async function submit() {
    const items = pending.map((p) => ({ ...p, selected: targets.get(p.target) }))
    if (
      !ready ||
      !confirm(
        'أؤكد تنقيح الملفات من بيانات الدفع والدخول ومراجعة كل إسناد قبل رفع ' +
          items.length +
          ' مستندات للأرشيف فقط.',
      )
    )
      return
    const retry: PendingDocument[] = []
    for (const { file, target, selected } of items) {
      if (!selected) continue
      const { bill } = selected
      try {
        const pdf = await pdfData(file)
        await post({ action: 'attach', billId: bill.id, version: bill.updatedAt, pdf, redacted: true }, true)
      } catch {
        retry.push({ file, target, failed: true })
      }
    }
    setPending(retry)
    report(
      'تأكد حفظ ' +
        (items.length - retry.length) +
        ' من ' +
        items.length +
        (retry.length ? ' · راجع الملفات المتبقية ونسخ الفواتير والتكرار قبل إعادة المحاولة.' : ''),
    )
  }
  return (
    <details className="mt-3">
      <summary className="cursor-pointer">إرفاق ملفات PDF دفعة واحدة</summary>
      <div className="grid min-w-0 gap-3 pt-2">
        <p>
          اختر حتى 10 ملفات منقحة، بحد أقصى 512 كيلوبايت للملف. حدّد لكل ملف فاتورة بلا تعارض من السجل
          المعروض. لا تتغير الأرصدة.
        </p>
        <input
          className={field}
          type="file"
          multiple
          accept="application/pdf"
          aria-label="ملفات الأرشيف المنقحة"
          disabled={!!pending.length}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            report('')
            if (
              files.length > 10 ||
              files.some((f) => f.size > 524288 || !f.size || f.type !== 'application/pdf')
            ) {
              report('راجع نوع الملفات وحجمها وعددها قبل المتابعة.')
              return
            }
            setPending(files.map((file) => ({ file, target: '' })))
          }}
        />
        {pending.map(({ file, target, failed }, index) => (
          <div className="min-w-0 space-y-1" key={index}>
            <p className="break-all">
              <bdi>{file.name}</bdi> · {Math.ceil(file.size / 1024)} كيلوبايت {failed && '· لم يتأكد الحفظ'}
            </p>
            <select
              aria-label={'فاتورة المستند ' + (index + 1)}
              className={field}
              value={targets.has(target) ? target : ''}
              onChange={(e) =>
                setPending(pending.map((p, i) => (i === index ? { file, target: e.target.value } : p)))
              }
            >
              <option value="">اختر حسابًا وفاتورة</option>
              {Array.from(targets, ([key, { label }]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            {target && !targets.has(target) && (
              <p role="alert">تغيّر المستند أو خرج من النطاق. أعد مراجعة الإسناد.</p>
            )}
            <button
              className={button}
              type="button"
              onClick={() => setPending(pending.filter((_, i) => i !== index))}
            >
              استبعاد الملف
            </button>
          </div>
        ))}
        {pending.length > 0 && (
          <button className={button} type="button" disabled={!ready} onClick={() => run(submit)}>
            حفظ الملفات بعد المراجعة
          </button>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  )
}
