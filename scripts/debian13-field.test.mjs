import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = 'scripts/field-verification/00-debian13.py';

function run(...args) {
  const result = spawnSync('python3', ['-I', '-B', ...args], {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, DATABASE_URL: 'private-test.invalid', DBUS_SYSTEM_BUS_ADDRESS: 'private-bus' },
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /private-test|private-bus|192\.0\.2\.12/);
  return result;
}

function fixture(code) {
  const result = run('-c', `
import runpy
from pathlib import Path
from tempfile import TemporaryDirectory
from subprocess import TimeoutExpired
from unittest.mock import patch
lab = runpy.run_path('${script}')
debian = dict(ID='debian',VERSION_ID='13',PRETTY_NAME='private-test.invalid')
${code}`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
}

test('Debian 13 inventory refuses network or alternate filesystem arguments', () => {
  for (const args of [['192.0.2.12'], ['--root', '/tmp'], ['--install']]) {
    const result = run(script, ...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^Usage:/);
    assert.equal(result.stdout, '');
  }
});

test('Debian 13 inventory separates lab diagnostics from release and installation approval', () => {
  fixture(`
check = lab['inventory']
ok = check(debian, True, 'synced', 'no-known-markers', [], 'x86_64', 1000)
assert ok['debian13'] and not ok['issues'] and ok['status']=='INVENTORY_ONLY'
assert ok['release']=='HOLD' and 'private-test' not in str(ok)
for os_info in [dict(ID='debian', VERSION_ID='12'), dict(ID='other', VERSION_ID='13'), {}]:
    bad = check(os_info, False, 'unknown', 'unknown', ['ufw'], 'private-test.invalid', None)
    assert not bad['debian13'] and bad['status']=='REVIEW' and bad['release']=='HOLD'
    assert bad['architecture']=='other'
    assert set(bad['issues']) == {'check-tools','check-debian13','check-clock','check-systemd','check-space','review-existing-host'}
assert check(debian, True, 'synced', 'existing-or-partial', [], 'aarch64', 8000)['issues']==['review-existing-host']
`);
});

test('Debian 13 inventory treats partial, inaccessible or linked installations conservatively', () => {
  fixture(`
detect = lab['installation_state']
with TemporaryDirectory() as temp:
    path = Path(temp)/'app'
    assert detect([path])=='no-known-markers'
    path.symlink_to('missing')
    assert detect([path])=='existing-or-partial'
    assert detect([temp])=='existing-or-partial'
    with patch.object(Path, 'lstat', side_effect=PermissionError()):
        assert detect([path])=='unknown'
`);
});

test('Debian 13 inventory handles unavailable time synchronization without echoing local output', () => {
  fixture(`
clock = lab['clock_state']
with patch('subprocess.run') as call:
    for stdout, expected in [(b'yes\\n','synced'), (b'no','unsynced'), (b'private-test.invalid','unknown')]:
        call.return_value.stdout = stdout
        assert clock()==expected
        assert call.call_args.args[0]==['/usr/bin/timedatectl','show','--property=NTPSynchronized','--value']
        assert 'DBUS_SYSTEM_BUS_ADDRESS' not in call.call_args.kwargs['env']
    call.side_effect = TimeoutExpired('timedatectl',5)
    assert clock()=='unknown'
`);
});

test('Debian 13 standalone inventory exposes only a closed set of diagnostic fields', () => {
  const result = run(script);
  const data = JSON.parse(result.stdout);
  assert.equal(result.status, data.issues.length ? 1 : 0);
  assert.deepEqual(Object.keys(data).sort(), [
    'architecture','clock','debian13','issues','layout','missingTools','release','schema','status','systemd','varFreeMiB',
  ]);
  assert.equal(data.release, 'HOLD');
  assert.equal(result.stderr, '');
});
