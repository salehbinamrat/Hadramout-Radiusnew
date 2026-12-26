import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 7 (God-File Decomposition): SyncAuditModal and SyncMikrotikModal extracted and page < 1860 LOC', () => {
  const compDir = path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/_components');
  for (const fn of ['SyncAuditModal.tsx', 'SyncMikrotikModal.tsx']) {
    assert.ok(fs.existsSync(path.join(compDir, fn)), `Missing extracted component: ${fn}`);
  }
  const page = fs.readFileSync(path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/page.tsx'), 'utf8');
  assert.match(page, /from '\.\/_components\/SyncAuditModal'/);
  assert.match(page, /from '\.\/_components\/SyncMikrotikModal'/);
  assert.ok(page.split('\n').length < 1860, `Expected pppoe/users/page.tsx < 1860 LOC, got ${page.split('\n').length}`);

  const auditModal = fs.readFileSync(path.join(compDir, 'SyncAuditModal.tsx'), 'utf8');
  assert.doesNotMatch(auditModal, /Detail kegagalan|Memperbaiki/, 'Indonesian strings must be localized');
});

test('Phase 7 (Backend Strict Typing): zero explicit any in backend/src/lib/network/fiber-prisma.ts', () => {
  const fiberPath = path.join(repoRoot, 'backend/src/lib/network/fiber-prisma.ts');
  const content = fs.readFileSync(fiberPath, 'utf8');
  assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, 'fiber-prisma.ts must not contain explicit any');
});
