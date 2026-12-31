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

// Only accept complete, account-bound documents. Never infer identity from the first invoice.
const signedMoney = z.number().finite().min(-9999999999.99).max(9999999999.99).multipleOf(0.01)
const date = z.iso.datetime({ offset: true }).or(z.iso.date())
const invoice = z.object({
  accountNumber: acc.optional(),
  invoiceId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._/-]{1,100}$/),
  status: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9 _-]{1,48}$/),
  currency,
  dueAmount: signedMoney,
  totalAmount: signedMoney.nullish(),
  paidAmount: money.nullish(),
  invoiceDate: date.nullish(),
  dueDate: date.nullable(),
})
const balance = z.object({
  accountNumber: acc.optional(),
  balances: z
    .array(z.object({ accountNumber: acc.optional(), currency, dueAmount: signedMoney }))
    .min(1)
    .max(64),
})
const count = z.number().int().min(0).max(5000)
const pageSchema = z.object({
  accountNumber: acc.optional(),
  page: count.optional(),
  pageIndex: count.optional(),
  totalCount: count.optional(),
  totalPages: count.optional(),
  isLastPage: z.boolean().optional(),
  results: z.array(invoice).max(500),
})
export type BillingCode = 'AUTH' | 'SCOPE' | 'RATE' | 'IDENTITY' | 'INCOMPLETE' | 'NETWORK' | 'CONFIG'
export class BillingError extends Error {
  code: BillingCode
  constructor(code: BillingCode) {
    super(code)
    this.code = code
  }
}
function complete(ok: unknown): asserts ok {
  if (!ok) throw new BillingError('INCOMPLETE')
}
function identity(number: string, other?: string) {
  if (other !== undefined && other !== number) throw new BillingError('IDENTITY')
}
function verifyAccount(number: string, data: unknown) {
  identity(acc.parse(number), z.object({ accountNumber: acc }).parse(data).accountNumber)
}
const maxPages = 100
function pagesVerifier(number: string) {
  const seen = new Set<string>()
  const rows: z.infer<typeof invoice>[] = []
  let expected: string | undefined
  let done = false
  function add(raw: unknown, index: number) {
    complete(!done && index < maxPages)
    const p = pageSchema.parse(raw)
    identity(number, p.accountNumber)
    const meta = JSON.stringify([p.totalCount, p.totalPages])
    complete(!expected || expected === meta)
    expected = meta
    complete(
      (p.page === undefined || p.page === index) && (p.pageIndex === undefined || p.pageIndex === index),
    )
    for (const i of p.results) {
      identity(number, i.accountNumber)
      const key = i.invoiceId.toUpperCase()
      complete(!seen.has(key))
      seen.add(key)
      rows.push(i)
    }
    complete(rows.length <= 5000)
    const endings: boolean[] = []
    if (p.totalCount !== undefined) {
      complete(rows.length <= p.totalCount)
      endings.push(rows.length === p.totalCount)
    }
    if (p.totalPages !== undefined) {
      complete(index < p.totalPages || (!p.totalPages && !index && !rows.length))
      endings.push(index + 1 >= p.totalPages)
    }
    if (p.isLastPage !== undefined) endings.push(p.isLastPage)
    complete(endings.length && endings.every((v) => v === endings[0]))
    done = endings[0]
    complete(p.results.length || (done && !index))
    return done
  }
  return {
    add,
    finish() {
      complete(done)
      return rows
    },
  }
}

