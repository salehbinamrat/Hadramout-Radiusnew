// Read-only CI assertions. No permit generation, installation or publishing.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {git} from './publisher-repository.mjs';
import {UNIFIED45} from './dell42-maintenance-permit.mjs';

const release50='7fc99f05ede7aeb2f23cdc305352144afb9ed9a1';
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
  git(['merge-base', '--is-ancestor', reviewed49, target]);
  checkIntegrationHistory(release50);
  git(['merge-base','--is-ancestor',release50,target]);
  const parents=git(['show','-s','--format=%P',target]).split(' ');
  if(parents.length===2){
    assert.equal(parents[0],release50);
    assert.equal(git(['rev-parse',parents[1]+'^{tree}']),git(['rev-parse',target+'^{tree}']));
    git(['merge-base','--is-ancestor',release50,parents[1]]);
  } else assert.equal(parents.length,1);
  // The signed control is still pinned to #38. Explicitly allow only this
  // reviewed protected delta in the *lab*. Never authorize the new tree.
  const next=new Map(finalRoots);
  next.set('backend/src/server/services/radius','8d9b283cac40e5084844f663cef7a9062b4cac93');
  checkStep(release50,target,[...next],[
    ['backend/src/server/services/radius/attempts.ts','c7dc10e7af586694dbc816d71fc376978402dc70','3c2311741562ad76cadefdfd64d2371be73df3f0'],
    ['backend/src/server/services/radius/import-stock.ts','1c26ad41c8b314e1675bd47fb2d7defa27ddd146','37815e8394536cb27922fb6f60f730ef88f863f2'],
    ['scripts/dell42-worker-guest.sh','6355a038bedc3b430512926e71946bff0527a412','04d21f809537865246caa39b800dfebc3a757b82'],
  ],[...maintenanceChanges.map(([path])=>path),'scripts/dell42-supervisor-exchange.py','scripts/dell42-radius-site.py']);
  const hold=spawnSync(process.execPath,[
    'scripts/verify-dell42-maintenance.mjs','transition50',UNIFIED45.baseline,target,
  ],{encoding:'utf8'});
  assert.equal(hold.status,1);
  assert.equal(hold.stderr.trim(),'DELL42_MAINTENANCE_HOLD');
  const qualified = spawnSync(process.execPath, [
    'scripts/verify-dell42-maintenance.mjs', 'transition50', UNIFIED45.baseline, release50,
  ], {encoding:'utf8'});
  assert.equal(qualified.status, 0, qualified.stderr);
}

// First re-validate the entire #36 boundary against the schema-45 control.
// Then require a closed set of exact blob changes from that immutable parent.
// The production verifier above must still refuse the actual HEAD.
const reviewed49 = '013925a9af84ba382a09c82d35008035d280a904';
const protectedChanges = [
  ['backend/prisma/seeds/permissions.ts', '3775e6bd65d5b7160547b2b693230bd02357e5ff', '70ce34c88c215243f93ce10ecf02a9bedf5380e8'],
  ['backend/src/app/api/radius/accounting/route.ts', '9eaac453969eb4de70cbb85a6f7cb0d78fbbf7d9', 'cdc49f11663cd8758901d629d0ca9365aed5112c'],
  ['backend/src/server/services/radius/coa.service.ts', 'f96550a57329c6035bd0ad6f9de6e61f024f81e2', 'cff2ce3d7abf68200ecbe1b9e284921c8d99d1c2'],
  ['backend/src/server/services/radius/radacct-retention.ts', '085b684d8fd812cf2c33d27d1f91e16565841c82', 'a52de93a3ac6daf3ba6df12c010c258a5956bd03'],
  ['backend/src/server/services/radius/verified-disconnect.ts', '648da797251617bfe3c68969b7648fe83136db48', 'cd56c093c5af0b6581f7f8c0a74353141e6f996d'],
  ['backend/src/server/services/radius/voucher-balance.ts', '9b9be07d4ea7952f4bd68da7906f716eeb9e8ccc', '1c1b6de7ac5832870931aed6a5eea03111e31943'],
  ['backend/src/server/services/radius/voucher-import.ts', 'd528cd579998cfad76339fe8836c24f008e15750', 'a0f13a1b17c54c661efe38a73b456b2aad9ee747'],
  ['backend/src/server/services/retirement-queue.ts', null, '10a10a9a7edc0abe27fe45344506b29ab84f1cf6'],
  ['backend/src/server/services/voucher-access.ts', 'd2a9c7e199161450bdb507eb8cc3ad2fe789b92d', '206d0ef5d7b500d162abfbe5bbb048d11d222000'],
];

