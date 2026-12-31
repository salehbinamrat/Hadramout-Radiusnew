// Contract probes only. No real provider endpoint or credential participates.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { encryptSecret } from '../src/server/crypto/secret-vault.ts'
import {
  verifiedBilling,
  fetchStarlinkEnterpriseBilling,
} from '../src/server/services/network/starlink-sync.ts'
import { payment, summarize } from '../src/server/services/network/starlink-ledger.ts'
process.env.SECRETS_ENCRYPTION_KEY = randomUUID()
const number = 'ACC-LAB01',
  account = { accountNumber: number },
  encrypted = encryptSecret(randomUUID())
const balances = [
  { currency: 'USD', dueAmount: 100 },
  { currency: 'EUR', dueAmount: -2.51 },
]
const bill = { invoiceId: 'INV-1', currency: 'USD', dueAmount: 100, status: 'OPEN', dueDate: '2027-01-08' }
const first = {
  pageIndex: 0,
  totalCount: 6,
  results: [
    bill,
    ...Array.from({ length: 4 }, (_, i) => ({
      ...bill,
      invoiceId: 'H-' + i,
      dueAmount: 0,
      status: 'CLOSED',
    })),
  ],
}
const last = {
  pageIndex: 1,
  totalCount: 6,
  results: [{ ...bill, invoiceId: 'H-5', dueAmount: 0, status: 'PAID' }],
}
const docs = [first, last]
const read = () => fetchStarlinkEnterpriseBilling(number, 'fixture', encrypted)
function fixture(t, modify = () => {}) {
  const paths = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = url.split('/v2').at(-1)
    const index = paths.push(path) - 1
    assert.equal(init.redirect, 'error')
    if (!index) return Response.json({ access_token: 'test-only' })
    assert.equal(init.headers.Authorization, 'Bearer test-only')
    return modify(index) ?? Response.json({ content: [null, account, { balances }, ...docs][index] })
  })
  return paths
}
test('same authorization, explicit account first, six invoices across two pages, credit without inferred currency', async (t) => {
  const paths = fixture(t)
  const r = await read()
  assert.deepEqual(paths.slice(1), [
    '/account',
    '/billing/balance',
    '/billing/invoices?page=0',
    '/billing/invoices?page=1',
  ])
  assert.equal(r.invoices.length, 6)
  assert.equal(r.invoices[5].reference, 'H-5')
  assert.equal(r.invoices[5].status, 'PAID')
  assert.equal(r.balances[1].dueAmount, -2.51)
  assert.equal(r.balanceDue, null)
})
for (const [cause, index, reply] of [
  ['IDENTITY', 1, () => Response.json({ content: { accountNumber: 'ACC-OTHER' } })],
  ['AUTH', 2, () => new Response(null, { status: 401 })],
  ['SCOPE', 3, () => new Response(null, { status: 403 })],
  ['RATE', 3, () => new Response(null, { status: 429 })],
  [
    'NETWORK',
    4,
    () => {
      throw Error('fixture unavailable')
    },
  ],
  ['INCOMPLETE', 4, () => Response.json({ content: last, errors: ['partial'] })],
])
  test('discard an entire failed statement ' + cause, async (t) => {
    const paths = fixture(t, (i) => (i === index ? reply() : undefined))
    await assert.rejects(read(), { code: cause })
    assert.equal(paths.length, index + 1)
  })
test('unknown completion, gaps, duplicates, identity mismatch and inconsistent totals fail closed', () => {
  for (const pages of [
    [],
    [first],
    [first, first],
    [first, { ...last, pageIndex: 2 }],
    [first, { ...last, totalCount: 4 }],
    [first, { ...last, accountNumber: 'ACC-BAD' }],
    [{ results: [] }],
    [first, { ...last, results: [bill] }],
    [first, { ...last, results: [{ ...last.results[0], accountNumber: 'ACC-OTHER' }] }],
  ])
    assert.throws(() => verifiedBilling(number, account, { balances }, pages))
  assert.throws(() => verifiedBilling(number, account, { balances: [...balances, balances[0]] }, docs))
  assert.throws(() => verifiedBilling(number, account, { balances: [] }, docs))
})
test('Aden midnight, zero, partial, unknown and credit are not paid', () => {
  const due = new Date('2027-01-07T22:00:00Z')
  assert.equal(payment(due, 100, Date.parse('2027-01-07T20:59:59Z')).days, 1)
  assert.equal(payment(due, 100, Date.parse('2027-01-07T21:00:00Z')).status, 'TODAY')
  assert.equal(payment(due, 100, Date.parse('2027-01-08T21:00:00Z')).status, 'OVERDUE')
  assert.equal(payment(due, 0).status, 'NO_DUE')
  assert.equal(payment(due, -1).status, 'CREDIT')
  assert.equal(payment(due, null).status, 'UNKNOWN')
})
test('two dishes one payer: one balance, one installment, one draft per milestone. Avoid stale, ambiguous or paid claims', () => {
  const r = verifiedBilling(number, account, { balances }, docs)
  const now = new Date('2027-01-01T10:00:00Z')
  const a = { ...r, verifiedAt: now, group: 'A', payers: ['001', '001'] }
  const totals = summarize([a, a], now)
  assert.deepEqual(totals.minorUnits, { USD: 10000 })
  assert.deepEqual(totals.forecast, { USD: 10000 })
  assert.equal(totals.drafts.length, 1)
  for (const change of [{ failure: 'AUTH' }, { review: true }, { verifiedAt: new Date(+now - 86400000) }]) {
    const invalid = summarize([{ ...a, ...change }], now)
    assert.deepEqual(invalid.minorUnits, {})
    assert.deepEqual(invalid.drafts, [])
  }
  for (const change of [
    { payers: ['001', '002'] },
    { invoices: [] },
    { invoices: [{ ...r.invoices[0], status: 'PAID' }] },
  ])
    assert.deepEqual(summarize([{ ...a, ...change }], now).drafts, [])
  const partial = {
    ...a,
    balances: [{ ...balances[0], dueAmount: 25, due: bill.dueDate }],
    invoices: [{ ...r.invoices[0], amount: 25, status: 'PARTIALLY_PAID', paid: 75 }],
  }
  assert.equal(summarize([partial], now).drafts[0].amount, 25)
})
