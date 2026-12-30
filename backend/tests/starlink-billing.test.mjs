import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as profiles from '../src/lib/network/starlink-profile-parser.ts'

const row = (reference, changes = {}) => ({
  group: 'account-a', source: 'MANUAL', currency: 'USD', balanceDue: 47.35, archived: false,
  dueDate: new Date('2027-02-10'), invoices: [{ reference }], ...changes,
})
const summarize = (...rows) => profiles.starlinkBillingTotals(rows)
test('same account bill is counted once, independent accounts and distinct invoices remain separate', () => {
  const bills = [row('INV-2'), row(' inv-2 '), row('INV-3'), row('INV-2', { group: 'account-b' }),
    row('INV-2', { archived: true, balanceDue: 34 }), row('INV-2', { group: null }),
    row('INV-4', { currency: 'SAR', balanceDue: 18.6 }), row(null, { balanceDue: null })]
  for (const order of [bills, [...bills].reverse()])
    assert.deepEqual(summarize(...order), { minorUnits: { USD: 14205, SAR: 1860 }, review: 0 })
})
test('anonymous or conflicting bills cannot silently inflate or bias a shared account balance', () => {
  assert.deepEqual(summarize(row('')), { minorUnits: { USD: 4735 }, review: 0 })
  for (const bills of [
    [row(''), row(null)], [row('INV-1'), row(' ')], [row('A'), row('A', { currency: 'SAR' })],
    [row('A'), row('A', { dueDate: null })], [row('A'), row('A', { balanceDue: 50 })],
  ]) {
    assert.deepEqual(summarize(...bills, row(null, { group: 'other', balanceDue: 10 })),
      { minorUnits: { USD: 1000 }, review: 1 })
  }
})
test('verified official account totals are counted once, never combined with manual device entries', () => {
  const official = row(null, { source: 'ENTERPRISE', balanceDue: 14 })
  assert.deepEqual(summarize(row('old invoice'), official, official), { minorUnits: { USD: 1400 }, review: 0 })
  assert.deepEqual(summarize(official, { ...official, balanceDue: 15 }), { minorUnits: {}, review: 1 })
})
