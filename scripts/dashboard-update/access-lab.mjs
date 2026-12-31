// Run as a regular user on a Debian/Ubuntu filesystem with POSIX ACL support.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panelStage, prepareStatic } from '../../frontend/scripts/panel-static-access.mjs';

const commit = 'a'.repeat(40);
const root = '/var/www/.hadramout-stage-' + commit + '-12345';
assert.equal(panelStage(root + '/frontend', commit), root);
assert.throws(() => panelStage(root + '/frontend', 'b'.repeat(40)));
for (const path of ['/var/www/salfanet-radius', '/tmp', root + '/backend', root + '-other']) {
  assert.equal(panelStage(path + '/frontend', commit), undefined);
}
const stage = mkdtempSync(join(tmpdir(), 'panel-static-'));
const acl = path => execFileSync('/usr/bin/getfacl', ['-cp', path], { encoding: 'utf8' });
try {
  const chunks = join(stage, 'frontend/.next/static/chunks');
  mkdirSync(chunks, { recursive: true, mode: 0o700 });
  const secret = join(stage, 'frontend/.env');
  const js = join(chunks, 'app.js'), css = join(chunks, 'app.css');
  for (const path of [secret, js]) writeFileSync(path, 'fixture', { mode: 0o600 });
  assert.throws(() => prepareStatic(stage), /Missing panel/);
  writeFileSync(css, 'fixture', { mode: 0o600 });
  const invalid = join(chunks, 'invalid');
  for (const create of [symlinkSync, linkSync]) {
    create(secret, invalid);
    assert.throws(() => prepareStatic(stage), /link/);
    unlinkSync(invalid);
    assert.doesNotMatch(acl(stage), /www-data/);
  }
  prepareStatic(stage);
  prepareStatic(stage);
  for (const path of [stage, join(stage, 'frontend'), join(stage, 'frontend/.next'), join(chunks, '..'), chunks]) {
    assert.match(acl(path), /^user:www-data:--x$/m);
    assert.match(acl(path), /^other::---$/m);
    assert.doesNotMatch(acl(path), /default:/);
  }
  for (const path of [js, css]) assert.match(acl(path), /^user:www-data:r--$/m);
  assert.doesNotMatch(acl(secret), /www-data/);
  console.log('PASS isolated Nginx traversal and read ACL, repeat build, private files and link rejection');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
