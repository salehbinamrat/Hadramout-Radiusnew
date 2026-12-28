import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isReconciledReversal, reverseCashTopup, ReversalConflict } from '../src/server/finance/invoice-reversal.ts';
import { assertManualReferences, LedgerConflict } from '../src/server/finance/invoice-ledger-guard.ts';

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('M03: no issued invoice or payment history is deleted by invoice, registration or topup cleanup', () => {
  for (const path of ['invoices', 'admin/registrations/[id]', 'customer/topup-direct']) {
    assert.doesNotMatch(source('../src/app/api/' + path + '/route.ts'), /\.(?:invoice|payment|transaction)\.delete(?:Many)?\(/);
  }
  assert.doesNotMatch(source('../../frontend/src/app/admin/invoices/page.tsx'), /handleDeleteInvoice|invoiceApi\.delete/);
  for (const name of ['invoice_detail_screen', 'invoice_list_screen', 'invoice_tools']) {
    assert.doesNotMatch(source('../../mobile/admin_app/lib/features/invoices/' + name + '.dart'),
      /InvoiceTools\.delete|_api\.delete\('\/api\/invoices'/);
  }
});

test('M03: protected system references and legacy invoice numbers cannot be edited as manual journal rows', async () => {
  const tx = { invoice: { findFirst: async ({where}) => where.invoiceNumber.in.includes('older-bill') } };
  for (const reference of ['INV-123', '  rEv-123 ', 'topup-42', 'AUTO-RENEW-1', 'older-bill']) {
    await assert.rejects(assertManualReferences(tx, ['OTHER', reference]), LedgerConflict);
  }
  await assertManualReferences(tx, [null, 'OTHER']);
});

test('M03: only a balanced, documented reversal with an independent reviewer is reconciled', () => {
  const paidAt = new Date('2026-04-09T20:55:00Z');
  const amount = 10000;
  const invoice = { status: 'CANCELLED', invoiceNumber: 'ABC', amount, invoiceType: 'TOPUP',
    userId: 'sub', paymentMethod: 'cash', paidAt, paidById: null, settlementConfirmedAt: null, settlementConfirmedById: null };
  const receipt = { v: 1, kind: 'TOPUP', actorId: 'x', userId: 'sub', before: 150, credit: amount,
    after: 10150, userUpdatedAt: paidAt.toISOString() };
  const payment = { id: 'p', invoiceId: 'i', invoice, status: 'reversed', amount,
    method: 'cash', gatewayId: null, paidAt, notes: JSON.stringify(receipt) };
  const charge = { id: 't', reference: 'INV-ABC', type: 'INCOME', categoryId: 'c', amount, createdBy: 'x',
    pppoeUserId: 'sub', date: paidAt };
  const info = { v: 1, kind: 'CASH_TOPUP_REVERSAL', actorId: 'x', reviewerId: 'y',
    invoiceId: 'i', paymentId: 'p', originalTransactionId: 't', reason: 'شحن بالخطأ',
    amount, userId: 'sub', invoiceNumber: 'ABC', before: 10150, after: 150 };
  const credit = { ...charge, id: 'r', reference: 'REV-ABC', amount: -amount, createdBy: 'y', notes: JSON.stringify(info) };
  const collector = { ...payment, method: 'collector_cash', invoice: { ...invoice, paidById: 'x' } };
  assert.ok(isReconciledReversal(payment, [charge, credit]));
  assert.ok(isReconciledReversal(collector, [credit, charge]));
  for (const rows of [[charge], [credit], [charge, credit, credit], [charge, charge, credit],
      [charge, { ...credit, amount: -9999 }], [charge, { ...credit, notes: 'missing' }],
      [charge, { ...credit, pppoeUserId: 'other' }], [{ ...charge, pppoeUserId: 'other' }, credit],
      [{ ...charge, date: new Date(+paidAt - 1) }, credit], [charge, { ...credit, date: new Date(+paidAt - 1) }],
      [charge, { ...credit, date: new Date('2026-04-09T21:00:00Z') }]]) {
    assert.equal(isReconciledReversal(payment, rows), false, JSON.stringify(rows));
  }
  for (const change of [{ reason: '' }, { actorId: 'y' }, { invoiceNumber: 'XYZ' }, { amount: 9999 },
      { before: 10000 }, { after: 0 }, { userId: 'other' }, { reviewerId: 'x' }]) {
    assert.equal(isReconciledReversal(payment, [charge, { ...credit, notes: JSON.stringify({ ...info, ...change }) }]), false);
  }
  for (const change of [{ credit: 9999 }, { actorId: 'y' }, { userId: 'other' }, { kind: 'RENEWAL' },
      { before: 0 }, { after: 10000 }]) {
    assert.equal(isReconciledReversal({ ...payment, notes: JSON.stringify({ ...receipt, ...change }) }, [charge, credit]), false);
  }
  for (const change of [{ paidAt: new Date(+paidAt - 1) }, { notes: null }, { gatewayId: 'provider' },
      { method: 'gateway' }, { method: 'collector_cash' }, { invoice: { ...invoice, userId: 'other' } },
      { invoice: { ...invoice, settlementConfirmedAt: paidAt } }, { invoice: { ...invoice, paymentMethod: 'gateway' } },
      { invoice: { ...invoice, status: 'PAID' } }]) {
    assert.equal(isReconciledReversal({ ...payment, ...change }, [charge, credit]), false);
  }
});

test('M03: a concurrent reversal conflict is recognizable on both Prisma drivers, unrelated errors propagate', async () => {
  const fail = error => reverseCashTopup({ $transaction: async () => { throw error; } },
    { invoiceId: 'i', invoiceNumber: 'ABC', amount: 10000, reason: 'شحن بالخطأ' }, 'y');
  await assert.rejects(fail({ code: 'P2034' }), ReversalConflict);
  for (const code of ['1020', '1205', '1213']) {
    await assert.rejects(fail({ code: 'P2010', meta: { code } }), ReversalConflict);
    await assert.rejects(fail({ code: 'P2010', meta: {
      driverAdapterError: { cause: { originalCode: code } },
    } }), ReversalConflict);
  }
  const other = { code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '1146' } } } };
  await assert.rejects(fail(other), error => error === other);
});
