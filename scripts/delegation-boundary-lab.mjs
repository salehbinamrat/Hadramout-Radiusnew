// Read-only CI assertions. No permit generation, installation or publishing.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {git} from './publisher-repository.mjs';
import {UNIFIED45} from './dell42-maintenance-permit.mjs';

export const control = 'c45221113e0d653cb1bd027f7307bec41bd06634';
export function checkDelegationBoundary(target) {
  assert.match(target, /^[0-9a-f]{40}$/);
  assert.equal(git(['rev-parse', 'HEAD']), target);
  git(['merge-base', '--is-ancestor', control, target]);
  const verify = revision => spawnSync(process.execPath, [
    'scripts/verify-dell42-maintenance.mjs', 'transition', UNIFIED45.baseline, revision,
  ], {encoding: 'utf8'});
  // Exercise both sides of the existing production boundary.
  assert.equal(verify(control).status, 0);
  const denied = verify(target);
  assert.equal(denied.status, 1);
  assert.equal(denied.stderr.trim(), 'DELL42_MAINTENANCE_HOLD');
  // Match all reviewed protected trees, including modes. Only the pinned
  // Prisma and deploy trees can differ from the verified schema-45 control.
  for (const [dir, oid] of [
    ['backend/prisma', 'f7d2cff8390c985ec6f81fb9220c878d08166fd5'],
    ['deploy', '70576ea9bba0a009de0d1be0e931c7d6424f8548'],
  ]) assert.equal(git(['rev-parse', target + ':' + dir]), oid);
  assert.equal(git(['diff', '--no-renames', '--name-status', control, target, '--',
    'backend/prisma/migrations']), 'A\tbackend/prisma/migrations/20270101000200_network_delegation/migration.sql');
  git(['diff', '--quiet', '--no-renames', control, target, '--',
    'VERSION', 'backend/freeradius-config', 'backend/src/app/api/radius', 'backend/src/app/api/network',
    'backend/src/server/services/radius', 'backend/src/server/services/mikrotik',
    'backend/src/server/services/network', 'backend/src/server/managed-links.ts',
    'frontend/vps-install', 'frontend/prisma', 'backend/src/server/services/voucher-access.ts',
    'scripts/mobile-local-tls.py', 'scripts/install-mobile-local-tls.sh',
    'backend/src/server/server-update-policy.ts', 'backend/src/server/update-readiness.ts',
    'scripts/dell42-maintenance-permit.mjs', 'scripts/verify-dell42-maintenance.mjs',
    'scripts/dell42-permit-state.mjs', 'scripts/install-dell42-maintenance.sh']);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkDelegationBoundary(process.argv[2]);
  console.log('Verified schema 46 lab inputs. Production schema 45 permit refused for this candidate.');
}
