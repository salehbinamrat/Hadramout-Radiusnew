// Validate GitHub's read-only qualification records before exporting evidence.
import {checkPlansWorker,PLANS50,UNIFIED45,DELL42_BASE} from './dell42-maintenance-permit.mjs';
export function qualificationReports(run,jobs,annotations,target,presence=false,plans=false) {
  if(plans&&presence)throw Error('ambiguous route');
  const marker=plans?'PLAN50_LAB_REPORT=':presence?'UNIFIED45_REPORT=':'DELL42_REPORT=';
  const route=plans?PLANS50:presence?UNIFIED45:{baseline:DELL42_BASE,fromMigrations:42,toMigrations:43};
  if(!Number.isSafeInteger(run?.id)||run.id<1||!/^[a-f0-9]{40}$/.test(target)||run?.head_sha!==target||run?.head_branch!=='main'||
     run?.event!=='workflow_dispatch'||run?.path!=='.github/workflows/canonical-main-qualification.yml'||
     run?.repository?.full_name!=='salehbinamrat/Hadramout-Radiusnew'||run?.conclusion!=='success'||
     run?.status!=='completed'||!Array.isArray(jobs)||jobs.length!==7) throw Error('qualification run');
  if(new Set(jobs.map(j=>j.id)).size!==jobs.length||jobs.some(j=>!Number.isSafeInteger(j.id)||j.id<1||
      j.run_id!==run.id||j.head_sha!==target||j.status!=='completed'))throw Error('qualification job identity');
  for(const name of ['radiusplus-main','radiusplus-panel-switch','qualify-canonical-main-qualification']) {
    const matches=jobs.filter(j=>j.name===name);
    // The PR-only aggregate is not a substitute for either main check.
    if(matches.length!==1||matches[0].conclusion!==(name.startsWith('qualify-')?'skipped':'success'))throw Error('canonical main checks');
  }
  const outputs={};
  for(const os of ['bookworm','trixie'])for(const [kind,prefix,environment] of [
    ['runtime','exact-baseline','disposable-debian-container'],
    ['worker','signed-maintenance-worker','disposable-debian-systemd-container'],
  ]) {
    const matches=jobs.filter(j=>j.name===prefix+' ('+os+')');
    if(matches.length!==1||matches[0].conclusion!=='success'||matches[0].status!=='completed')throw Error('qualification job');
    const job=matches[0];
    const notices=annotations[job.id];
    if(!Array.isArray(notices))throw Error('qualification evidence');
    const reports=notices.filter(a=>a.annotation_level==='notice'&&a.message?.startsWith(marker));
    if(reports.length!==1)throw Error('qualification evidence');
    const value=JSON.parse(reports[0].message.slice(marker.length));
    if(value.target!==target||value.baseline!==route.baseline||
       value.environment!==environment||value.data!=='synthetic'||value.node!=='22.24.0'||
       value.fromMigrations!==route.fromMigrations||value.toMigrations!==route.toMigrations||value.releaseApproved!==false||
       !Array.isArray(value.passed)||!Array.isArray(value.notVerified))throw Error('qualification identity');
    if((presence||plans)&&(!value.passed.includes('voucher-owner-preserved')||!value.passed.includes('legacy-billing-preserved')||
      (kind==='worker'&&!value.passed.includes('radius-site-pinned'))))throw Error('presence qualification');
    if(plans&&kind==='worker')checkPlansWorker(value,target);
    outputs[kind+'-'+os+'.json']={...value,qualification:{runId:run.id,jobId:job.id,os,kind}};
  }
  return outputs;
}
