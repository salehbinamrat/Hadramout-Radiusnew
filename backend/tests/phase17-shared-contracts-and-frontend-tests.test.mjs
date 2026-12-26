import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

test('Phase 17 (Shared Contracts & Frontend Test Expansion): shared-types expanded and 3 new frontend test suites added', () => {
  for (const rel of [
    'packages/shared-types/src/subscribers.ts',
    'packages/shared-types/src/notifications.ts',
    'packages/shared-types/src/theme.ts',
    'frontend/scripts/light-theme-contrast.test.mjs',
    'frontend/scripts/invoices-dialogs.test.mjs',
    'frontend/scripts/shared-types-contracts.test.mjs',
  ]) {
    assert.equal(fs.existsSync(path.join(rootDir, rel)), true, `Expected ${rel} to exist`);
  }
});
