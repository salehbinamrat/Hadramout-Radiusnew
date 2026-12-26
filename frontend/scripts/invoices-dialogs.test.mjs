import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dialogsPath = path.resolve(__dirname, '../src/app/admin/invoices/_components/InvoiceDialogs.tsx');

test('Frontend Invoices Dialogs: RTL direction, zero explicit any, and all 4 dialog components exported', () => {
  const src = fs.readFileSync(dialogsPath, 'utf8');
  const anyMatches = src.match(/:\s*any\b|\bas\s+any\b|<any>|Array<any>/g) || [];
  assert.equal(anyMatches.length, 0, 'InvoiceDialogs.tsx must contain 0 explicit any');
  assert.equal((src.match(/dir="rtl"/g) || []).length, 4, 'All 4 invoice dialogs must set dir="rtl"');
  assert.match(src, /export function InvoiceDetailDialog/);
  assert.match(src, /export function InvoicePrintDialog/);
  assert.match(src, /export function InvoicePaymentDialog/);
  assert.match(src, /export function GenerateInvoiceDialog/);
});
