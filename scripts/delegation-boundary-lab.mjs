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
    ['backend/prisma', '76e4df60f0fe4c1a45015c704a95df46a43f93f3'],
    ['backend/src/server/services/radius', '2308f0aa498b41543e317fb4ffb36417ba4a9994'],
    ['backend/src/server/services/network', '722fb216156e7357b946d4e43992661f8f6dfd6e'],
    ['backend/src/server/services/voucher-access.ts', 'd2a9c7e199161450bdb507eb8cc3ad2fe789b92d'],
    ['deploy', 'fd27cf750e9906b5cd508e38391da573f192de43'],
  ]) assert.equal(git(['rev-parse', target + ':' + dir]), oid);
  assert.equal(git(['diff', '--no-renames', '--name-status', control, target, '--',
    'backend/prisma/migrations']), 'A\tbackend/prisma/migrations/20270101000200_network_delegation/migration.sql\nA\tbackend/prisma/migrations/20270101000300_radius_remediation/migration.sql\nA\tbackend/prisma/migrations/20270101000400_router_custody/migration.sql\nA\tbackend/prisma/migrations/20270101000500_voucher_retirement/migration.sql');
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
  console.log('Verified schema 49 lab inputs. Production schema 45 permit refused for this candidate.');
}
