// Run from the project root with the full history. All synthetic mutations are
// confined to an unreferenced temporary object directory and temporary index.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {git} from './publisher-repository.mjs';
import {checkDelegationBoundary, checkReviewedInputs, checkIntegrationHistory, checkPlansHistory, plansHead, control} from './delegation-boundary-lab.mjs';

const head = git(['rev-parse', 'HEAD']);
checkDelegationBoundary(head);
console.log('PASS positive control, actual HEAD reviewed, production maintenance denied');
assert.throws(() => checkDelegationBoundary(control), assert.AssertionError);
console.log('PASS reject stale HEAD');
const objects = resolve(git(['rev-parse', '--git-path', 'objects']));
const temp = mkdtempSync(join(tmpdir(), 'scope-inputs-'));
try {
  process.env.GIT_INDEX_FILE = join(temp, 'index');
  process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
  process.env.GIT_OBJECT_DIRECTORY = temp;
  const queue = 'backend/src/server/services/retirement-queue.ts';
  const access = 'backend/src/server/services/voucher-access.ts';
  const blob = git(['rev-parse', 'HEAD:' + access]);
  git(['read-tree', head]);
  const tree = git(['write-tree']);
  checkReviewedInputs(tree);
  const base = '013925a9af84ba382a09c82d35008035d280a904';
  const commit = (snapshot, parent) => git(['-c','user.name=lab','-c','user.email=lab@example.invalid',
    'commit-tree',snapshot,'-p',parent,'-m','isolated protected tree rehearsal']);
  const reviewedTree = git(['rev-parse',plansHead+'^{tree}']);
  const squash = commit(reviewedTree, base);
  checkPlansHistory(squash);
  checkPlansHistory(commit(reviewedTree, squash));
  const qualified = commit(tree, plansHead);
  checkIntegrationHistory(qualified);
  const merge = snapshot => git(['-c','user.name=lab','-c','user.email=lab@example.invalid',
    'commit-tree',snapshot,'-p',plansHead,'-p',qualified,'-m','synthetic PR rehearsal']);
  checkIntegrationHistory(merge(tree));
  assert.throws(() => checkIntegrationHistory(merge(reviewedTree)), assert.AssertionError);
  checkIntegrationHistory(commit(tree, qualified));
  assert.throws(() => checkIntegrationHistory(commit(tree, control)), assert.AssertionError);
  console.log('PASS protected squash and descendant, reject wrong parent');
  git(['update-index','--add','--cacheinfo','100755',blob,access]);
  const drift = commit(git(['write-tree']),plansHead);
  assert.throws(() => checkIntegrationHistory(commit(tree, drift)), assert.AssertionError);
  git(['read-tree', plansHead]);
  git(['update-index','--add','--cacheinfo','100755',blob,access]);
  const oldDrift = commit(git(['write-tree']),base);
  assert.throws(() => checkPlansHistory(commit(reviewedTree, oldDrift)), assert.AssertionError);
  console.log('PASS reject changed protected mode in first integration even if reverted later');
  for (const [path, mode, oid] of [
    [queue, '100755', git(['rev-parse', 'HEAD:' + queue])],
    [access, '100644', git(['rev-parse', '013925a9af84ba382a09c82d35008035d280a904:' + access])],
    ['backend/src/server/services/radius/extra.ts'],
    ['backend/src/server/services/radius/coa.service.ts', '100644', 'f96550a57329c6035bd0ad6f9de6e61f024f81e2'],
    ['backend/src/server/services/radius/verified-disconnect.ts', '100644', '8681bb55491e1f1ba81ccf110b3394b46f87e501'],
    ['backend/src/app/api/radius/accounting/route.ts'],
    ['backend/prisma/seeds/permissions.ts'],
    ['backend/prisma/migrations/20270101000500_voucher_retirement/migration.sql'],
    ['backend/freeradius-config/extra.conf'],
    ['scripts/verify-dell42-maintenance.mjs'],
    ['scripts/dell42-worker-guest.sh'],
    ['scripts/dell42-worker-lab.sh'],
    ['scripts/dell42-maintenance-permit.mjs'],
    ['scripts/install-dell42-maintenance.sh'],
    ['scripts/sign-dell42-maintenance.sh'],
    ['scripts/fetch-dell42-evidence.mjs'],
    ['scripts/prepare-dell42-maintenance.mjs'],
    ['scripts/dell42-evidence.mjs'],
    ['frontend/vps-install/safe-update/worker.sh', '100644', git(['rev-parse','HEAD:frontend/vps-install/safe-update/worker.sh'])],
    ['frontend/vps-install/safe-update/db-backup-verify.sh'],
    ['deploy/migrations-v24.json'],
    ['deploy/check-migration-history.mjs'],
    ['backend/prisma/schema.prisma'],
    ['backend/prisma/migrations/20270101000600_plan_editions/migration.sql'],
    ['scripts/dell42-switch-lab.sh'],
    ['backend/src/server/services/radius/stock-audit.ts','100644','87eaa503c6af229ccd2a4b663d8d8701ff407e31'],
  ]) {
    git(['read-tree', head]);
    git(['update-index', '--add', '--cacheinfo', mode ?? '100644', oid ?? blob, path]);
    const mutated = git(['write-tree']);
    assert.throws(() => checkReviewedInputs(mutated), assert.AssertionError);
    console.log('PASS reject unreviewed input', path);
  }
} finally {
  rmSync(temp, {recursive: true, force: true});
}
