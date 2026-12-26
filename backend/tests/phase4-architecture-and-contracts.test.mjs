import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 4 (Shared Contracts): packages/shared-types exports modular finance, health, and network contracts', () => {
  const index = fs.readFileSync(path.join(repoRoot, 'packages/shared-types/src/index.ts'), 'utf8');
  assert.match(index, /export \* from '\.\/finance';/);
  assert.match(index, /export \* from '\.\/health';/);
  assert.match(index, /export \* from '\.\/network';/);

  for (const mod of ['finance.ts', 'health.ts', 'network.ts']) {
    const p = path.join(repoRoot, 'packages/shared-types/src', mod);
    assert.ok(fs.existsSync(p), `Missing shared-types module: ${mod}`);
    const content = fs.readFileSync(p, 'utf8');
    assert.doesNotMatch(content, /:\s*any\b|as\s+any\b/, `${mod} must not contain explicit any`);
  }
});

test('Phase 4 (Prisma Hygiene): zero loose .sql files directly in backend/prisma/ and Hadramout default coordinates set', () => {
  const prismaDir = path.join(repoRoot, 'backend/prisma');
  const looseSql = fs
    .readdirSync(prismaDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.sql'))
    .map((e) => e.name);
  assert.deepEqual(looseSql, [], `Loose SQL files found in backend/prisma/: ${looseSql.join(', ')}`);

  const schema = fs.readFileSync(path.join(prismaDir, 'schema.prisma'), 'utf8');
  assert.doesNotMatch(schema, /-7\.071273611475302/, 'Legacy Indonesia default latitude must be replaced');
  assert.doesNotMatch(schema, /108\.04475042198051/, 'Legacy Indonesia default longitude must be replaced');
  assert.match(schema, /defaultLat\s+Float\s+@default\(14\.5425\)/);
  assert.match(schema, /defaultLon\s+Float\s+@default\(49\.1242\)/);
});
