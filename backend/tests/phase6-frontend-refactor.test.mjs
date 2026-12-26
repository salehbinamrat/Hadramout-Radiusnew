import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 6 (God-File Decomposition): pppoe/users extracts Delete, Extend, and Print modals into _components', () => {
  const compDir = path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/_components');
  for (const fn of ['DeletePppoeUserModal.tsx', 'ExtendPppoeModal.tsx', 'PrintPppoeInvoiceModal.tsx']) {
    assert.ok(fs.existsSync(path.join(compDir, fn)), `Missing extracted modal component: ${fn}`);
  }
  const page = fs.readFileSync(path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/page.tsx'), 'utf8');
  assert.match(page, /from '\.\/_components\/DeletePppoeUserModal'/);
  assert.match(page, /from '\.\/_components\/ExtendPppoeModal'/);
  assert.match(page, /from '\.\/_components\/PrintPppoeInvoiceModal'/);
  assert.ok(page.split('\n').length < 2080, 'pppoe/users/page.tsx line count must decrease after extraction');
});

test('Phase 6 (Strict Typing): zero explicit any across Collector portal pages (billing, settlements, isolir)', () => {
  for (const rel of [
    'frontend/src/app/collector/(portal)/types.ts',
    'frontend/src/app/collector/(portal)/billing/page.tsx',
    'frontend/src/app/collector/(portal)/settlements/page.tsx',
    'frontend/src/app/collector/(portal)/isolir/page.tsx',
  ]) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, `Explicit any found in ${rel}`);
  }
});
