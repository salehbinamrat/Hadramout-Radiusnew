import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {maintenanceMessage,verifyMaintenancePermit,UNIFIED45,DELL42_BASE} from './dell42-maintenance-permit.mjs';
const root=resolve(import.meta.dirname,'..');
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
// Synthetic qualification reports validate the gate, not the release itself.
// Keep the old positive control pinned to the last released tree. Even matching
// synthetic evidence must not authorize migrations beyond either signed interval.
const unified45Tree='c45221113e0d653cb1bd027f7307bec41bd06634';
// PR #38 is the only qualified plans50 application tree. Check both that
// exact positive control and denial of this new, not-yet-authorized tree.
const plans50Tree='7fc99f05ede7aeb2f23cdc305352144afb9ed9a1';
for (const [rev,allowed,presence=false,plans=false] of [['9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7',true],['HEAD',false],[unified45Tree,true,true],['HEAD',false,true],[plans50Tree,true,false,true],['HEAD',false,false,true]])
test('offline package binds exact main and refuses missing or mismatched evidence before writing — '+rev+(plans?' plans50':presence?' presence':''),t=>{
  const folder=mkdtempSync(join(tmpdir(),'dell42-package-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const repo=join(folder,'repo'),evidence=join(folder,'reports');
  git(root,'clone','--shared','--no-checkout',root,repo);
  git(repo,'checkout','-B','main',rev);
  git(repo,'remote','set-url','origin','https://github.com/salehbinamrat/Hadramout-Radiusnew.git');
  const target=git(repo,'rev-parse','HEAD');
  git(repo,'update-ref','refs/remotes/origin/main',target);
  mkdirSync(evidence,{mode:0o700});
  const pair=generateKeyPairSync('ed25519');
  const pem=pair.publicKey.export({type:'spki',format:'pem'});
  const pin=createHash('sha256').update(pem).digest('hex');
  const prepare=name=>spawnSync(process.execPath,[join(repo,'scripts/prepare-dell42-maintenance.mjs'),pin,evidence,join(folder,name),...(plans?['--plans50']:presence?['--unified45']:[])],{cwd:repo,encoding:'utf8'});
  assert.notEqual(prepare('missing').status,0);
  assert.equal(existsSync(join(folder,'missing')),false);
  const base={baseline:DELL42_BASE,target,node:'22.24.0',data:'synthetic',fromMigrations:42,toMigrations:43,releaseApproved:false};
  const checks={runtime:['baseline-build','candidate-build','prisma-migrate-deploy','schema-parity','original-columns-preserved','backup-restored','switch','failed-health','rollback-retains-post-upgrade-writes','reapply','freeradius-pap-available'],
    worker:['signed-maintenance-worker','four-pm2-services','interrupted-switch-recovery','systemd-boot-recovery','wrong-key-denied','expired-permit-denied','accounting-preserved','cloud-configuration-unchanged','central-rest-authentication','backend-outage-rejects','sql-accounting-during-backend-outage','legacy-request-barrier','committed-cleanup-recovery','radius-site-reloaded','sql-failure-no-ack','rest-after-sql-recovery']};
  if(presence||plans) {
    Object.assign(base,{baseline:UNIFIED45.baseline,fromMigrations:43,toMigrations:plans?50:45});
    checks.worker=checks.worker.filter(x=>x!=='radius-site-reloaded');
    checks.worker.push('radius-site-pinned','panel-boot-proof-preserved','unexpected-recovery-dropin-denied');
    for(const list of Object.values(checks))list.push('voucher-owner-preserved','legacy-billing-preserved');
  }
  let jobId=1;
  for(const os of ['bookworm','trixie'])for(const [kind,passed] of Object.entries(checks))writeFileSync(join(evidence,kind+'-'+os+'.json'),JSON.stringify({...base,passed,
    environment:kind==='worker'?'disposable-debian-systemd-container':'disposable-debian-container',
    ...(plans&&kind==='worker'?{candidate:target,candidateChecks:['valid-signature-wrong-migrations-denied','signed-43-to-50','legacy-radius-after-schema50','immutable-trigger-after-recovery','duplicate-stop-preserved','retirement-blocks-rollback']}:{}),
    qualification:{runId:123,jobId:jobId++,os,kind}}),{mode:0o600});
  const bad=join(evidence,'worker-trixie.json'),good=readFileSync(bad);
  writeFileSync(bad,JSON.stringify({...JSON.parse(good),target:'0'.repeat(40)}));
  assert.notEqual(prepare('mismatch').status,0);
  assert.equal(existsSync(join(folder,'mismatch')),false);
  writeFileSync(bad,JSON.stringify({...JSON.parse(good),passed:checks.worker.filter(c=>c!=='sql-accounting-during-backend-outage')}));
  assert.notEqual(prepare('missing-accounting').status,0);
  assert.equal(existsSync(join(folder,'missing-accounting')),false);
  writeFileSync(bad,readFileSync(join(evidence,'worker-bookworm.json')));
  assert.notEqual(prepare('duplicate-os').status,0);
  assert.equal(existsSync(join(folder,'duplicate-os')),false);
  if(plans) {
    writeFileSync(bad,JSON.stringify({...JSON.parse(good),candidateChecks:[]}));
    assert.notEqual(prepare('manual-sql-only').status,0);
    assert.equal(existsSync(join(folder,'manual-sql-only')),false);
  }
  writeFileSync(bad,good);
  const before=git(repo,'status','--porcelain');
  const result=prepare('package');
  if(!allowed){
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/MAINTENANCE_PREPARATION_HOLD/);
    assert.equal(existsSync(join(folder,'package')),false);
    assert.equal(git(repo,'status','--porcelain'),before);
    return;
  }
  assert.equal(result.status,0,result.stderr);
  const out=join(folder,'package'),value=JSON.parse(readFileSync(join(out,'maintenance.json')));
  const archive=readFileSync(join(out,'source.tar'));
  assert.equal(value.archiveSha256,createHash('sha256').update(archive).digest('hex'));
  assert.equal(value.archiveSize,archive.length);
  assert.equal(readFileSync(join(out,'message'),'utf8'),maintenanceMessage(value));
  assert.equal(verifyMaintenancePermit(value,sign(null,readFileSync(join(out,'message')),pair.privateKey),pem,{installedCommit:base.baseline,target,tree:git(repo,'rev-parse','HEAD^{tree}'),archiveSha256:value.archiveSha256,archiveSize:archive.length,publisherSha256:pin}),true);
  assert.equal(git(repo,'status','--porcelain'),before);
  writeFileSync(join(repo,'unexpected-file'),'dirty');
  assert.notEqual(prepare('dirty').status,0);
  assert.equal(existsSync(join(folder,'dirty')),false);
});
