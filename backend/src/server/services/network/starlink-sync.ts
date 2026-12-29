import { z } from 'zod'
import { decryptSecret, isEncryptedSecret } from '@/server/crypto/secret-vault'

const base = 'https://starlink.com/api/public/v2'
const tokenUrl = 'https://starlink.com/api/auth/connect/token'
export const acc = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^ACC-[A-Z0-9]{3,20}(?:-[A-Z0-9]{1,16}){0,5}$/)
  .max(64)
export const money = z.number().finite().min(0).max(9999999999.99).multipleOf(0.01)
export const currency = z.string().regex(/^[A-Z]{3}$/)
const invoice = z.object({
  dueAmount: money,
  currencyCode: currency,
  dueDate: z.iso.datetime({ offset: true }).or(z.iso.date()).nullable(),
})
const account = z.object({ accountNumber: acc })
// Never use the first available account, currency or invoice as a fallback.
export function verifiedBilling(number: string, b: unknown, i: unknown) {
  const balance = account
    .extend({ currencyBalances: z.array(z.object({ currencyCode: currency, dueAmount: money })).length(1) })
    .parse(b)
  const invoices = account.extend({ results: z.array(invoice).max(5) }).parse(i)
  const row = balance.currencyBalances[0]
  if (
    balance.accountNumber !== number ||
    invoices.accountNumber !== number ||
    invoices.results.some((x) => x.currencyCode !== row.currencyCode)
  )
    throw Error('ACCOUNT')
  const dates = invoices.results
    .filter((x) => x.dueAmount > 0 && x.dueDate)
    .map((x) => x.dueDate!)
    .sort()
  if (!row.dueAmount && dates.length) throw Error('INCONSISTENT')
  return {
    balanceDue: row.dueAmount,
    currency: row.currencyCode,
    dueDate: dates.length ? new Date(dates[0]) : null,
    invoices: invoices.results.map((x) => ({
      amount: x.dueAmount,
      currency: x.currencyCode,
      due: x.dueDate,
    })),
  }
}
export async function fetchStarlinkEnterpriseBilling(number: string, client: string, encrypted: string) {
  if (!isEncryptedSecret(encrypted)) throw Error('CONFIG')
  const signal = AbortSignal.timeout(14500)
  const options = { signal, cache: 'no-store', redirect: 'error' } as const
  const token = await fetch(tokenUrl, {
    ...options,
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: client,
      client_secret: decryptSecret(encrypted),
    }),
  })
  if (!token.ok) throw Error('AUTH')
  const bearer = z
    .string()
    .min(1)
    .parse((await token.json()).access_token)
  async function read(path: string) {
    const get = () =>
      fetch(base + path, {
        ...options,
        headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json' },
      })
    let res = await get()
    if ([502, 503, 504].includes(res.status)) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      res = await get()
    }
    if (!res.ok) throw Error('SYNC')
    return (await res.json()).content
  }
  const [b, i] = await Promise.all([read('/billing/balance'), read('/billing/invoices?limit=5')])
  return verifiedBilling(number, b, i)
}
