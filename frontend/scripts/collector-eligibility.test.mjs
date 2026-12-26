import assert from 'node:assert/strict';
import test from 'node:test';
import { canCollect } from '../src/app/collector/(portal)/types.ts';

const invoice = {
  id: 'inv1', invoiceNumber: 'I-01', userId: 'a', status: 'PENDING',
  transferPending: false, collectionKind: 'RENEWAL', collectionLabel: 'تجديد',
  amount: 1500, dueDate: '2026-01-01T00:00:00Z',
};

test('only complete pending and overdue invoices of the selected subscriber are collectible', () => {
  for (const status of ['PENDING', 'OVERDUE']) {
    assert.equal(canCollect({ ...invoice, status }, 'a'), true);
  }
  assert.equal(canCollect(invoice, 'b'), false);
  for (const key of Object.keys(invoice)) {
    assert.equal(canCollect({ ...invoice, [key]: undefined }, 'a'), false, key);
  }
});

test('settled, blocked and malformed collection rows cannot initiate payment', () => {
  for (const change of [
    { status: 'PAID' }, { status: 'CANCELLED' }, { transferPending: true },
    { dueDate: 'invalid' }, { amount: 0 }, { amount: -10 }, { amount: Infinity },
    { amount: '42' }, { invoiceNumber: ' ' }, { collectionKind: 'UNKNOWN' },
  ]) assert.equal(canCollect({ ...invoice, ...change }, 'a'), false);
});
