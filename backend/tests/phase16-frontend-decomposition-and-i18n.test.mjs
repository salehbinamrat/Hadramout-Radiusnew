import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

const ANY_PATTERN = /:\s*any\b|\bas\s+any\b|<any>|Array<any>/g;
const INDO_PATTERN = /\b(Pelanggan|Tagihan|Disarankan|Berhasil|Gagal|Simpan|Hapus|Tambah|Cari|Pilih|Tanggal|Harga|Paket|Aktif|Nonaktif|Tunggu)\b/;

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

test('Phase 16 (Invoices Decomposition): InvoiceDialogs extracted with zero explicit any and invoices/page.tsx < 1200 LOC', () => {
  const dialogsSrc = fs.readFileSync(
    path.join(rootDir, 'frontend/src/app/admin/invoices/_components/InvoiceDialogs.tsx'),
    'utf8'
  );
  const pageSrc = fs.readFileSync(
    path.join(rootDir, 'frontend/src/app/admin/invoices/page.tsx'),
    'utf8'
  );

  assert.equal((dialogsSrc.match(ANY_PATTERN) || []).length, 0, 'InvoiceDialogs.tsx must have 0 explicit any');
  assert.match(dialogsSrc, /export function InvoiceDetailDialog/);
  assert.match(dialogsSrc, /export function InvoicePrintDialog/);
  assert.match(dialogsSrc, /export function InvoicePaymentDialog/);
  assert.match(dialogsSrc, /export function GenerateInvoiceDialog/);

  const pageLines = pageSrc.split('\n').length;
  assert.ok(pageLines < 1200, `Expected invoices/page.tsx < 1200 LOC, got ${pageLines}`);
  assert.match(pageSrc, /InvoiceDetailDialog/);
});

test('Phase 16 (Frontend Localization Sweep): zero residual Indonesian terms in frontend/src', () => {
  const files = walkFiles(path.join(rootDir, 'frontend/src'));
  const offenders = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (INDO_PATTERN.test(src)) offenders.push(path.relative(rootDir, f));
  }
  assert.deepEqual(offenders, [], `Found residual Indonesian strings in: ${offenders.join(', ')}`);
});
