import {test} from 'node:test';
import assert from 'node:assert/strict';
import {qualificationReports} from './dell42-evidence.mjs';
import {UNIFIED45} from './dell42-maintenance-permit.mjs';
const target='a'.repeat(40);
function fixture() {
  const run={id:123,head_sha:target,head_branch:'main',event:'workflow_dispatch',path:'.github/workflows/canonical-main-qualification.yml',repository:{full_name:'salehbinamrat/Hadramout-Radiusnew'},conclusion:'success',status:'completed'};
  const jobs=[],annotations={};
  for(const os of ['bookworm','trixie'])for(const [name,environment] of [['exact-baseline','disposable-debian-container'],['signed-maintenance-worker','disposable-debian-systemd-container']]) {
    const id=jobs.length+1;
    jobs.push({id,name:name+' ('+os+')',conclusion:'success',status:'completed'});
    annotations[id]=[{annotation_level:'notice',message:'DELL42_REPORT='+JSON.stringify({target,baseline:'903835eb662146e8b6b328b6c2bd9bce95645dda',environment,data:'synthetic',node:'22.24.0',fromMigrations:42,toMigrations:43,releaseApproved:false,passed:[],notVerified:[]})}];
  }
  for(const name of ['radiusplus-main','radiusplus-panel-switch','qualify-canonical-main-qualification'])
    jobs.push({id:jobs.length+1,name,status:'completed',conclusion:name.startsWith('qualify-')?'skipped':'success'});
  return {run,jobs:jobs.map(j=>({...j,run_id:run.id,head_sha:target})),annotations};
}
test('exports all four matching reports only from a completed exact main run',()=>{
  const {run,jobs,annotations}=fixture();
  const reports=qualificationReports(run,jobs,annotations,target);
  assert.equal(Object.keys(reports).length,4);
  assert.deepEqual(reports['worker-trixie.json'].qualification,{runId:123,jobId:4,os:'trixie',kind:'worker'});
  for(const patch of [{head_sha:'b'.repeat(40)},{head_branch:'feature'},{event:'pull_request'},{conclusion:'failure'},{status:'in_progress'},{repository:{full_name:'foreign/repo'}},{path:'other.yml'}])assert.throws(()=>qualificationReports({...run,...patch},jobs,annotations,target));
});
test('failed, missing, duplicate and mismatched job evidence cannot become a signing receipt',()=>{
  const {run,jobs,annotations}=fixture();
  assert.throws(()=>qualificationReports(run,jobs.slice(1),annotations,target));
  assert.throws(()=>qualificationReports(run,[{...jobs[0],conclusion:'skipped'},...jobs.slice(1)],annotations,target));
  for(const patch of [{run_id:42},{head_sha:'f'.repeat(40)},{id:2}])
    assert.throws(()=>qualificationReports(run,[{...jobs[0],...patch},...jobs.slice(1)],annotations,target));
  for(const name of ['radiusplus-main','radiusplus-panel-switch'])
    assert.throws(()=>qualificationReports(run,jobs.map(j=>j.name===name?{...j,conclusion:'skipped'}:j),annotations,target));
  assert.throws(()=>qualificationReports(run,jobs,{...annotations,1:[]},target));
  assert.throws(()=>qualificationReports(run,jobs,{...annotations,1:[...annotations[1],...annotations[1]]},target));
  const changed=structuredClone(annotations);
  changed[1][0].message=changed[1][0].message.replace(target,'b'.repeat(40));
  assert.throws(()=>qualificationReports(run,jobs,changed,target));
});

test('presence receipts cannot be substituted by a legacy or PR report',()=>{
  const {run,jobs,annotations}=fixture();
  assert.throws(()=>qualificationReports(run,jobs,annotations,target,true));
  for(const [notice] of Object.values(annotations)){
    const report=JSON.parse(notice.message.slice('DELL42_REPORT='.length));
    notice.message='UNIFIED45_REPORT='+JSON.stringify({...report,baseline:UNIFIED45.baseline,
      fromMigrations:43,toMigrations:45,passed:['voucher-owner-preserved','legacy-billing-preserved','radius-site-pinned']});
  }
  assert.equal(Object.keys(qualificationReports(run,jobs,annotations,target,true)).length,4);
  assert.throws(()=>qualificationReports(run,jobs,annotations,target));
  assert.throws(()=>qualificationReports({...run,event:'pull_request'},jobs,annotations,target,true));
  annotations[2][0].message=annotations[2][0].message.replace('radius-site-pinned','radius-site-reloaded');
  assert.throws(()=>qualificationReports(run,jobs,annotations,target,true));
});

