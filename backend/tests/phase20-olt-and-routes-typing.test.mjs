import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const TARGET_FILES = [
  'backend/src/lib/olt/vendors/huawei.ts',
  'backend/src/lib/olt/vendors/fiberhome.ts',
  'backend/src/lib/olt/vendors/bdcom.ts',
  'backend/src/app/api/whatsapp/broadcast-invoice/route.ts',
  'backend/src/app/api/manual-payments/[id]/route.ts',
];

const EXPLICIT_ANY_RE = /(?::\s*any\b|\bas\s+any\b|<any>|any\[\])/;
const CONSOLE_RE = /\bconsole\.(?:error|warn|log|debug)\b/;

test('Phase 20 (Strict Typing & Pino): zero explicit any, zero console.*, and zero stray BOM across OLT vendors and payment/broadcast routes', () => {
  for (const rel of TARGET_FILES) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(EXPLICIT_ANY_RE.test(content), false, `${rel} must not contain explicit any`);
    assert.equal(CONSOLE_RE.test(content), false, `${rel} must not contain console.* calls`);
    assert.equal(content.includes('\ufeff'), false, `${rel} must not contain stray BOM`);
  }
});

test('Phase 20 (Structured Logging & Typed Contracts): OLT vendors export typed records and routes use pino logError/logWarn', () => {
  const huawei = fs.readFileSync(path.join(ROOT, 'backend/src/lib/olt/vendors/huawei.ts'), 'utf8');
  const fiberhome = fs.readFileSync(path.join(ROOT, 'backend/src/lib/olt/vendors/fiberhome.ts'), 'utf8');
  const bdcom = fs.readFileSync(path.join(ROOT, 'backend/src/lib/olt/vendors/bdcom.ts'), 'utf8');
  const broadcast = fs.readFileSync(path.join(ROOT, 'backend/src/app/api/whatsapp/broadcast-invoice/route.ts'), 'utf8');
  const manualPay = fs.readFileSync(path.join(ROOT, 'backend/src/app/api/manual-payments/[id]/route.ts'), 'utf8');

  assert.match(huawei, /export interface HuaweiOnuRecord/);
  assert.match(fiberhome, /export interface FiberHomeOnuRecord/);
  assert.match(bdcom, /export interface BdcomOnuRecord/);
  assert.match(broadcast, /logError\(/);
  assert.match(manualPay, /logError\(/);
  assert.match(manualPay, /logWarn\(/);
});