export function verifiedBilling(number: string, account: unknown, raw: unknown, pages: unknown[]) {
  verifyAccount(number, account)
  const b = balance.parse(raw)
  identity(number, b.accountNumber)
  const codes = new Set<string>()
  for (const v of b.balances) {
    identity(number, v.accountNumber)
    complete(!codes.has(v.currency))
    codes.add(v.currency)
  }
  const verifier = pagesVerifier(number)
  pages.forEach(verifier.add)
  const invoices = verifier.finish().map((i) => {
    complete(i.dueAmount <= 0 || codes.has(i.currency))
    complete(!(/^paid$/i.test(i.status) && i.dueAmount > 0))
    return {
      reference: i.invoiceId,
      status: i.status,
      amount: i.dueAmount,
      currency: i.currency,
      due: i.dueDate,
      total: i.totalAmount ?? null,
      paid: i.paidAmount ?? null,
      issued: i.invoiceDate ?? null,
    }
  })
  const balances = b.balances.map(({ currency, dueAmount }) => {
    const unpaid = invoices.filter((i) => i.currency === currency && i.amount > 0)
    const dates = unpaid.flatMap((i) => (i.due ? [i.due] : [])).sort((a, b) => Date.parse(a) - Date.parse(b))
    return {
      currency,
      dueAmount,
      due: dueAmount > 0 && dates.length === unpaid.length ? (dates[0] ?? null) : null,
    }
  })
  // Compatibility fields have no representative currency for multi-currency accounts.
  const one = balances.length === 1 ? balances[0] : null
  return {
    balances,
    invoices,
    balanceDue: one?.dueAmount ?? null,
    currency: one?.currency,
    dueDate: one?.due ? new Date(one.due) : null,
  }
}

async function readJson(response: Response) {
  if (!response.ok) {
    const s = response.status
    throw new BillingError(
      s === 401 ? 'AUTH' : s === 403 ? 'SCOPE' : s === 429 ? 'RATE' : s >= 500 ? 'NETWORK' : 'INCOMPLETE',
    )
  }
  const reader = response.body?.getReader()
  complete(reader)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0,
    body = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      complete(size <= 1024 * 1024)
      body += decoder.decode(value, { stream: true })
    }
    return JSON.parse(body + decoder.decode())
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function fetchStarlinkEnterpriseBilling(number: string, client: string, encrypted: string) {
  if (!isEncryptedSecret(encrypted)) throw new BillingError('CONFIG')
  const options = { signal: AbortSignal.timeout(14500), cache: 'no-store', redirect: 'error' } as const
  let secret: string
  try {
    secret = decryptSecret(encrypted)
  } catch {
    throw new BillingError('CONFIG')
  }
  try {
    const token = await fetch(tokenUrl, {
      ...options,
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: client,
        client_secret: secret,
      }),
    })
    if (token.status === 400) throw new BillingError('AUTH')
    const bearer = z
      .string()
      .regex(/^[\x21-\x7e]{1,16384}$/)
      .parse((await readJson(token)).access_token)
    let retried = false
    async function read(path: string) {
      const get = () =>
        fetch(base + path, {
          ...options,
          headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json' },
        })
      let res = await get()
      if (!retried && [502, 503, 504].includes(res.status) && !res.headers.has('retry-after')) {
        retried = true
        await res.body?.cancel()
        await new Promise((resolve) => setTimeout(resolve, 500))
        res = await get()
      }
      const envelope = await readJson(res)
      complete(
        envelope?.content != null &&
          envelope.isValid !== false &&
          envelope.success !== false &&
          (!envelope.errors || (Array.isArray(envelope.errors) && !envelope.errors.length)),
      )
      return envelope.content
    }
    const account = await read('/account')
    verifyAccount(number, account)
    const raw = balance.parse(await read('/billing/balance'))
    identity(number, raw.accountNumber)
    const verifier = pagesVerifier(number)
    const pages: unknown[] = []
    for (let page = 0; page < maxPages; page++) {
      const data = pageSchema.parse(await read('/billing/invoices?page=' + page))
      pages.push(data)
      if (verifier.add(data, page)) return verifiedBilling(number, account, raw, pages)
    }
    throw new BillingError('INCOMPLETE')
  } catch (e) {
    if (e instanceof BillingError) throw e
    throw new BillingError(e instanceof z.ZodError || e instanceof SyntaxError ? 'INCOMPLETE' : 'NETWORK')
  }
}
