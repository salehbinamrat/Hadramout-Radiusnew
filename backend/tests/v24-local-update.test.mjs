import test from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,cpSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readSupervisorStatus} from '../src/server/server-update-policy.ts';
import {validUpdatePanelStatus} from '../../frontend/src/lib/server-update-panel-status.ts';
import {verifyMigrationFiles,checkMigrationHistory} from '../../deploy/check-migration-history.mjs';

test('A missing record is distinct from an unreadable, contradictory or interrupted status',()=>{
  const folder=mkdtempSync(join(tmpdir(),'radius2-status-'));
  const file=join(folder,'status.json');
  const read=()=>readSupervisorStatus(()=>readFileSync(file,'utf8'));
  const running={phase:'running',step:'backup',startedAt:3,targetCommit:'a'.repeat(40)};
  try {
    assert.deepEqual(read(),{phase:'idle'});
    for (const invalid of ['{','null','{}','[]',JSON.stringify({...running,step:'complete'}),
        JSON.stringify({...running,newCommit:running.targetCommit}),JSON.stringify({...running,finishedAt:2})]){
      writeFileSync(file,invalid);
      assert.throws(read,/UPDATE_STATUS_UNAVAILABLE/);
    }
    assert.throws(()=>readSupervisorStatus(()=>readFileSync(folder,'utf8')),/UPDATE_STATUS_UNAVAILABLE/);
    for(const job of [running,{...running,localCommit:'',newCommit:'',finishedAt:4},
        {...running,phase:'error',step:'rollback',errorCode:'recovered'},
        {...running,phase:'done',step:'complete',newCommit:running.targetCommit}]) {
      writeFileSync(file,JSON.stringify(job));
      const status=read();
      assert.equal(status.phase,job.phase);
      assert.equal(validUpdatePanelStatus(status),true);
    }
    for(const invalid of [{phase:'idle',step:'complete'},{...running,step:'complete'},
        {...running,phase:['running']},{...running,newCommit:'b'.repeat(40)},{...running,finishedAt:1}])
      assert.equal(validUpdatePanelStatus(invalid),false);
  } finally {rmSync(folder,{recursive:true,force:true});}
});

