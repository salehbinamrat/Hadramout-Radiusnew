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
  // schema, deploy and service inputs can differ from the verified schema-45 control.
  for (const [dir, oid] of [
    ['backend/prisma', '48a29fa0cabe356f36f4e5dae2a225376b277b07'],
    ['backend/src/server/services/radius', '595ca907bd855914b777d98c4a48d1e395448c7d'],
    ['backend/src/server/services/network', '722fb216156e7357b946d4e43992661f8f6dfd6e'],
    ['backend/src/server/services/voucher-access.ts', '1428cb1b363a8188d423ad4e9f2940fb86299b13'],
    ['deploy', 'e5eb4b8a45c5f2296e92fde3c463a8fcfe3a6be9'],
  ]) assert.equal(git(['rev-parse', target + ':' + dir]), oid);
  assert.equal(git(['diff', '--no-renames', '--name-status', control, target, '--',
    'backend/prisma/migrations']), 'A\tbackend/prisma/migrations/20270101000200_network_delegation/migration.sql\nA\tbackend/prisma/migrations/20270101000300_radius_remediation/migration.sql\nA\tbackend/prisma/migrations/20270101000400_router_custody/migration.sql');
  git(['diff', '--quiet', '--no-renames', control, target, '--',
    'VERSION', 'backend/freeradius-config', 'backend/src/app/api/radius', 'backend/src/app/api/network',
     'backend/src/server/services/mikrotik',
     'backend/src/server/managed-links.ts',
    'frontend/vps-install', 'frontend/prisma',
    'scripts/mobile-local-tls.py', 'scripts/install-mobile-local-tls.sh',
    'backend/src/server/server-update-policy.ts', 'backend/src/server/update-readiness.ts',
    'scripts/dell42-maintenance-permit.mjs', 'scripts/verify-dell42-maintenance.mjs',
    'scripts/dell42-permit-state.mjs', 'scripts/install-dell42-maintenance.sh']);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkDelegationBoundary(process.argv[2]);
  console.log('Verified schema 48 lab inputs. Production schema 45 permit refused for this candidate.');
}