const qualified49 = 'f45acab46671ad975e843809c4184efc74085c92';
// Keep every previous control. Check the new diff separately against the
// immutable qualification commit, including both old and new blob identities.
const editionChanges = [
  ['backend/prisma/migrations/20270101000600_plan_editions/migration.sql',null,'7f64a006032f14998a3512453179dfb9d649e00b'],
  ['backend/prisma/schema.prisma','011f3396e2f9c8d39b169ec4be697ad9c51abf97','992f2cc983318beb563202d454592feec3abd759'],
  ['backend/src/server/services/radius/stock-audit.ts','87eaa503c6af229ccd2a4b663d8d8701ff407e31','c021597fb8e2de02d6284dc150aab4a954143b2e'],
  ['deploy/check-migration-history.mjs','d39da9c83124bf9073de900a1745fedff54a1c57','35a546cf8b8affd9a5e2d393f39fe0f0b670ac86'],
  ['deploy/migrations-v24.json','eefe74facd1df54884a9acb2c4b41d9e90afe51a','9e80cd0fd5c3bb16b9640a3ab948de1e1e4be65d'],
  ['scripts/dell42-switch-lab.sh','3c5ab81e6ea561d5a8e090ae9945ebc66c59d3fa','03af6836300ea6bb0afcba9dbf10aa2325bfdb6c'],
];

const roots = [
    ['backend/prisma', '14fb88a8f4142e50c88ae6fea8913e304d38de47'],
    ['backend/src/server/services/radius', '703ae2ec40590e26e9db3cbedef0690f58dfbb07'],
    ['backend/src/app/api/radius', '2294bd868196a85ee792ef9d1337964649833cdd'],
    ['backend/src/server/services/voucher-access.ts', '206d0ef5d7b500d162abfbe5bbb048d11d222000'],
    ['backend/src/server/services/retirement-queue.ts', '10a10a9a7edc0abe27fe45344506b29ab84f1cf6'],
];
const finalRoots = new Map(roots);
finalRoots.set('backend/prisma','b55c2714c4f8fc6f95f18e5380b9871ce194bfdd');
finalRoots.set('backend/src/server/services/radius','24984c219d9907c55bd4c539006c9e4da72ae34f');

// Every checkout must match the entire two-stage delta from the reviewed
// main commit, including old and new blob identities and modes.
export function checkPlansInputs(target) {
  assert.match(target, /^[0-9a-f]{40}$/);
  checkSchema49(reviewed49);
  checkStep(reviewed49, target, [...finalRoots], [...protectedChanges, ...editionChanges]);
}

function checkStages(checkpoint, target) {
  checkStep(reviewed49, checkpoint, roots, protectedChanges);
  checkStep(checkpoint, target, [...finalRoots], editionChanges);
}

export function checkPlansHistory(target) {
  checkPlansInputs(target);
  const history = git(['rev-list', reviewed49 + '..' + target]).split('\n');
  if (history.includes(qualified49)) {
    git(['merge-base', '--is-ancestor', qualified49, target]);
    return checkStages(qualified49, target);
  }

  // main requires squash. Pin its first integrated commit directly to #36,
  // not to a mutable branch, and validate it as well as today's HEAD.
  const integrated = git(['rev-list', '--first-parent', '--reverse',
    reviewed49 + '..' + target]).split('\n')[0];
  assert.match(integrated, /^[0-9a-f]{40}$/);
  assert.equal(git(['show', '-s', '--format=%P', integrated]), reviewed49);
  checkPlansInputs(integrated);

  // Reconstruct the intermediate protected trees from #36 and the nine
  // reviewed entries of the integration commit. All are disjoint from the
  // six edition changes. No fetch, checkout, repo writes or permit changes.
  const old = {GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    GIT_OBJECT_DIRECTORY: process.env.GIT_OBJECT_DIRECTORY,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES};
  const objects = resolve(git(['rev-parse', '--git-path', 'objects']));
  const temp = mkdtempSync(join(tmpdir(), 'protected-trees-'));
  try {
    process.env.GIT_INDEX_FILE = join(temp, 'index');
    process.env.GIT_OBJECT_DIRECTORY = temp;
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [objects, old.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(':');
    git(['read-tree', reviewed49]);
    for (const [path] of protectedChanges) {
      const blob = git(['rev-parse', integrated + ':' + path]);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, path]);
    }
    checkStages(git(['write-tree']), target);
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(temp, {recursive:true, force:true});
  }
}

