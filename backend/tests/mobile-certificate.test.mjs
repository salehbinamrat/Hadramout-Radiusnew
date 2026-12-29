import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {randomUUID} from 'node:crypto'
const require=createRequire(import.meta.url)
const ts=require('typescript')
function load(file,stubs){
  const module={exports:{}}
  const code=ts.transpileModule(readFileSync(new URL('../src/'+file+'.ts',import.meta.url),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
  }).outputText
  vm.runInNewContext(code,{module,exports:module.exports,URL,require:key=>{
    if(key in stubs)return stubs[key]
    throw Error('Unexpected dependency '+key)
  }})
  return module.exports
}
const service=load('server/network/mobile-certificate',{'node:net':require('node:net'),zod:require('zod')})
const input={address:'192.168.5.6',revision:'c'.repeat(64),id:randomUUID(),password:'test-password',otp:'123456'}
function fixture(){
  const calls=[],audit=[]
  const u={id:'owner',role:'SUPER_ADMIN',isActive:true,areaId:null,twoFactorEnabled:true,twoFactorSecret:'fixture',password:'test-password'}
  const access={authorized:true,userId:u.id,session:{user:u}}
  let limited=false
  const route=load('app/api/admin/mobile-certificate/[action]/route',{
    'next/server':{NextResponse:{json:(body,meta)=>({body,...meta})}},
    bcryptjs:{compare:async(a,b)=>a===b},
    '@/server/middleware/api-auth':{requirePermission:async(_,scope)=>{assert.equal(scope,'global');return access}},
    '@/server/middleware/operation-access':{requireGlobalOperation:async x=>x},
    '@/server/middleware/rate-limit':{certificateRateLimit:()=>limited},
    '@/server/db/client':{prisma:{adminUser:{findUnique:async()=>u,updateMany:async()=>({count:u.stale?0:1})},
      activityLog:{create:async row=>audit.push(row)}}},
    '@/server/auth/two-factor':{verifyTotpOrRecoveryCode:({inputCode})=>({valid:inputCode===input.otp,newLastCounter:1n})},
    '@/server/auth/consume-two-factor':{twoFactorSnapshot:()=>({})},
    '@/server/app-version':{getAppVersion:()=>'fixture'},
    '@/lib/mobile-connection':{MOBILE_ROLES:['admin','agent','customer','collector','technician']},
    '@/server/network/mobile-certificate':{...service,certificateCall:async(action,args)=>{
      calls.push({action,...args})
      return action==='pin'?{https:true,fingerprint:'A'.repeat(16),revision:input.revision}:
        args.id?{operation:{id:args.id}}:{state:'UNCONFIGURED'}
    }}
  })
  const run=(action='install',body=input,origin='https://admin.example.org',method='POST')=>route[method]({
    headers:new Headers({origin,host:'admin.example.org','content-type':'application/json','x-hadramout-operation':'mobile-certificate'}),
    json:async()=>body
  },{params:Promise.resolve({action})})
  return {u,access,calls,audit,run,limit(){limited=true}}
}
test('certificate operations require a live global session, fresh password, second factor and same origin',async()=>{
  const {run,u,access,calls,limit}=fixture()
  assert.equal((await run('renew',input,'https://other.example.org')).status,403)
  assert.equal((await run('install',input,'http://admin.example.org')).status,403)
  assert.equal((await run('install',input,undefined,'GET')).status,400)
  assert.equal((await run('recovery')).status,400)
  for(const data of [{path:'/tmp/x'},{address:'8.8.8.8'},{address:'10.2.3.999'},{address:'10.evil'},{revision:'invalid'}])assert.equal((await run('install',{...input,...data})).status,400)
  for(const data of [{password:'wrong'},{otp:'777777'}, {otp:undefined}])assert.equal((await run('install',{...input,...data})).status,403)
  u.stale=true
  assert.equal((await run()).status,403)
  u.stale=false;u.areaId='branch'
  assert.equal((await run()).status,403)
  u.areaId=null;u.role='ADMIN'
  assert.equal((await run()).status,403)
  u.role='SUPER_ADMIN';access.authorized=false;access.response={status:401}
  assert.equal((await run()).status,401)
  access.authorized=true;limit()
  assert.equal((await run()).status,429)
  assert.equal(calls.length,0)
})
test('an authorized certificate change sends only the approved operation, ID, revision and address',async()=>{
  const {run,calls,audit}=fixture()
  for(const action of ['install','renew','rotate','rollback']){
    const body={...input,id:randomUUID(),address:action==='rollback'?undefined:input.address}
    const response=await run(action,body)
    assert.equal(response.status,202)
    assert.match(response.headers['Cache-Control'],/no-store/)
    assert.deepEqual(calls.at(-1),{action,address:body.address,id:body.id,revision:input.revision})
  }
  const pin=await run('fingerprint',{})
  assert.equal(pin.body.fingerprint,'A'.repeat(16))
  assert.match(pin.headers['Cache-Control'],/no-store/)
  for(const value of [input.otp,input.password,pin.body.fingerprint])assert.ok(!JSON.stringify(audit).includes(value))
})
test('expiry notifications only once per transition including restore',async()=>{
  const values=new Map(),notes=[]
  const db={$transaction:async fn=>fn({
    notification:{create:async row=>notes.push(row)},activityLog:{create:async()=>{}},
    appFlag:{upsert:async()=>{},updateMany:async({where,data})=>{
      const changed=values.get(where.key)!==data.value;values.set(where.key,data.value)
      return {count:Number(changed)}
    }}
  })}
  for(const days of [31,30,30,29,14,7,5,3,2,1,1,0,0]){
    await service.recordCertificateState(db,{https:true,state:days?'VALID':'EXPIRED',days})
  }
  assert.equal(notes.length,6)
  const state={https:true,state:'VALID',days:365,operation:{id:'first',state:'RESTORED',action:'renew',finished:1}}
  await service.recordCertificateState(db,state)
  await service.recordCertificateState(db,state)
  assert.equal(notes.length,8)
})
