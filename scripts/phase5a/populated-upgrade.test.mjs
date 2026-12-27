import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
