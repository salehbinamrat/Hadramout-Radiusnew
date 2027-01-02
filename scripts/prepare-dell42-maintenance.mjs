// Offline preparation only. The private key is read exclusively by OpenSSL in
// sign-dell42-maintenance.sh after this exact-source qualification gate succeeds.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkPlansWorker,PLANS50,maintenanceMessage,UNIFIED45,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const git=args=>execFileSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null',...args],{cwd:root,encoding:'utf8',maxBuffer:256*1024*1024,stdio:['ignore','pipe','pipe']}).trimEnd();
try {
  const [pin,evidenceDir,out]=process.argv.slice(2);
  const presence=process.argv[5]==='--unified45';
  const plans=process.argv[5]==='--plans50';
  const route=plans?PLANS50:presence?UNIFIED45:{format:'hadramout-dell42-maintenance/v1',baseline:DELL42_BASE,
    fromMigrations:42,toMigrations:43,migrationSha256:DELL42_MIGRATION};
  if(process.argv.length!==((presence||plans)?6:5)||!/^[a-f0-9]{64}$/.test(pin||'')||!out?.startsWith('/'))throw Error();
  const output=resolve(out),parent=realpathSync(dirname(output));
  const parentStat=lstatSync(parent);
  if(parentStat.uid!==process.getuid()||(parentStat.mode&0o022))throw Error();
  if(output.startsWith(root+'/')||output===root||output.startsWith('/var/www/')||parent!==dirname(output))throw Error();
  if(git(['remote','get-url','--all','origin'])!=='https://github.com/salehbinamrat/Hadramout-Radiusnew.git'||
     git(['symbolic-ref','--short','HEAD'])!=='main'||git(['rev-parse','--is-shallow-repository'])!=='false'||
     git(['status','--porcelain','--untracked-files=all','--ignored=matching']))throw Error();
  const target=git(['rev-parse','HEAD']);
  if(target!==git(['rev-parse','refs/remotes/origin/main']))throw Error();
  execFileSync(process.execPath,[join(root,'scripts/verify-dell42-maintenance.mjs'),plans?'transition50':'transition',route.baseline,target],{cwd:root,stdio:'pipe'});
  const required={
    runtime:['baseline-build','candidate-build','prisma-migrate-deploy','schema-parity','original-columns-preserved',
      'backup-restored','switch','failed-health','rollback-retains-post-upgrade-writes','reapply','freeradius-pap-available'],
    worker:['signed-maintenance-worker','four-pm2-services','interrupted-switch-recovery','systemd-boot-recovery',
      'wrong-key-denied','expired-permit-denied','accounting-preserved','cloud-configuration-unchanged','central-rest-authentication','backend-outage-rejects','sql-accounting-during-backend-outage','legacy-request-barrier','committed-cleanup-recovery',...((presence||plans)?['radius-site-pinned','panel-boot-proof-preserved','unexpected-recovery-dropin-denied']:['radius-site-reloaded']),'sql-failure-no-ack','rest-after-sql-recovery'],
  };
  if(presence||plans)for(const checks of Object.values(required))checks.push('voucher-owner-preserved','legacy-billing-preserved');
  const evidence=[],jobIds=new Set();
  let qualificationRun;
  for(const os of ['bookworm','trixie'])for(const [kind,checks] of Object.entries(required)) {
    const path=join(evidenceDir,kind+'-'+os+'.json');
    const st=lstatSync(path);
    if(!st.isFile()||st.size>65536)throw Error();
    const bytes=readFileSync(path),v=JSON.parse(bytes);
    if(v.baseline!==route.baseline||v.target!==target||v.node!=='22.24.0'||v.data!=='synthetic'||
       v.fromMigrations!==route.fromMigrations||v.toMigrations!==route.toMigrations||v.releaseApproved!==false||
       !Array.isArray(v.passed)||!checks.every(x=>v.passed.includes(x)))throw Error();
    if(plans) {
      if(v.environment!==(kind==='worker'?'disposable-debian-systemd-container':'disposable-debian-container'))throw Error();
      if(kind==='worker')checkPlansWorker(v,target);
    }
    const q=v.qualification;
    if(!q||q.os!==os||q.kind!==kind||!Number.isSafeInteger(q.runId)||q.runId<1||
       !Number.isSafeInteger(q.jobId)||q.jobId<1||jobIds.has(q.jobId)||
       (qualificationRun!==undefined&&qualificationRun!==q.runId))throw Error();
    qualificationRun=q.runId;jobIds.add(q.jobId);
    evidence.push({qualification:q,file:kind+'-'+os+'.json',sha256:createHash('sha256').update(bytes).digest('hex')});
  }
  const archive=execFileSync('git',['--no-replace-objects','archive','--format=tar',target],{cwd:root,maxBuffer:256*1024*1024});
  const value={...route,repository:'salehbinamrat/Hadramout-Radiusnew',
    target,tree:git(['rev-parse','HEAD^{tree}']),archiveSha256:createHash('sha256').update(archive).digest('hex'),archiveSize:archive.length,
    fromVersion:git(['show',route.baseline+':VERSION']),version:git(['show','HEAD:VERSION']),
    publisherSha256:pin,expiresAt:Date.now()+7*86400000};
  const message=maintenanceMessage(value);
  mkdirSync(output,{mode:0o700});
  const options={mode:0o600,flag:'wx'};
  writeFileSync(join(output,'maintenance.json'),JSON.stringify(value)+'\n',options);
  writeFileSync(join(output,'message'),message,options);
  writeFileSync(join(output,'source.tar'),archive,options);
  writeFileSync(join(output,'evidence.json'),JSON.stringify(evidence,null,2)+'\n',options);
  console.log('MAINTENANCE_UNSIGNED='+target);
} catch {
  console.error('MAINTENANCE_PREPARATION_HOLD: exact main source and all four matching qualification reports are required.');
  process.exitCode=1;
}
