import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 8 (God-File Decomposition): ImportPppoeModal extracted, zero inline SimpleModal in page.tsx, and page < 1620 LOC', () => {
  const modalPath = path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/_components/ImportPppoeModal.tsx');
  assert.ok(fs.existsSync(modalPath), 'Missing ImportPppoeModal.tsx');

  const modalSrc = fs.readFileSync(modalPath, 'utf8');
  assert.doesNotMatch(modalSrc, /Disarankan/, 'Indonesian string Disarankan must be localized');

  const pagePath = path.join(repoRoot, 'frontend/src/app/admin/pppoe/users/page.tsx');
  const page = fs.readFileSync(pagePath, 'utf8');
  assert.match(page, /from '\.\/_components\/ImportPppoeModal'/);
  assert.doesNotMatch(page, /<SimpleModal\b/, 'page.tsx must not contain inline SimpleModal definitions');
  assert.ok(page.split('\n').length < 1620, `Expected pppoe/users/page.tsx < 1620 LOC, got ${page.split('\n').length}`);
});

test('Phase 8 (OLT Strict Typing): zero explicit any in backend/src/lib/olt/poller.ts and vendors/modules.ts', () => {
  for (const rel of ['backend/src/lib/olt/poller.ts', 'backend/src/lib/olt/vendors/modules.ts']) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, `${rel} must not contain explicit any`);
  }
});
