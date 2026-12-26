import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

test('Shared Types Contracts: subscribers, notifications, and theme modules exported with zero explicit any and palette parity', () => {
  const indexSrc = fs.readFileSync(path.join(rootDir, 'packages/shared-types/src/index.ts'), 'utf8');
  for (const mod of ['./subscribers', './notifications', './theme']) {
    assert.ok(indexSrc.includes(`export * from '${mod}'`), `Expected ${mod} export in shared-types/src/index.ts`);
    const modSrc = fs.readFileSync(path.join(rootDir, `packages/shared-types/src/${mod.slice(2)}.ts`), 'utf8');
    const anyHits = modSrc.match(/:\s*any\b|\bas\s+any\b|<any>|Array<any>/g) || [];
    assert.equal(anyHits.length, 0, `Expected 0 explicit any in ${mod}.ts`);
  }

  const themeSrc = fs.readFileSync(path.join(rootDir, 'packages/shared-types/src/theme.ts'), 'utf8');
  const mobileThemeSrc = fs.readFileSync(path.join(rootDir, 'mobile/shared_ui/lib/src/hadramout_theme.dart'), 'utf8');
  assert.ok(themeSrc.includes('#0f6b66') && mobileThemeSrc.includes('0xFF0F6B66'), 'Primary Olive-Turquoise must match across Web & Flutter');
  assert.ok(themeSrc.includes('#6e9a94') && mobileThemeSrc.includes('0xFF6E9A94'), 'Prominent Light Mode border must match across Web & Flutter');
});
