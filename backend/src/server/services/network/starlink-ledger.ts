import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { profileNeedsUpdate } from '@/lib/network/starlink-profile-parser'
import type { verifiedBilling } from './starlink-sync'

type Tx = Prisma.TransactionClient
type Statement = ReturnType<typeof verifiedBilling>
type Manual = { amount: number; currency: string; due: string | null; reference?: string }
const cents = (n: number) => Math.round(n * 100)
const dateKey = (n: number) => Math.floor((n + 10800000) / 86400000)
export function payment(due: Date | null, amount: number | null, now = Date.now()) {
  const days = due && amount != null && amount > 0 ? dateKey(+due) - dateKey(now) : null
  const status =
    amount == null
      ? 'UNKNOWN'
      : amount < 0
        ? 'CREDIT'
        : amount === 0
          ? 'NO_DUE'
          : days === null
            ? 'UNKNOWN'
            : days < 0
              ? 'OVERDUE'
              : !days
                ? 'TODAY'
                : days <= 7
                  ? 'SOON'
                  : 'DUE'
  return { days, status }
}

const amounts = z
  .array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      dueAmount: z.number().finite().multipleOf(0.01),
      due: z.iso.datetime({ offset: true }).or(z.iso.date()).nullable(),
    }),
  )
  .min(1)
export function accountAmounts(raw: unknown) {
  const valid = amounts.safeParse(raw)
  if (!valid.success) return []
  return valid.data.map((v) => ({ ...v, ...payment(v.due ? new Date(v.due) : null, v.dueAmount) }))
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export async function recordBills(tx: Tx, accountId: string, actor: string, input: Manual | Statement) {
  const official = 'balances' in input
  const bills = official ? input.invoices : [input]
  const existing = await tx.starlinkBill.findMany({ where: { accountId } })
  const byRef = new Map(existing.map((b) => [b.reference, b]))
  const additions: Prisma.starlinkBillCreateManyInput[] = []
  const events: Prisma.starlinkBillEventCreateManyInput[] = []
  const origin = official ? 'ENTERPRISE' : 'MANUAL'
  for (const value of bills) {
    const ref = value.reference?.trim().toUpperCase()
    const reliable = !!ref && /^[A-Z0-9._/-]{1,100}$/.test(ref)
    const reference = reliable ? ref : 'review:' + digest(JSON.stringify(value))
    const old = byRef.get(reference)
    const id = old?.id ?? randomUUID()
    if (old) {
      const prev = old.current as unknown as Manual
      const conflict =
        prev.amount !== value.amount || prev.due !== value.due || prev.currency !== value.currency
      if (!official && !conflict) continue
      if (official && old.origin === origin && JSON.stringify(old.current) === JSON.stringify(value)) continue
      const review = old.review || (conflict && (!official || old.origin !== origin))
      await tx.starlinkBill.update({
        where: { id },
        data: official ? { current: value, origin, review } : { review },
      })
    } else {
      additions.push({ id, accountId, reference, current: value, origin, review: !reliable })
    }
    events.push({ billId: id, actor, kind: origin, data: value })
  }
  if (additions.length) await tx.starlinkBill.createMany({ data: additions })
  if (events.length) await tx.starlinkBillEvent.createMany({ data: events })
}

type SummaryAccount = {
  group: string
  verifiedAt: Date | null
  failure: string | null
  balances: unknown
  invoices: unknown
  payers: string[]
  review: boolean
}
const openInvoice = z.object({
  reference: z.string(),
  currency: z.string(),
  amount: z.number(),
  due: z.string().nullable(),
  status: z.string(),
})
// An account balance is counted once. Forecast and draft amounts must reconcile to open items.
export function summarize(accounts: SummaryAccount[], now = new Date()) {
  const minorUnits: Record<string, number> = {},
    forecast: Record<string, number> = {}
  const drafts: {
    key: string
    group: string
    reference: string
    amount: number
    currency: string
    when: number
  }[] = []
  const seen = new Set<string>()
  let review = 0
  for (const a of accounts) {
    if (seen.has(a.group)) continue
    seen.add(a.group)
    const b = amounts.safeParse(a.balances)
    if (
      a.review ||
      a.failure ||
      !a.verifiedAt ||
      a.verifiedAt > now ||
      profileNeedsUpdate(a.verifiedAt, now) ||
      !b.success
    ) {
      review++
      continue
    }
    const docs = z.array(openInvoice).safeParse(a.invoices)
    const payers = [...new Set(a.payers.filter(Boolean))]
    let uncertain = false
    for (const { currency, dueAmount } of b.data) {
      if (dueAmount <= 0) continue
      const value = cents(dueAmount)
      minorUnits[currency] = (minorUnits[currency] ?? 0) + value
      const items = docs.data?.filter((i) => i.currency === currency && i.amount > 0) ?? []
      if (
        items.reduce((n, i) => n + cents(i.amount), 0) !== value ||
        items.some((i) => !i.due || !/^(open|unpaid|past_due|overdue|partially_paid)$/i.test(i.status))
      ) {
        uncertain = true
        continue
      }
      for (const i of items) {
        const days = payment(new Date(i.due!), i.amount, +now).days!
        if (days >= 0 && days < 30) forecast[currency] = (forecast[currency] ?? 0) + cents(i.amount)
        if (payers.length !== 1) {
          uncertain = true
          continue
        }
        if (days < 0 || [1, 3, 7].includes(days)) {
          const when = days < 0 ? -1 : days
          const key = digest(JSON.stringify([a.group, i.reference, payers[0], when]))
          drafts.push({ key, group: a.group, reference: i.reference, amount: i.amount, currency, when })
        }
      }
    }
    if (uncertain) review++
  }
  return { minorUnits, forecast, drafts, review }
}
