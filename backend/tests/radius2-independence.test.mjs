import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { HADRAMOUT_REPO, isHadramoutOrigin, apkGithubBase, gitUpdateStatus } from '../src/server/update-source.ts';
import { SERVER_REPOSITORY, parseServerApproval } from '../src/server/server-update-policy.ts';
const old = 'salehbinamrat/Hadramout-RADUIS';
const current = 'salehbinamrat/Hadramout-Radiusnew';
const plus = 'salehbinamrat/Hadramout-RadiusPlus';
test('new repo is exclusively trusted; old repo cannot offer server or APK updates', () => {
  assert.equal(HADRAMOUT_REPO, current); assert.equal(SERVER_REPOSITORY, current);
  for (const prefix of ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/']) {
    for (const suffix of ['', '.git']) {
      assert.equal(isHadramoutOrigin(prefix + current + suffix), true);
      assert.equal(isHadramoutOrigin(prefix + old + suffix), false);
      assert.equal(isHadramoutOrigin(prefix + plus + suffix), false);
    }
  }
  assert.equal(apkGithubBase(old), null);
  assert.equal(apkGithubBase(plus), null);
  assert.equal(apkGithubBase(undefined), 'https://github.com/' + current + '/releases/download/apk-latest');
  const manifest = {repository: current, branch:'main', commit:'a'.repeat(40), tree:'b'.repeat(40), archiveSha256:'c'.repeat(64), schemaPolicy:'unchanged', labAccepted:true};
  assert.deepEqual(parseServerApproval(manifest),manifest);
  assert.equal(parseServerApproval({...manifest, repository:old}),null);
  assert.equal(parseServerApproval({...manifest, repository:plus}),null);
  const previous = 'salehbinamrat/Hadramout-Radius2';
  assert.equal(isHadramoutOrigin('https://github.com/' + previous + '.git'), false);
  assert.equal(apkGithubBase(previous), null);
  assert.equal(parseServerApproval({...manifest, repository:previous}), null);
  const calls=[];
  assert.equal(gitUpdateStatus(args=>{calls.push(args);return 'https://github.com/'+old+'.git';},'a'.repeat(40)).hasUpdate,false);
  assert.equal(calls.length,1);
});
test('real Git origin guard rejects original and multiple fetch origins', () => {
  const dir=mkdtempSync(join(tmpdir(),'radius2-origin-'));
  const script=new URL('../../frontend/vps-install/safe-update/check-origin.sh',import.meta.url).pathname;
  try {
    execFileSync('git',['init','-q',dir]);
    execFileSync('git',['-C',dir,'remote','add','origin','https://github.com/'+old+'.git']);
    assert.equal(spawnSync('bash',[script,dir]).status,1);
    execFileSync('git',['-C',dir,'remote','set-url','origin','https://github.com/'+plus+'.git']);
    assert.equal(spawnSync('bash',[script,dir]).status,1);
    execFileSync('git',['-C',dir,'remote','set-url','origin','https://github.com/'+current+'.git']);
    assert.equal(spawnSync('bash',[script,dir]).status,0);
    execFileSync('git',['-C',dir,'remote','set-url','--add','origin','https://github.com/'+old+'.git']);
    assert.equal(spawnSync('bash',[script,dir]).status,1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('operator installation and update instructions point to the source accepted by the installer', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const origin = 'https://github.com/' + current;
  assert.ok(read('frontend/vps-install/install-radiusplus-debian.sh').includes('RADIUSPLUS_ORIGIN=' + origin + '.git'));
  for (const path of ['README.md', 'INSTALLATION_GUIDE.md', 'UPGRADE_GUIDE.md',
    'docs/RADIUSPLUS-FIRST-INSTALL-AR.md', 'docs/RADIUSPLUS-MINI-PC-AR.md',
    'docs/RADIUSPLUS-APPROVAL-AR.md', 'docs/FIRST-PANEL-UPDATE-AR.md', 'docs/SAFE-SERVER-UPDATE.md', 'docs/SAFE-UPDATE-HOST-READINESS.md']) {
    const live = read(path).split('<!-- AUTO-CHANGELOG:START -->')[0].split('> وثيقة تاريخية')[0];
    assert.ok(live.includes(origin),path);
    for (const line of live.split('\n').filter(line => /(?:git .*clone |git clone |ls-remote ).*github\.com/.test(line))) {
      assert.ok(line.includes(origin + '.git'), path);
    }
    assert.doesNotMatch(live,/Hadramout-RadiusPlus(?:\.git|\/tree\/main|\/blob\/main|\/releases|\x60|$)/m, path);
  }
});

test('dashboard, setup instructions and worker point to the signed server repository', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  for (const path of ['frontend/src/app/admin/system/page.tsx',
    ...['Panel','Setup','Tools'].map(name => 'frontend/src/components/admin/ServerUpdate'+name+'.tsx'),
    'frontend/vps-install/safe-update/worker.sh', 'docs/SAFE-SERVER-UPDATE.md',
    'docs/SAFE-UPDATE-HOST-READINESS.md','docs/RADIUSPLUS-APPROVAL-AR.md']) {
    const active = read(path).split('> وثيقة تاريخية')[0];
    assert.ok(active.includes('https://github.com/' + SERVER_REPOSITORY), path);
    assert.doesNotMatch(active, /Hadramout-RadiusPlus|راديوس بلس|على RadiusPlus|قناة RadiusPlus/i, path);
  }
});
