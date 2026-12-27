import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 9 (Strict Typing & CoA Hardening): zero explicit any in sync-mikrotik and coa-handler, and radclient uses a single shell-free implementation', () => {
  const syncPath = path.join(repoRoot, 'backend/src/app/api/pppoe/profiles/sync-mikrotik/route.ts');
  const syncSrc = fs.readFileSync(syncPath, 'utf8');
  assert.doesNotMatch(syncSrc, /:\s*any\b|as\s+any\b/, 'sync-mikrotik/route.ts must not contain explicit any');

  const coaPath = path.join(repoRoot, 'backend/src/server/services/radius/coa-handler.service.ts');
  const coaSrc = fs.readFileSync(coaPath, 'utf8');
  assert.doesNotMatch(coaSrc, /:\s*any\b|as\s+any\b/, 'coa-handler.service.ts must not contain explicit any');
  assert.doesNotMatch(coaSrc, /\bexecAsync\b|\/tmp\/coa-/, 'coa-handler.service.ts must not use shell exec or /tmp/coa-* files');
  assert.match(coaSrc, /await sendDisconnectRequest\(/);
  assert.doesNotMatch(coaSrc, /child_process|markSessionStopped|radacct\.updateMany/);
  const sender = fs.readFileSync(path.join(path.dirname(coaPath), 'coa.service.ts'), 'utf8');
  assert.match(sender, /execFileAsync\('radclient', args,/);
  assert.doesNotMatch(sender, /shell:\s*true/);
});

test('Phase 9 (VPN Client Decomposition): VpnCredentialsModal and ApplyRoutingModal extracted and page < 1460 LOC', () => {
  const compDir = path.join(repoRoot, 'frontend/src/app/admin/network/vpn-client/_components');
  for (const fn of ['VpnCredentialsModal.tsx', 'ApplyRoutingModal.tsx']) {
    assert.ok(fs.existsSync(path.join(compDir, fn)), `Missing extracted component: ${fn}`);
  }
  const page = fs.readFileSync(path.join(repoRoot, 'frontend/src/app/admin/network/vpn-client/page.tsx'), 'utf8');
  assert.match(page, /from '\.\/_components\/VpnCredentialsModal'/);
  assert.match(page, /from '\.\/_components\/ApplyRoutingModal'/);
  assert.ok(page.split('\n').length < 1460, `Expected vpn-client/page.tsx < 1460 LOC, got ${page.split('\n').length}`);
});
