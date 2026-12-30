import {test} from 'node:test';
import assert from 'node:assert/strict';
import {qualificationReports} from './dell42-evidence.mjs';
const target='a'.repeat(40);
function fixture() {
  const run={id:123,head_sha:target,head_branch:'main',event:'workflow_dispatch',path:'.github/workflows/dell42-qualification.yml',repository:{full_name:'salehbinamrat/Hadramout-Radiusnew'},conclusion:'success',status:'completed'};
  const jobs=[],annotations={};
  for(const os of ['bookworm','trixie'])for(const [name,environment] of [['exact-baseline','disposable-debian-container'],['signed-maintenance-worker','disposable-debian-systemd-container']]) {
    const id=jobs.length+1;
    jobs.push({id,name:name+' ('+os+')',conclusion:'success',status:'completed'});
    annotations[id]=[{annotation_level:'notice',message:'DELL42_REPORT='+JSON.stringify({target,baseline:'903835eb662146e8b6b328b6c2bd9bce95645dda',environment,data:'synthetic',node:'22.24.0',fromMigrations:42,toMigrations:43,releaseApproved:false,passed:[],notVerified:[]})}];
  }
  return {run,jobs,annotations};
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
  assert.throws(()=>qualificationReports(run,jobs,{...annotations,1:[]},target));
  assert.throws(()=>qualificationReports(run,jobs,{...annotations,1:[...annotations[1],...annotations[1]]},target));
  const changed=structuredClone(annotations);
  changed[1][0].message=changed[1][0].message.replace(target,'b'.repeat(40));
  assert.throws(()=>qualificationReports(run,jobs,changed,target));
});
