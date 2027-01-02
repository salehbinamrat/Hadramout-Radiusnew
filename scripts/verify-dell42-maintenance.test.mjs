import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,copyFileSync,readFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {DELL42_BASE} from './dell42-maintenance-permit.mjs';
const root=resolve(import.meta.dirname,'..');
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
// Exercise the installed 43-migration verifier with its immutable published inputs.
const published='9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7';
const manifest=JSON.parse(readFileSync(join(root,'deploy/migrations-v24.json')));
const rows=Object.entries(manifest).map(([name,hash])=>[name,hash,'1','20260101000000.000000'].join('\t'));
function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'dell42-verifier-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const repo=join(folder,'repo'),lib=join(folder,'lib');
  git(root,'clone','--shared','--no-checkout',root,repo);
  git(repo,'sparse-checkout','set','backend/prisma/migrations');
  git(repo,'checkout','--detach',DELL42_BASE);
  mkdirSync(lib);
  for(const name of ['verify-dell42-maintenance.mjs','dell42-maintenance-permit.mjs','dell42-permit-state.mjs']) copyFileSync(join(root,'scripts',name),join(lib,name));
  for(const name of ['check-migration-history.mjs','migrations-v24.json']) writeFileSync(join(lib,name),git(root,'show',published+':deploy/'+name)+'\n');
  const invoke=(args,input='')=>spawnSync(process.execPath,[join(lib,'verify-dell42-maintenance.mjs'),...args],{cwd:repo,input,encoding:'utf8'});
  return {repo,invoke,lib};
}
test('installed verifier accepts only the exact completed 42 or expanded 43 history',t=>{
  const {repo,invoke}=fixture(t);
  for(const count of [42,43]) assert.equal(invoke(['history',repo,String(count)],rows.slice(0,count).join('\n')+'\n').status,0);
  const old=rows.slice(0,43);
  assert.notEqual(invoke(['history',repo,'44'],rows.join('\n')).status,0);
  for(const input of [rows.join('\n'),old.slice(0,41).join('\n'),[...old,old[0]].join('\n'),old.join('\n').replace('\t1\t','\t0\t'),old.join('\n').replace(Object.values(manifest)[0],'0'.repeat(64))]) {
    const result=invoke(['history',repo,'43'],input);
    assert.notEqual(result.status,0);
    assert.equal(result.stderr.trim(),'DELL42_MAINTENANCE_HOLD');
  }
  appendFileSync(join(repo,'backend/prisma/migrations',Object.keys(manifest)[0],'migration.sql'),'\n-- unexpected mutation\n');
  assert.notEqual(invoke(['history',repo,'42'],rows.slice(0,42).join('\n')).status,0);
});
test('transition rejects another baseline and an unqualified protected change',t=>{
  const {repo,invoke}=fixture(t);
  const candidate=published;
  assert.equal(invoke(['transition',DELL42_BASE,candidate]).status,0);
  const head=git(root,'rev-parse','HEAD');
  if(git(root,'ls-tree',head,'backend/prisma/migrations/20270101000100_central_presence'))
    assert.notEqual(invoke(['transition',DELL42_BASE,head]).status,0);
  assert.notEqual(invoke(['transition','a'.repeat(40),candidate]).status,0);
  git(repo,'checkout','--detach',candidate);
  appendFileSync(join(repo,'backend/prisma/migrations',Object.keys(manifest)[0],'migration.sql'),'\n-- unqualified schema change\n');
  git(repo,'add','backend/prisma/migrations');
  git(repo,'-c','user.name=Dell42 fixture','-c','user.email=dell42@example.invalid','commit','-m','fixture only; never publish');
  assert.notEqual(invoke(['transition',DELL42_BASE,git(repo,'rev-parse','HEAD')]).status,0);
});
test('even a one-byte change outside the approved RADIUS receipt is rejected',t=>{
  const {repo,invoke}=fixture(t);
  const candidate=published;
  git(repo,'sparse-checkout','add','backend/freeradius-config');
  git(repo,'checkout','--detach',candidate);
  appendFileSync(join(repo,'backend/freeradius-config/sites-enabled/default'),'\n');
  git(repo,'add','backend/freeradius-config/sites-enabled/default');
  git(repo,'-c','user.name=Dell42 fixture','-c','user.email=dell42@example.invalid','commit','-m','fixture only; unapproved site drift');
  assert.notEqual(invoke(['transition',DELL42_BASE,git(repo,'rev-parse','HEAD')]).status,0);
});