test('Migration preflight matches each completed checksum, count, timestamp order and exact release',()=>{
  const lock=JSON.parse(readFileSync(new URL('../../deploy/migrations-v24.json',import.meta.url),'utf8'));
  const rows=Object.entries(lock).map(([name,digest],i)=>[name,digest,'1','20260101000000.'+String(i).padStart(6,'0')].join('\t'));
  const text=rows.join('\n')+'\n';
  assert.equal(verifyMigrationFiles(),50);
  assert.equal(checkMigrationHistory(rows.slice(0,6).join('\n'),'23.0.0'),6);
  const published=rows.slice(0,9).join('\n');
  for(const mode of ['24.0.0','24.0.1','24.0.2','24.0.3']) {
    assert.equal(checkMigrationHistory(published,mode),9);
    assert.throws(()=>checkMigrationHistory(text,mode));
  }
  assert.throws(()=>checkMigrationHistory(published,'complete'));
  const phase2=rows.slice(0,10).join('\n');
  assert.equal(checkMigrationHistory(phase2,'phase02'),10);
  assert.throws(()=>checkMigrationHistory(text,'phase02'));
  assert.throws(()=>checkMigrationHistory(phase2,'complete'));
  const phase5a=rows.slice(0,12).join('\n');
  assert.equal(checkMigrationHistory(phase5a,'phase05a'),12);
  assert.throws(()=>checkMigrationHistory(text,'phase05a'));
  assert.throws(()=>checkMigrationHistory(phase5a,'complete'));
  const phase5b=rows.slice(0,13).join('\n');
  assert.equal(checkMigrationHistory(phase5b,'phase05b'),13);
  assert.throws(()=>checkMigrationHistory(text,'phase05b'));
  assert.throws(()=>checkMigrationHistory(phase5b,'complete'));
  assert.equal(checkMigrationHistory(rows.slice(0,14).join('\n'),'inventory'),14);
  assert.equal(checkMigrationHistory(rows.slice(0,15).join('\n'),'vouchers'),15);
  assert.throws(()=>checkMigrationHistory(text,'vouchers'));
  assert.equal(checkMigrationHistory(rows.slice(0,16).join('\n'),'starlink'),16);
  assert.throws(()=>checkMigrationHistory(text,'starlink'));
  const pause=rows.slice(0,17).join('\n');
  assert.equal(checkMigrationHistory(pause,'pause'),17);
  assert.throws(()=>checkMigrationHistory(text,'pause'));
  assert.throws(()=>checkMigrationHistory(pause,'complete'));
  const topup=rows.slice(0,18).join('\n');
  assert.equal(checkMigrationHistory(topup,'topup'),18);
  assert.throws(()=>checkMigrationHistory(topup,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'topup'));
  const distribution=rows.slice(0,19).join('\n');
  assert.equal(checkMigrationHistory(distribution,'distribution'),19);
  assert.throws(()=>checkMigrationHistory(distribution,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'distribution'));
  const cash=rows.slice(0,20).join('\n');
  assert.equal(checkMigrationHistory(cash,'cash'),20);
  assert.throws(()=>checkMigrationHistory(cash,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'cash'));
  const credit=rows.slice(0,21).join('\n');
  assert.equal(checkMigrationHistory(credit,'credit'),21);
  assert.throws(()=>checkMigrationHistory(credit,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'credit'));
  const profiles=rows.slice(0,22).join('\n');
  assert.equal(checkMigrationHistory(profiles,'profiles'),22);
  assert.throws(()=>checkMigrationHistory(profiles,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'profiles'));
  const settlement=rows.slice(0,23).join('\n');
  assert.equal(checkMigrationHistory(settlement,'settlement'),23);
  assert.throws(()=>checkMigrationHistory(settlement,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'settlement'));
  const login=rows.slice(0,24).join('\n');
  assert.equal(checkMigrationHistory(login,'login'),24);
  assert.throws(()=>checkMigrationHistory(login,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'login'));
  const central = rows.slice(0,37).join('\n');
  assert.equal(checkMigrationHistory(central,'phase53'),37);
  assert.throws(()=>checkMigrationHistory(central,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'phase53'));
  const beforeClosure=rows.slice(0,38).join('\n');
  assert.equal(checkMigrationHistory(beforeClosure,'beforeClosure'),38);
  assert.throws(()=>checkMigrationHistory(beforeClosure,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeClosure'));
  const beforeRouters=rows.slice(0,40).join('\n');
  assert.equal(checkMigrationHistory(beforeRouters,'beforeRouters'),40);
  assert.throws(()=>checkMigrationHistory(beforeRouters,'complete'));
  // A lone billing or presence change is never a complete or eligible install.
  for(const partial of [rows.slice(0,44),[...rows.slice(0,43),rows[44]]]){
    for(const mode of ['beforeUnified','complete'])assert.throws(()=>checkMigrationHistory(partial.join('\n'),mode));
  }
  const previous=rows.slice(0,46).join('\n');
  assert.equal(checkMigrationHistory(previous,'beforeRemediation'),46);
  assert.throws(()=>checkMigrationHistory(previous,'complete'));
  assert.throws(()=>checkMigrationHistory(previous,'beforeDelegation'));
  assert.throws(()=>checkMigrationHistory(text,'beforeRemediation'));
  const prior=rows.slice(0,45).join('\n');
  assert.equal(checkMigrationHistory(prior,'beforeDelegation'),45);
  assert.throws(()=>checkMigrationHistory(prior,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeDelegation'));
  const beforeUnified=rows.slice(0,43).join('\n');
  assert.equal(checkMigrationHistory(beforeUnified,'beforeUnified'),43);
  assert.throws(()=>checkMigrationHistory(beforeUnified,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeUnified'));
  const beforeDevices=rows.slice(0,42).join('\n');
  assert.equal(checkMigrationHistory(beforeDevices,'beforeDevices'),42);
  assert.throws(()=>checkMigrationHistory(beforeDevices,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeDevices'));
  const beforeReceipt=rows.slice(0,39).join('\n');
  assert.equal(checkMigrationHistory(beforeReceipt,'beforeReceipt'),39);
  assert.throws(()=>checkMigrationHistory(beforeReceipt,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeReceipt'));
  assert.equal(checkMigrationHistory(text,'complete'),50);
  const v49=rows.slice(0,49).join("\n");
  assert.equal(checkMigrationHistory(v49,"beforePlans"),49);
  assert.throws(()=>checkMigrationHistory(v49,"complete"));
  assert.throws(()=>checkMigrationHistory(text,"beforePlans"));
  const original=rows.slice(0,48).join('\n');
  assert.equal(checkMigrationHistory(original,'beforeRetirement'),48);
  assert.throws(()=>checkMigrationHistory(original,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeRetirement'));
  const custody=rows.slice(0,47).join('\n');
  assert.equal(checkMigrationHistory(custody,'beforeCustody'),47);
  assert.throws(()=>checkMigrationHistory(custody,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'beforeCustody'));
  assert.throws(()=>checkMigrationHistory(text.replace(rows[19].split('\t')[1],'0'.repeat(64)),'complete'));
  assert.throws(()=>checkMigrationHistory(text.replace(rows[18].split('\t')[1],'0'.repeat(64)),'complete'));
  assert.throws(()=>checkMigrationHistory(text.replace(rows[17].split('\t')[1],'0'.repeat(64)),'complete'));
  for (const wrong of [text.replace(rows[0],rows[1]),text.replace('0_init','x_init'),
      text.replace(lock['0_init'],'a'.repeat(64)),text.replace('\t1\t','\t0\t'),text.replace('000000.000000','000000.999999'),
      rows.slice(0,8).join('\n'),text+rows[8],text.replace(/\.000000/,'.x')])
    assert.throws(()=>checkMigrationHistory(wrong,'complete'));
  assert.throws(()=>checkMigrationHistory(text,'23.0.0'));
  const folder=mkdtempSync(join(tmpdir(),'radius2-migrations-'));
  try {
    const dir=join(folder,'backend/prisma/migrations');
    cpSync(new URL('../prisma/migrations/',import.meta.url),dir,{recursive:true});
    assert.equal(verifyMigrationFiles(folder),50);
    writeFileSync(join(dir,'0_init/migration.sql'),'-- local fixture');
    assert.throws(()=>verifyMigrationFiles(folder));
  } finally {rmSync(folder,{recursive:true,force:true});}
});

test('The archive updater and panel worker cannot take the same locks or skip an unresolved switch',()=>{
  const folder=mkdtempSync(join(tmpdir(),'radius2-locks-'));
  const source=readFileSync(new URL('../../deploy/deploy.sh',import.meta.url),'utf8');
  const block=source.slice(source.indexOf('exec 9>'),source.indexOf('DB=$(as_app'));
  assert.ok(block.includes('request.lock') && block.includes('worker.lock'));
  const run=prefix=>spawnSync('bash',['-ec',prefix+'\n'+block],{env:{PATH:process.env.PATH,STATE:folder,PRIVATE:folder}});
  try {
    assert.equal(run('').status,0);
    for(const lock of ['request','worker']){
      const result=run('exec 6>"$PRIVATE/'+lock+'.lock"; flock -n 6');
      assert.equal(result.status,1);
    }
    for(const phase of ['running','unknown','done','error']) {
      writeFileSync(join(folder,'status.json'),JSON.stringify({phase}));
      assert.equal(run('').status,['done','error'].includes(phase)?0:1);
    }
    writeFileSync(join(folder,'v24.journal'),'lab');
    assert.equal(run('').status,1);
  } finally {rmSync(folder,{recursive:true,force:true});}
});
