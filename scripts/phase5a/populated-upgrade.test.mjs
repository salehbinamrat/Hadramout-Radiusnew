import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = 'scripts/phase5a/populated-upgrade.py';

function refuse(args, reason) {
  // An ordinary checkout is not a GitHub-hosted disposable runtime. Never
  // inherit a database URL, a runner identity or an operator credential.
  const result = spawnSync('python3', ['-I', '-B', script, ...args], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, DATABASE_URL: 'invalid://DO_NOT_USE' },
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, reason);
  assert.doesNotMatch(result.stderr + result.stdout, /DO_NOT_USE|CREATE DATABASE/);
  assert.equal(result.stdout, '');
}

test('populated upgrade never accepts an operator endpoint or arbitrary database', () => {
  refuse(['--hosted', 'customer_db'], /Use --hosted or --local-sql/);
  refuse(['--url', 'mysql://localhost'], /Use --hosted or --local-sql/);
});

test('populated upgrade requires a private socket or the exact Debian runtime', () => {
  refuse(['--hosted'], /hosted Debian runtime required/);
  refuse(['--local-sql', 'VERSION'], /private local lab required/);
});

test('populated upgrade rehearses the full reviewed chain including the last pre-plan schema', () => {
  const probe = spawnSync('python3', ['-I', '-B', '-c', [
    'import runpy, json',
    'lab = runpy.run_path("scripts/phase5a/populated-upgrade.py")',
    'print(json.dumps([lab["PENDING"],lab["HISTORY"][49],lab["PRE_PLANS"]]))',
  ].join('\n')], {cwd:root,encoding:'utf8',env:{PATH:process.env.PATH}});
  assert.equal(probe.status, 0, probe.stderr);
  const [pending,mode,prior] = JSON.parse(probe.stdout);
  const manifest = JSON.parse(readFileSync(new URL('../../deploy/migrations-v24.json', import.meta.url), 'utf8'));
  assert.deepEqual(pending, Object.keys(manifest).slice(36));
  assert.equal(mode, 'beforePlans');
  assert.equal(prior, '013925a9af84ba382a09c82d35008035d280a904');
});
