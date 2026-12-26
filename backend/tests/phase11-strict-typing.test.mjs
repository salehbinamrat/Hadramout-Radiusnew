import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 11 (Backend Strict Typing): zero explicit any across zte.ts, hioso.ts, pppoe/users/bulk/route.ts, and network/vpn-client/route.ts', () => {
  const targets = [
    'backend/src/lib/olt/vendors/zte.ts',
    'backend/src/lib/olt/vendors/hioso.ts',
    'backend/src/app/api/pppoe/users/bulk/route.ts',
    'backend/src/app/api/network/vpn-client/route.ts',
  ];
  for (const rel of targets) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, `${rel} must not contain explicit any`);
  }
});
