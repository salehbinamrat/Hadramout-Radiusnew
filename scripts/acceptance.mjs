// Only the CI runner creates the evidence for the checkout. No editable pass flag.
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,statSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=path=>readFileSync(join(root,path),'utf8');
const hash=text=>createHash('sha256').update(text).digest('hex');
export const manifest=JSON.parse(read('docs/qualification/acceptance.json'));
const sources=new Set([...read('docs/qualification/combined-references.csv').matchAll(/^([SGRC]\d+),/gm)].map(m=>m[1]));
const phases=Array.from({length:8},(_,i)=>53+i);
const states=['MISSING','PARTIAL','DEFECTIVE','DUPLICATE','UNVERIFIED','BLOCKED','VERIFIED'];
function checkFile(path) {
  assert.match(path,/^(backend|frontend|scripts)\/[\w./-]+$/);
  assert(!path.includes('..') && statSync(join(root,path)).isFile());
}
export function validateManifest(rows) {
  assert.deepEqual(rows.map(r=>r.phase),phases,'missing or reordered phase');
  const ids=new Set();
  for(const r of rows) {
    assert(!ids.has(r.id),'duplicate id');ids.add(r.id);
    assert.equal(r.id,'QA-'+r.phase);
    for (const k of ['title','priority','version','owner','acceptance','decision','risk','branch']) {
      assert(typeof r[k]==='string' && r[k].trim(),k);
    }
    assert.equal(r.version,read('VERSION').trim());
    assert(r.branch.startsWith('feat/phase-'+r.phase+'-'));
    assert(states.includes(r.state) && r.mandatory===true && r.sha==='HEAD');
    assert(r.field.state==='BLOCKED' && r.field.reason && r.field.dependency);
    assert(Array.isArray(r.paths) && r.paths.length);r.paths.forEach(checkFile);
    assert(r.references.length && r.references.every(id=>sources.has(id)),'unmapped source');
    assert.equal(r.evidence,r.id+'.tap');
    checkFile(r.test);
    assert.match(r.test,/\.test\.mjs$/);
    assert.match(read(r.test),/\btest\s*\(/);
  }
}
export function parseTap(body) {
  const count=key=>{
    const matches=[...body.matchAll(new RegExp('^# '+key+' (\\d+)$','gm'))];
    assert.equal(matches.length,1,'missing or duplicate '+key);
    return Number(matches[0][1]);
  };
  const tests=count('tests');
  assert(tests>0 && count('pass')===tests,'empty or incomplete suite');
  for(const key of ['fail','cancelled','skipped','todo']) assert.equal(count(key),0,key);
  assert(!/^\s*(not ok|Bail out!)|^\s*ok .*#\s*(SKIP|TODO)/im.test(body),'skipped or failed case');
  assert((body.match(/^\s*ok \d+ - /gm)||[]).length>=tests,'missing test records');
  return tests;
}
export function verify(rows,report,sha,artifact) {
  validateManifest(rows);
  assert.match(sha,/^[0-9a-f]{40}$/);
  assert.equal(report.sha,sha,'wrong SHA');
  assert.equal(report.manifest,hash(JSON.stringify(rows)));
  assert.equal(report.results.length,rows.length);
  return rows.reduce((sum,row,i)=>{
    const result=report.results[i];
    assert.equal(result.id,row.id);assert.equal(result.sha,sha);
    assert.equal(result.testHash,hash(read(row.test)));
    const body=artifact(row.evidence);
    assert.equal(hash(body),result.digest,'artifact mismatch');
    const tests=parseTap(body);
    assert.equal(result.tests,tests);
    return sum+tests;
  },0);
}
export function record(row,sha,body) {
  return {id:row.id,sha,testHash:hash(read(row.test)),digest:hash(body),tests:parseTap(body)};
}
export function summary(rows,sha,results) {
  return {sha,manifest:hash(JSON.stringify(rows)),results};
}
function checkout() {
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const sha=git('rev-parse','HEAD');
  assert.equal(git('status','--porcelain','--untracked-files=normal'),'','dirty checkout');
  if(process.env.GITHUB_ACTIONS==='true') {
    assert.equal(process.env.GITHUB_REPOSITORY,'salehbinamrat/Hadramout-Radiusnew');
    assert.equal(sha,process.env.GITHUB_SHA);
  }
  return sha;
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const dir=resolve(process.argv[2]);
  const sha=checkout();
  validateManifest(manifest);
  mkdirSync(dir,{recursive:true});
  const results=manifest.map(row=>{
    const child=spawnSync(process.execPath,['--import','./scripts/test-paths.mjs','--test','--test-reporter=tap',row.test],
      {cwd:root,encoding:'utf8',timeout:120000,env:{...process.env,TZ:'Asia/Aden',DATABASE_URL:'',TEST_DATABASE_URL:''}});
    if(child.status!==0) throw Error('failed: '+row.id+' '+child.stdout.slice(-900));
    writeFileSync(join(dir,row.evidence),child.stdout,{flag:'wx'});
    return record(row,sha,child.stdout);
  });
  const report=summary(manifest,sha,results);
  const path=join(dir,'candidate.json');
  writeFileSync(path,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  const count=verify(manifest,JSON.parse(readFileSync(path,'utf8')),checkout(),p=>readFileSync(join(dir,p),'utf8'));
  console.log(sha,count,'tests, 8 required PR suites. Release HOLD. No verified field evidence.');
  if(process.argv.includes('--release')) process.exitCode=1;
}