test('24.0.12 recovery validates every original checksum and only the pinned presence expansion',t=>{
  const {repo,invoke,lib}=fixture(t);
  // This signed transition is only for the qualified 45-migration tree.
  const head='c45221113e0d653cb1bd027f7307bec41bd06634';
  git(repo,'checkout','--detach',published);
  for(const name of ['check-migration-history.mjs','migrations-v24.json'])
    writeFileSync(join(lib,name),git(root,'show',head+':deploy/'+name)+'\n');
  assert.notEqual(invoke(['history',repo,'46'],rows.join('\n')).status,0);
  assert.equal(invoke(['transition',published,head]).status,0);
  assert.notEqual(invoke(['transition',published,published]).status,0);
  assert.notEqual(invoke(['history',repo,'44'],rows.slice(0,44).join('\n')).status,0);
  for(const count of [43,45]) {
    const input=rows.slice(0,count).join('\n')+'\n';
    const verify=s=>invoke(['history',repo,String(count)],s).status;
    assert.equal(verify(input),0);
    assert.notEqual(verify(input.replace(rows[count-1],'')),0);
    assert.notEqual(verify(input.replace(Object.values(manifest)[count-1],'0'.repeat(64))),0);
    assert.notEqual(verify(input.replace('\t1\t','\t0\t')),0);
    assert.notEqual(verify(input+rows[0]+'\n'),0);
  }
  assert.notEqual(invoke(['history',repo,'42'],rows.slice(0,42).join('\n')).status,0);
  appendFileSync(join(lib,'migrations-v24.json'),' ');
  assert.notEqual(invoke(['history',repo,'45'],rows.slice(0,45).join('\n')).status,0);
  copyFileSync(join(root,'deploy/migrations-v24.json'),join(lib,'migrations-v24.json'));
  assert.notEqual(invoke(['history',repo,'45'],rows.slice(0,45).join('\n')).status,0);
  writeFileSync(join(lib,'migrations-v24.json'),git(root,'show',head+':deploy/migrations-v24.json')+'\n');
  git(repo,'sparse-checkout','add','frontend/vps-install/safe-update');
  git(repo,'checkout','--detach',head);
  appendFileSync(join(repo,'frontend/vps-install/safe-update/worker.sh'),'\n');
  git(repo,'add','frontend/vps-install/safe-update/worker.sh');
  git(repo,'-c','user.name=Presence fixture','-c','user.email=presence@example.invalid','commit','-m','unapproved worker');
  assert.notEqual(invoke(['transition',published,git(repo,'rev-parse','HEAD')]).status,0);
});

test('plans recovery only accepts the exact original 43 or all 50 checksums',t=>{
  const {repo,invoke,lib}=fixture(t);
  git(repo,'checkout','--detach',published);
  for(const name of ['check-migration-history.mjs','migrations-v24.json'])
    copyFileSync(join(root,'deploy',name),join(lib,name));
  const verify=(count,input=rows.slice(0,count))=>invoke(['history50',repo,String(count)],input.join('\n')+'\n').status;
  for(const count of [43,50])assert.equal(verify(count),0);
  for(const count of [42,44,45,46,47,48,49,51])assert.notEqual(verify(count),0);
  for(const index of [0,42,43,44,45,46,47,48,49]){
    const altered=rows.slice();
    altered[index]=altered[index].replace(Object.values(manifest)[index],'0'.repeat(64));
    assert.notEqual(verify(50,altered),0);
  }
  assert.notEqual(verify(50,rows.slice(0,49)),0);
  assert.notEqual(verify(50,[...rows,rows[49]]),0);
  appendFileSync(join(lib,'migrations-v24.json'),' ');
  assert.notEqual(verify(50),0);
});