// The original controls and every #36 -> #37 review run on their actual
// integrated tree. Only this additional, closed delta may follow #37.
export const plansHead = 'ea72cd49dad3d2d29ca41896d0140b787bcaa75c';
const maintenanceChanges = [
  ['frontend/vps-install/safe-update/db-backup-verify.sh','8974ada3476fa15a608b713f450aaff9e36ae652','1c2d4f9cbbfd7443e98476ca21c409b14db9e0d4','100755'],
  ['frontend/vps-install/safe-update/worker.sh','16434c3853325158ffa4e9d4fc0d5705ca973473','86b790e1af6dffdbee885dddd79a2d6fbc614d47','100755'],
  ['scripts/dell42-evidence.mjs','63ff06daeac77de6ea6adee2ba6eace2be7859e8','32cbe97b1abbf1f5528f5793c1ea1037f1246b3f','100644'],
  ['scripts/dell42-maintenance-permit.mjs','12d4c7cc1ea6e493b07e8c65df8e16c25263ef60','6020aba268c6c242a3f4e096ee34ae53fde7923f','100644'],
  ['scripts/dell42-worker-guest.sh','94418d27c10fff79dfb59e532345c9d932f148e6','6355a038bedc3b430512926e71946bff0527a412','100644'],
  ['scripts/dell42-worker-lab.sh','cc1bc408283a2f0999730f15dd85e48d0b5f5845','629d0132a2502d5ba458358b9f005d69ca0cd854','100644'],
  ['scripts/fetch-dell42-evidence.mjs','1819aafefc51713b4e81ceedc84618b56cc15181','281965760dfcf84df444d36fdf23b485d9e4e9c5','100644'],
  ['scripts/install-dell42-maintenance.sh','c084adf66ee9975b5ae1f161cef1281507d8c5d7','97f07f70939dfd1803cae7d3dae014603dc6a64f','100644'],
  ['scripts/prepare-dell42-maintenance.mjs','2d2245ba3ea5cd338316f466dc3b26493f3e484a','3ef34cbf88f34dbcd9938f241fa5717a85ec48a5','100644'],
  ['scripts/sign-dell42-maintenance.sh','4ce11f7acceb317eef8c78b0566d4b6cdd9ec218','c22e2e6d9eaad2696a2657482f96155148e17011','100644'],
  ['scripts/verify-dell42-maintenance.mjs','a04fc1a0ec980dd20fe8e08a2a5c4de47610c298','7f34694347fdf1b23902f255b0256717f89e0c5b','100644'],
];

export function checkReviewedInputs(target) {
  assert.match(target, /^[0-9a-f]{40}$/);
  checkPlansInputs(plansHead);
  checkStep(plansHead, target, [...finalRoots], maintenanceChanges,
    [...maintenanceChanges.map(([path]) => path), 'scripts/dell42-supervisor-exchange.py', 'scripts/dell42-radius-site.py']);
}

export function checkIntegrationHistory(target) {
  checkPlansHistory(plansHead);
  // A pull_request checkout is a synthetic merge. Verify the full second
  // parent and require its tree to be byte-identical to the tested merge.
  const parents = git(['show','-s','--format=%P',target]).split(' ');
  if (parents.length === 2) {
    assert.equal(parents[0], plansHead);
    assert.equal(git(['rev-parse',parents[1]+'^{tree}']),git(['rev-parse',target+'^{tree}']));
    target = parents[1];
  }
  const integrated = git(['rev-list', '--first-parent', '--reverse', plansHead + '..' + target]).split('\n')[0];
  assert.match(integrated, /^[0-9a-f]{40}$/);
  assert.equal(git(['show', '-s', '--format=%P', integrated]), plansHead);
  // The development branch's initial, pre-replay fixture is immutable.
  // It cannot qualify as HEAD. A squash must already include the final checks.
  if (integrated === '02e1717d295317612c24428eabf68b158ba9bdeb') {
    assert.equal(git(['rev-parse',integrated+'^{tree}']),'b41bafb4594c9db7b18de8d2a5d1d7f9428e1600');
  } else {
    checkReviewedInputs(integrated);
  }
  checkReviewedInputs(target);
}

function checkStep(base,target,roots,changes,additional=[]) {
  for (const [dir, oid] of roots) assert.equal(git(['rev-parse', target + ':' + dir]), oid, dir);
  const raw = git(['diff', '--raw', '--no-abbrev', '--no-renames', base, target, '--',
    ...roots.map(([path]) => path), ...unchanged, 'deploy', 'backend/src/server/services/network',
    'scripts/publisher-repository.mjs', 'scripts/dell42-worker-guest.sh',
    'scripts/dell42-switch-lab.sh', 'scripts/panel-switch-lab.mjs', ...additional]);
  const expected = changes.map(([path, before, after, mode='100644']) =>
    `:${before ? mode : '000000'} ${mode} ${before ?? '0'.repeat(40)} ${after} ${before ? 'M' : 'A'}\t${path}`);
  assert.deepEqual(raw.split('\n').sort(), expected.sort(), 'Unreviewed protected input or mode');
}

const unchanged = [
  'VERSION', 'backend/freeradius-config', 'backend/src/app/api/network',
  'backend/src/server/services/mikrotik',
  'backend/src/server/managed-links.ts',
  'frontend/vps-install', 'frontend/prisma',
  'scripts/mobile-local-tls.py', 'scripts/install-mobile-local-tls.sh',
  'backend/src/server/server-update-policy.ts', 'backend/src/server/update-readiness.ts',
  'scripts/dell42-maintenance-permit.mjs', 'scripts/verify-dell42-maintenance.mjs',
  'scripts/dell42-permit-state.mjs', 'scripts/install-dell42-maintenance.sh',
];

function checkSchema49(target) {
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
  git(['diff', '--quiet', '--no-renames', control, target, '--', ...unchanged, 'backend/src/app/api/radius']);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkDelegationBoundary(process.argv[2]);
  console.log('Verified schema 49 and 50 lab inputs. Production schema 45 permit refused for this candidate.');
}
