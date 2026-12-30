import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {maintenanceMessage,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
import {readPermitState,savePermitState,validatePermitReplacement} from './dell42-permit-state.mjs';
const pair=generateKeyPairSync('ed25519'),pem=pair.publicKey.export({type:'spki',format:'pem'});
const now=Date.UTC(2026,0,1);
const value={format:'hadramout-dell42-maintenance/v1',repository:'salehbinamrat/Hadramout-Radiusnew',
  baseline:DELL42_BASE,target:'a'.repeat(40),tree:'b'.repeat(40),archiveSha256:'c'.repeat(64),
  archiveSize:1024,fromVersion:'24.0.9',version:'24.0.11',migrationSha256:DELL42_MIGRATION,fromMigrations:42,toMigrations:43,
  publisherSha256:createHash('sha256').update(pem).digest('hex'),expiresAt:now+1000};
const expected={installedCommit:DELL42_BASE,target:value.target,tree:value.tree,
  archiveSha256:value.archiveSha256,archiveSize:value.archiveSize,publisherSha256:value.publisherSha256};
const signature=v=>sign(null,Buffer.from(maintenanceMessage(v)),pair.privateKey);
function fixture(t) {
  const dir=fs.mkdtempSync(join(tmpdir(),'dell42-state-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return join(dir,'permit.json');
}
test('one atomic record survives interruption before or after publication',t=>{
  const path=fixture(t);
  const original=fs.renameSync;
  for(const after of [false,true]) {
    const mock=t.mock.method(fs,'renameSync',(a,b)=>{if(after)original(a,b);throw Error('fixture interruption');});
    syncBuiltinESMExports();
    try {assert.throws(()=>savePermitState(path,value,signature(value),pem,expected,now));}
    finally {mock.mock.restore();syncBuiltinESMExports();}
    assert.equal(fs.existsSync(path),after);
    if(after)assert.deepEqual(readPermitState(path).permit,value);
  }
  savePermitState(path,value,signature(value),pem,expected,now);
  assert.deepEqual(readPermitState(path),{permit:value,signature:signature(value)});
  assert.equal(fs.statSync(path).mode&0o777,0o600);
});
test('an expired authorization can renew only the same signed deployment',t=>{
  const path=fixture(t),renewed={...value,expiresAt:now+3000};
  savePermitState(path,value,signature(value),pem,expected,now);
  assert.throws(()=>savePermitState(path,renewed,signature(renewed),pem,expected,now));
  const changed={...renewed,version:'24.0.12'};
  const before=fs.readFileSync(path);
  assert.throws(()=>validatePermitReplacement(path,changed,signature(changed),pem,expected,now+2000));
  assert.deepEqual(fs.readFileSync(path),before);
  assert.throws(()=>savePermitState(path,changed,signature(changed),pem,expected,now+2000));
  assert.throws(()=>savePermitState(path,renewed,Buffer.alloc(64),pem,expected,now+2000));
  savePermitState(path,renewed,signature(renewed),pem,expected,now+2000);
  assert.deepEqual(readPermitState(path).permit,renewed);
});
test('unsafe or partial existing records are not overwritten',t=>{
  const path=fixture(t);
  fs.writeFileSync(path,'{',{mode:0o600});
  assert.throws(()=>savePermitState(path,value,signature(value),pem,expected,now));
  fs.unlinkSync(path);
  fs.symlinkSync(path+'.missing',path);
  assert.throws(()=>savePermitState(path,value,signature(value),pem,expected,now));
});
