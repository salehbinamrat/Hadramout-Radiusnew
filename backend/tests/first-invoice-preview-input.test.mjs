import assert from 'node:assert/strict';
import test from 'node:test';
import { firstInvoicePreviewSchema } from '../src/server/validation/api-schemas.ts';

test('preview preserves the installation fee and rejects negative or non-finite amounts', () => {
  const base = { profileId: 'fixture' };
  assert.equal(firstInvoicePreviewSchema.parse(base).installationFee, undefined);
  for (const fee of [0, 1500, '1500']) {
    assert.equal(firstInvoicePreviewSchema.parse({ ...base, installationFee: fee }).installationFee, Number(fee));
  }
  for (const fee of [-1, Infinity, 'invalid']) {
    assert.equal(firstInvoicePreviewSchema.safeParse({ ...base, installationFee: fee }).success, false);
  }
});
