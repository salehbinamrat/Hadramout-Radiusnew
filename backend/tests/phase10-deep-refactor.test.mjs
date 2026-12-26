import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 10 (Strict Typing): zero explicit any in customer/wifi/route.ts and vpn-server/setup/route.ts', () => {
  for (const rel of [
    'backend/src/app/api/customer/wifi/route.ts',
    'backend/src/app/api/network/vpn-server/setup/route.ts',
  ]) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, `${rel} must not contain explicit any`);
  }
});

test('Phase 10 (VPN Server Decomposition): WireGuardPanelModal and L2tpControlModal extracted and page < 1440 LOC', () => {
  const compDir = path.join(repoRoot, 'frontend/src/app/admin/network/vpn-server/_components');
  for (const fn of ['WireGuardPanelModal.tsx', 'L2tpControlModal.tsx']) {
    assert.ok(fs.existsSync(path.join(compDir, fn)), `Missing extracted component: ${fn}`);
  }
  const page = fs.readFileSync(path.join(repoRoot, 'frontend/src/app/admin/network/vpn-server/page.tsx'), 'utf8');
  assert.match(page, /from '\.\/_components\/WireGuardPanelModal'/);
  assert.match(page, /from '\.\/_components\/L2tpControlModal'/);
  assert.ok(page.split('\n').length < 1440, `Expected vpn-server/page.tsx < 1440 LOC, got ${page.split('\n').length}`);
});
