import test from 'node:test'
import assert from 'node:assert/strict'
import { hostEvidence, panelPrerequisites } from '../src/server/panel-prerequisites.ts'
import { validUpdateOffer } from '../../frontend/src/lib/server-update-panel-status.ts'

const host = {source:true, build:true, supervisor:true, publisher:true, recovery:true, space:true}
const storage = {appMiB:10800, backupMiB:8192, retained:1, requiredMiB:8000, enough:true}
const empty = {hasUpdate:false, approval:null, commits:[], localCommit:'unknown', remoteCommit:'unknown', mainCommit:'unknown'}
const verify = (state,ready) => {
  assert.equal(state.ready, ready)
  assert.equal(validUpdateOffer({...empty,...state}),true)
  assert.equal(validUpdateOffer({...empty,...state,ready:!ready}),false)
}
test('each independent panel requirement blocks a posted update',()=>{
  verify(panelPrerequisites(host,storage,true,true,true),true)
  for (const key of ['source','build','supervisor','publisher','recovery'])
    verify(panelPrerequisites({...host,[key]:false},storage,true,true,true),false)
  for (const values of [[false,true,true],[true,false,true],[true,true,false]])
    verify(panelPrerequisites(host,storage,...values),false)
  verify(panelPrerequisites(host,null,true,true,true),false)
  verify(panelPrerequisites(host,{...storage,backupMiB:7999,enough:false},true,true,true),false)
})
test('the 4 GiB floor alone never replaces a real size estimate',()=>{
  const state=panelPrerequisites(host,{...storage,requiredMiB:null},true,true,true)
  verify(state,false)
  assert.equal(validUpdateOffer({...empty,...state,checks:{...state.checks,measurement:true},ready:true}),false)
  assert.equal(validUpdateOffer({...empty,...state,checks:{...state.checks,accounting:'yes'}}),false)
  assert.equal(validUpdateOffer({...empty,...state,checks:{...state.checks,sameOrigin:undefined}}),false)
})
test('an absent or unverified tag cannot authorize an update',()=>{
  const from='a'.repeat(40),target='b'.repeat(40)
  const state={...panelPrerequisites(host,storage,true,true,true),hasUpdate:true,commits:[],
    localCommit:from,mainCommit:target,remoteCommit:target,approval:{commit:target,archiveSha256:'f'.repeat(64)}}
  assert.ok(validUpdateOffer({...state,tagPresent:true}))
  for(const tagPresent of [null,false,'true']) assert.ok(!validUpdateOffer({...state,tagPresent}))
})

test('privileged preflight binds every service and the booted builds to one clean source', () => {
  const local = 'a'.repeat(40)
  const names = ['PM2_UNIT','SERVICE_mariadb','SERVICE_nginx','SERVICE_freeradius','SERVICE_redis',
    'RADIUS_CONFIG','NGINX_CONFIG','APPROVED_ORIGIN','CLEAN_SOURCE','HTTP_PROXY','HTTP_FRONTEND',
    'INSTALL_LAYOUT','DATABASE_SOCKET','DATABASE_LAYOUT','DISK_SPACE','RECOVERY_PENDING','UPDATE_IDLE','LEGACY_UPDATE_IDLE']
  const evidence = ['REPORT_VERSION=2','INSTALLED_COMMIT='+local,...names.map(n=>n+'=PASS'),'RESULT=PRECHECK_ONLY'].join('\n')
  const valid = hostEvidence(evidence,local,true)
  assert.ok(Object.values(valid).every(Boolean))
  for (const key of names) {
    assert.ok(Object.values(hostEvidence(evidence.replace(key+'=PASS',key+'=HOLD'),local,true)).includes(false))
    assert.ok(Object.values(hostEvidence(evidence.replace(key+'=PASS\n',''),local,true)).includes(false))
  }
  assert.equal(hostEvidence(evidence,'b'.repeat(40),true).liveBuild,false)
  assert.equal(hostEvidence(evidence,local,false).preflight,false)
  for (const invalid of [evidence+'\nRESULT=PRECHECK_ONLY',evidence.replace('PRECHECK_ONLY','PASS'),'','secret stuff']) {
    assert.equal(hostEvidence(invalid,local,true).preflight,false)
  }
  const offer = {...empty,storage,publisherPin:'1'.repeat(64),ready:true,checks:{
    ...host,...valid,measurement:true,request:true,accounting:true,sameOrigin:true,
  }}
  assert.equal(validUpdateOffer(offer),true)
  assert.equal(validUpdateOffer({...offer,publisherPin:null}),false)
  assert.equal(validUpdateOffer({...offer,checks:{...offer.checks,services:false}}),false)
})