test('plans50 requires signed recovery on the candidate on both Debian releases',()=>{
  const {run,jobs,annotations}=fixture();
  const reports=()=>qualificationReports(run,jobs,annotations,target,false,true);
  assert.throws(reports);
  for(const [notice] of Object.values(annotations)){
    const report=JSON.parse(notice.message.slice('DELL42_REPORT='.length));
    notice.message='PLAN50_LAB_REPORT='+JSON.stringify({...report,baseline:UNIFIED45.baseline,
      fromMigrations:43,toMigrations:50,candidate:target,passed:['voucher-owner-preserved','legacy-billing-preserved','radius-site-pinned'],
      candidateChecks:['valid-signature-wrong-migrations-denied','signed-43-to-50','legacy-radius-after-schema50','immutable-trigger-after-recovery','duplicate-stop-preserved','retirement-blocks-rollback']});
  }
  assert.equal(Object.keys(reports()).length,4);
  assert.throws(()=>qualificationReports(run,jobs,annotations,target,true));
  for(const index of [2,4]){
    const notice=annotations[index][0],good=notice.message;
    for(const patch of [{candidate:'f'.repeat(40)},{toMigrations:45},{candidateChecks:[]},{releaseApproved:true}]){
      notice.message='PLAN50_LAB_REPORT='+JSON.stringify({...JSON.parse(good.slice('PLAN50_LAB_REPORT='.length)),...patch});
      assert.throws(reports);
    }
    notice.message=good.replace('PLAN50_LAB_REPORT=','HISTORICAL_PLAN50_CONTROL=');
    assert.throws(reports,'A historical signed control cannot qualify a new application tree');
    notice.message=good;
  }
});

test('two signed guests reserve GitHub step notices for their final reports', async()=>{
  const {readFileSync}=await import('node:fs');
  const scripts=['dell42-worker-lab.sh','dell42-worker-guest.sh'].map(name=>readFileSync(new URL(name,import.meta.url),'utf8'));
  const commands=scripts.join('\n').match(/::notice::[A-Za-z0-9_]+/g);
  assert.deepEqual(commands?.sort(),['::notice::DELEGATION46_WORKER_LAB','::notice::HISTORICAL_PLAN50_CONTROL']);
});

test('isolated negative worker fixtures sign distinct canonical 45 and 50 messages before transition denial', async () => {
  const {readFileSync} = await import('node:fs');
  const {runInNewContext} = await import('node:vm');
  const {createHash,generateKeyPairSync,sign,verify} = await import('node:crypto');
  const {PLANS50,maintenanceMessage} = await import('./dell42-maintenance-permit.mjs');
  const source = readFileSync(new URL('./dell42-worker-guest.sh',import.meta.url),'utf8');
  const begin=source.indexOf('const wrongChain=');
  const end=source.indexOf("put('/root/dell42-bundle/maintenance.json'",begin);
  assert.ok(begin>0 && end>begin);
  const pair=generateKeyPairSync('ed25519');
  const value={repository:'salehbinamrat/Hadramout-Radiusnew',publisherSha256:'c'.repeat(64),expiresAt:Date.now()+60000};
  const writes=new Map();
  runInNewContext(source.slice(begin,end),{
    UNIFIED45,PLANS50,value,plans:true,pair,sign,createHash,maintenanceMessage,Buffer,
    candidate:target,trial:Buffer.from('fixture'),git:()=>'b'.repeat(40),put:(path,data)=>writes.set(path,data),
  });
  for (const [folder,format] of [['delegation-negative',UNIFIED45],['plan-tree-negative',PLANS50]]) {
    const prefix='/root/'+folder+'/maintenance.';
    const permit=JSON.parse(writes.get(prefix+'json'));
    assert.equal(permit.format,format.format);
    assert.equal(permit.target,target);
    assert.ok(verify(null,Buffer.from(maintenanceMessage(permit)),pair.publicKey,writes.get(prefix+'sig')));
    assert.throws(()=>maintenanceMessage({...permit,unrecognized:true}));
  }
});
