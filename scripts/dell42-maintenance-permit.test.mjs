import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {maintenanceMessage,verifyMaintenancePermit,PLANS50,UNIFIED45,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
// Ephemeral fixture keys only; never read the publisher's real key.
const pair=generateKeyPairSync('ed25519');
const pem=pair.publicKey.export({type:'spki',format:'pem'});
const now=Date.UTC(2026,0,1);
const value={format:'hadramout-dell42-maintenance/v1',repository:'salehbinamrat/Hadramout-Radiusnew',
  baseline:DELL42_BASE,target:'a'.repeat(40),tree:'b'.repeat(40),archiveSha256:'c'.repeat(64),
  archiveSize:1024,fromVersion:'24.0.9',version:'24.0.11',migrationSha256:DELL42_MIGRATION,fromMigrations:42,toMigrations:43,
  publisherSha256:createHash('sha256').update(pem).digest('hex'),expiresAt:now+86400000};
const expected={installedCommit:DELL42_BASE,target:value.target,tree:value.tree,
  archiveSha256:value.archiveSha256,archiveSize:value.archiveSize,publisherSha256:value.publisherSha256};
const signature=sign(null,Buffer.from(maintenanceMessage(value)),pair.privateKey);
const check=(v=value,s=signature,p=pem,e=expected,t=now)=>verifyMaintenancePermit(v,s,p,e,t);
test('exact maintenance permit verifies without sharing the server-approved domain',()=>{
  assert.equal(check(),true);
  assert.equal(check({...value,format:'hadramout-server-update/v1'}),false);
  const other=sign(null,Buffer.from('hadramout-server-update/v1\n'+maintenanceMessage(value)),pair.privateKey);
  assert.equal(check(value,other),false);
});
test('signature, target, installed baseline and trusted publisher are mandatory',()=>{
  for(const field of ['target','tree','archiveSha256','publisherSha256']) {
    const altered={...value,[field]:'d'.repeat(value[field].length)};
    assert.equal(check(altered),false,field);
    assert.equal(check(value,signature,pem,{...expected,[field]:altered[field]}),false,field);
  }
  assert.equal(check(value,signature,pem,{...expected,installedCommit:'e'.repeat(40)}),false);
  assert.equal(check(value,Buffer.alloc(64)),false);
  assert.equal(check(value,signature.subarray(1)),false);
  const other=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  assert.equal(check(value,signature,other),false);
});
test('expired, overlong, malformed and unrelated migration permits fail closed',()=>{
  assert.equal(check(value,signature,pem,expected,value.expiresAt),false);
  for(const patch of [{expiresAt:now+8*86400000},{expiresAt:NaN},{archiveSize:0},
    {archiveSize:256*1024*1024+1},{fromMigrations:40},{toMigrations:45},{fromVersion:'24.0.8'},
    {version:'24.0.9'},{version:'24.0.10'},
    {migrationSha256:'0'.repeat(64)},{repository:'foreign/project'},
    {baseline:'f'.repeat(40)},{extra:true}]) assert.equal(check({...value,...patch}),false);
  assert.equal(check(value,signature,pem+'\n'),false);
  assert.throws(()=>maintenanceMessage(null));
});
test('the canonical message binds every field and tolerates only object-key reordering',()=>{
  const reversed=Object.fromEntries(Object.entries(value).reverse());
  assert.equal(maintenanceMessage(reversed),maintenanceMessage(value));
  assert.equal(check(reversed),true);
  for(const field of Object.keys(value)) {
    const missing={...value};delete missing[field];
    assert.equal(check(missing),false,field);
  }
  assert.equal(check({...value,archiveSize:1025}),false);
  assert.equal(check({...value,expiresAt:value.expiresAt+1}),false);
});

test('unified 45 is a separate signature domain for the exact 24.0.12 installation',()=>{
  const permit={...value,...UNIFIED45};
  const signed=sign(null,Buffer.from(maintenanceMessage(permit)),pair.privateKey);
  const installed={...expected,installedCommit:UNIFIED45.baseline};
  assert.equal(check(permit,signed,pem,installed),true);
  assert.equal(check(permit,signed),false);
  assert.equal(check(permit,signature,pem,installed),false);
  assert.equal(check(value,signed),false);
  for(const key of Object.keys(UNIFIED45)) {
    const forged={...permit,[key]:value[key]};
    assert.throws(()=>maintenanceMessage(forged));
    assert.equal(check(forged,signed,pem,installed),false);
  }
  assert.throws(()=>maintenanceMessage({...permit,version:'24.0.16'}));
  assert.equal(check(permit,signed,pem,installed,permit.expiresAt),false);
});

test('schema 50 binds the complete manifest, archive and an independent signature domain',()=>{
  const permit={...value,...PLANS50};
  const signed=sign(null,Buffer.from(maintenanceMessage(permit)),pair.privateKey);
  const installed={...expected,installedCommit:PLANS50.baseline};
  assert.equal(check(permit,signed,pem,installed),true);
  const old=sign(null,Buffer.from(maintenanceMessage({...value,...UNIFIED45})),pair.privateKey);
  assert.equal(check(permit,old,pem,installed),false);
  assert.equal(check(permit,signed,pem,installed,permit.expiresAt),false);
  for(const patch of [{toMigrations:49},{manifestSha256:'1'.repeat(64)},{migrationSha256:'2'.repeat(64)},
    {target:'f'.repeat(40)},{archiveSize:42},{format:UNIFIED45.format},{extra:true}])
    assert.equal(check({...permit,...patch},signed,pem,installed),false);
});
