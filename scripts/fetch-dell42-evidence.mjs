// Small, public fixture reports are exported via check annotations as well as
// artifacts. No archive redirect, private key or production data is involved.
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {qualificationReports} from './dell42-evidence.mjs';
const repo='salehbinamrat/Hadramout-Radiusnew';
async function api(path) {
  const response=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',
    headers:{Accept:'application/vnd.github+json','User-Agent':'hadramout-release-qualification','X-GitHub-Api-Version':'2022-11-28'},
    signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('GitHub qualification unavailable');
  const text=await response.text();
  if(text.length>2*1024*1024)throw Error('qualification response too large');
  return JSON.parse(text);
}
try {
  const [runId,out]=process.argv.slice(2);
  const presence=process.argv[4]==='--unified45';
  const plans=process.argv[4]==='--plans50';
  if(process.argv.length!==((presence||plans)?5:4)||!/^\d{1,16}$/.test(runId||'')||!out?.startsWith('/'))throw Error('arguments');
  const root=resolve(import.meta.dirname,'..'),output=resolve(out),parent=realpathSync(dirname(output));
  const st=lstatSync(parent);
  if(st.uid!==process.getuid()||(st.mode&0o022)||parent!==dirname(output)||output===root||output.startsWith(root+'/'))throw Error('output directory');
  const target=execFileSync('git',['--no-replace-objects','rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  if(plans&&(await api('/git/ref/heads/main')).object?.sha!==target)throw Error('stale main');
  const run=await api('/actions/runs/'+runId);
  const listing=await api('/actions/runs/'+runId+'/jobs?filter=latest&per_page=100');
  if(run.id!==Number(runId)||listing.total_count!==7||listing.jobs?.length!==7)throw Error('job count');
  const annotations={};
  for(const job of listing.jobs) {
    if(!Number.isSafeInteger(job.id)||job.id<1||job.check_run_url!==`https://api.github.com/repos/${repo}/check-runs/${job.id}`)throw Error('job identity');
    if(/^(exact-baseline|signed-maintenance-worker) \((bookworm|trixie)\)$/.test(job.name))
      annotations[job.id]=await api('/check-runs/'+job.id+'/annotations?per_page=100');
  }
  const reports=qualificationReports(run,listing.jobs,annotations,target,presence,plans);
  mkdirSync(output,{mode:0o700});
  for(const [file,value] of Object.entries(reports))writeFileSync(join(output,file),JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
  writeFileSync(join(output,'github-source.json'),JSON.stringify({runId,target,url:run.html_url,reportSource:'GitHub check annotations',jobs:listing.jobs.map(j=>({id:j.id,name:j.name,url:j.check_run_url}))},null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log('MAINTENANCE_EVIDENCE_READY='+target);
} catch { console.error('MAINTENANCE_EVIDENCE_HOLD: completed main qualification for this exact SHA is required.');process.exitCode=1; }
