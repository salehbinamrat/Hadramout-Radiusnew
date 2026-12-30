// In-memory operation ledger and RouterOS boundary. Exercise the real route and vault.
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { decryptSecret } from '@/server/crypto/secret-vault';
import { POST } from '@/app/api/network/routers/[id]/provision/route';

type Row = { id:string; actorId:string; routerId:string; state:string; snapshot?:string; expiresAt:Date };
const m=vi.hoisted(()=>({
  client:vi.fn(),login:vi.fn(),command:vi.fn(),close:vi.fn(),reload:vi.fn(),path:vi.fn(),
  read:vi.fn(),update:vi.fn(),pending:vi.fn(),transaction:vi.fn(),
  rows:new Map<string,Row>(), writes:vi.fn(), release:vi.fn(), grant:vi.fn(), live:vi.fn(),
}));
vi.mock('node-routeros',()=>({ RouterOSAPI:class {
  constructor(options:unknown){m.client(options)}
  on(){}
  connect=m.login;
  write=m.command;
  close=m.close;
}}));
vi.mock('@/server/middleware/api-auth',()=>({requirePermission: m.grant}));
vi.mock('@/server/middleware/operation-access',()=>({requireRouterOperation:(grant:unknown)=>grant}));
vi.mock('@/server/middleware/rate-limit',()=>({rateLimit:()=>false,RateLimitPresets:{}}));
vi.mock('@/server/cache/redis',()=>({CACHE_KEYS:{},invalidateKey:vi.fn()}));
vi.mock('@/server/services/radius/freeradius.service',()=>({reloadFreeRadius:m.reload}));
vi.mock('@/server/services/cron-lock.service',()=>({acquireCronLock:()=> 'lock',releaseCronLock:m.release}));
vi.mock('@/server/services/network/direct-radius',async original=>({
  ...await original<typeof import('@/server/services/network/direct-radius')>(),pathIssue:m.path,
}));
vi.mock('@/server/services/mikrotik/direct-provision',()=>({
  provisionDirect:async (_:unknown,action:string,expected:object|null,check:()=>Promise<void>)=>{
    if(action!=='preview'){
      await check();
      m.writes(action);
    }
    return {identity:'device-fixture',entry:action==='apply'?'*1':null};
  },
}));
vi.mock('@/server/db/client',()=>{
  function match(where:Row & {expiresAt:{gt:Date}}){
    const row=m.rows.get(where.id);
    return row && row.actorId===where.actorId && row.routerId===where.routerId &&
      row.state===where.state && row.expiresAt>where.expiresAt.gt ? row : null;
  }
  type Query = {where:Parameters<typeof match>[0];data:Partial<Row>};
  return {prisma:{
    cronLock:{findFirst:m.live},
    $transaction:m.transaction,
    router:{update:m.update,findUnique:({where}:{where:{id:string}})=>m.read()??({
      ...where,nasname:'10.33.0.4',ipAddress:'10.33.0.4',ports:1812,coaPort:3799,
      isActive:true,authMode:'radius',updatedAt:new Date(),
      connection:{source:'10.33.0.4',serverIp:'10.33.0.2',method:'LAN_DIRECT',service:'ppp',accountingPort:1813,revision:1},
    }),findFirst:async()=>({id:'exists'})},
    routerProvision:{
      create:({data}:{data:Row})=>m.rows.set(data.id,data),
      findFirst:({where}:Query)=>where.id?match(where):m.pending(where),
      update:({where,data}:Query)=>Object.assign(m.rows.get(where.id)!,data),
      updateMany:async({where,data}:Query)=>{
        const row=where.state==='RUNNING' ? m.rows.get(where.id) : match(where);
        if(row)Object.assign(row,data);
        return {count:row?1:0};
      },
    },
  }};
});
const id=randomUUID(),origin='https://admin.test';
const grant={authorized:true,isGlobal:true,userId:'owner'};
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('NEXTAUTH_URL',origin);
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',randomUUID());
  m.rows.clear();
  m.path.mockResolvedValue(null);
  m.login.mockResolvedValue(true);
  m.command.mockResolvedValue([{name:'device-fixture'}]);
  m.grant.mockReturnValue(grant);
  m.live.mockResolvedValue({ownerToken:'lock'});
});
async function call(action:string,operation?:string,approved=true,site=origin){
  const response=await POST(new NextRequest(origin+'/api/network/routers/'+id+'/provision',{
    method:'POST',headers:{origin:site},body:JSON.stringify({action,operation,approved}),
  }),{params:Promise.resolve({id})});
  const result=await response.json();
  expect(JSON.stringify(result)).not.toMatch(/device-fixture|snapshot|enc:v1/);
  expect(response.headers.get('cache-control')).toContain('no-store');
  return {...result,status:response.status};
}
test('protected snapshot, actor isolation, single approval, rollback and replay denial',async()=>{
  const preview=await call('preview');
  expect(preview.state).toBe('PREVIEW');
  expect(m.rows.get(preview.operation)?.snapshot).toMatch(/^enc:v1:/);
  m.grant.mockReturnValue({...grant,userId:'other'});
  expect((await call('apply',preview.operation)).status).toBe(409);
  m.grant.mockReturnValue(grant);
  expect((await call('apply',preview.operation,false)).status).toBe(400);
  const applied=await call('apply',preview.operation);
  expect(applied.state).toBe('APPLIED');
  expect((await call('apply',preview.operation)).status).toBe(409);
  expect((await call('rollback',applied.operation)).state).toBe('RESTORED');
  expect((await call('rollback',applied.operation)).status).toBe(409);
  expect(m.writes.mock.calls).toEqual([['apply'],['rollback']]);
});
test('invalid origin, expiry and cancelled previews never write',async()=>{
  expect((await call('preview',undefined,true,'https://foreign.test')).status).toBe(403);
  const first=await call('preview');
  m.rows.get(first.operation)!.expiresAt=new Date(0);
  expect((await call('apply',first.operation)).status).toBe(409);
  const next=await call('preview');
  expect((await call('cancel',next.operation)).status).toBe(200);
  expect(m.rows.get(next.operation)?.snapshot).toBeNull();
  expect((await call('apply',next.operation)).status).toBe(409);
  expect(m.writes).not.toHaveBeenCalled();
});
test('revocation at the device write boundary or loss of lock prevents execution',async()=>{
  const preview=await call('preview');
  m.grant.mockReturnValueOnce(grant).mockReturnValueOnce(grant).mockReturnValueOnce({authorized:false});
  expect((await call('apply',preview.operation)).status).toBe(409);
  expect(Array.from(m.rows.values()).some(r=>r.state==='REVIEW')).toBe(true);
  const next=await call('preview');
  m.live.mockResolvedValue(null);
  expect((await call('apply',next.operation)).status).toBe(409);
  expect(m.writes).not.toHaveBeenCalled();
  expect(m.release).toHaveBeenCalledTimes(4);
});

const updatedAt=new Date('2026-01-01T00:00:00Z');
const local={
  id,ipAddress:'10.33.0.7',nasname:'10.33.0.4',type:'mikrotik',port:8729,ports:1812,coaPort:3799,
  updatedAt,isActive:true,authMode:'radius',username:null,password:null,vpnClientId:null,remoteSites:[],
  connection:{source:'10.33.0.4',method:'LAN_DIRECT',serverIp:'10.33.0.2',accountingPort:1813,
    service:'both',managed:false,revision:2,syncedAt:updatedAt},
};
const approval={approved:true,revision:2,expectedUpdatedAt:updatedAt.toISOString()};
const enable={...approval,action:'enable-api',username:'inspector',password:randomUUID()};
const disable={...approval,action:'disable-api'};
async function management(body:object,site=origin) {
  const response=await POST(new NextRequest(origin+'/api/network/routers/'+id+'/provision',{
    method:'POST',headers:{origin:site},body:JSON.stringify(body),
  }),{params:Promise.resolve({id})});
  const result=await response.json();
  const recorded=JSON.stringify([result,...m.rows.values()]);
  expect(recorded.includes(enable.password)).toBe(false);
  expect(recorded).not.toMatch(/device-fixture|inspector|enc:v1:|private-secret/);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(m.reload).not.toHaveBeenCalled();
  expect(m.writes).not.toHaveBeenCalled();
  return {...result,status:response.status};
}
test.each(['LAN_DIRECT','PRIVATE_ROUTED'])('%s: attach via verified API-SSL changes only encrypted management fields and revision',async method=>{
  m.read.mockReturnValue({...local,connection:{...local.connection,method}});
  expect((await management(enable)).state).toBe('API_ENABLED');
  expect(m.path).toHaveBeenCalledWith(expect.objectContaining({method}),local.ipAddress,local.nasname,3799);
  expect(m.client).toHaveBeenCalledTimes(1);
  expect(m.client.mock.calls[0][0]).toMatchObject({host:local.ipAddress,port:8729,tls:{rejectUnauthorized:true}});
  expect(m.command.mock.calls).toEqual([['/system/identity/print']]);
  expect(m.close).toHaveBeenCalledTimes(1);
  const {where,data}=m.update.mock.calls[0][0];
  expect(where).toMatchObject({id,updatedAt,vpnClientId:null,remoteSites:{none:{}},
    connection:{is:{revision:2,managed:false,source:local.nasname}}});
  expect(Object.keys(data).sort()).toEqual(['connection','password','port','username']);
  expect(data.connection).toEqual({update:{managed:true,revision:{increment:1}}});
  expect(data.password.startsWith('enc:v1:')).toBe(true);
  expect(decryptSecret(data.password)===enable.password).toBe(true);
  expect(m.transaction).toHaveBeenCalledOnce();
  expect([...m.rows.values()].map(r=>r.state)).toEqual(['API_ENABLED']);
  m.read.mockReturnValue({...local,connection:{...local.connection,method,managed:true,revision:3}});
  expect((await management(enable)).status).toBe(409);
  expect(m.client).toHaveBeenCalledTimes(1);
});
test('failed TLS/login or empty identity never saves credentials or falls back to plaintext',async()=>{
  m.read.mockReturnValue(local);
  m.login.mockRejectedValueOnce(new Error('private-secret'));
  m.command.mockResolvedValueOnce([]);
  for(let i=0;i<2;i++)expect((await management(enable)).status).toBe(409);
  expect(m.client.mock.calls.map(([options])=>options.port)).toEqual([8729,8729]);
  expect(m.close).toHaveBeenCalledTimes(2);
  expect(m.update).not.toHaveBeenCalled();
  expect([...m.rows.values()].map(r=>r.state)).toEqual(['API_FAILED','API_FAILED']);
});
test('reject unsafe inputs, stale approvals, conflicts and foreign or unbound targets before contact',async()=>{
  m.read.mockReturnValue(local);
  for(const change of [{port:8728},{ipAddress:'10.1.0.1'},{approved:false},{secret:'x'},
    {password:'enc:v1:fake'},{password:'    '},{password:'أ'.repeat(49)},{username:''}])
    expect((await management({...enable,...change})).status).toBe(400);
  expect((await management(enable,'https://other.test')).status).toBe(403);
  m.grant.mockReturnValueOnce({...grant,isGlobal:false});
  expect((await management(enable)).status).toBe(403);
  expect((await management({...enable,revision:1})).status).toBe(409);
  expect((await management({...enable,expectedUpdatedAt:new Date(0).toISOString()})).status).toBe(409);
  for(const change of [{vpnClientId:'vpn'},{remoteSites:[{id:'cloud'}]},{isActive:false},{authMode:'local'},
    {nasname:'10.33.0.5'},{type:'other'},{username:'legacy'},{connection:{...local.connection,method:'ADVANCED'}},
    {connection:{...local.connection,syncedAt:null}}]){
    m.read.mockReturnValueOnce({...local,...change});
    expect((await management(enable)).status).toBe(409);
  }
  m.path.mockResolvedValueOnce('no route');
  expect((await management(enable)).status).toBe(409);
  m.live.mockResolvedValueOnce(null);
  expect((await management(enable)).status).toBe(409);
  vi.stubEnv('NEXTAUTH_URL','http://admin.test');
  expect((await management(enable,'http://admin.test')).status).toBe(403);
  expect(m.client).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
});
test('recheck authority after probe and preserve active rollback windows even when API is down',async()=>{
  m.read.mockReturnValue(local);
  m.grant.mockReturnValueOnce(grant).mockReturnValueOnce(grant).mockReturnValueOnce({authorized:false});
  expect((await management(enable)).status).toBe(409);
  expect(m.command).toHaveBeenCalledOnce();
  expect(m.update).not.toHaveBeenCalled();
  m.read.mockReturnValue({...local,username:'inspector',password:'old',connection:{...local.connection,managed:true}});
  m.pending.mockReturnValueOnce({id:'undo'});
  expect((await management(disable)).status).toBe(409);
  expect(m.pending.mock.calls.at(-1)?.[0].state.in).toEqual(expect.arrayContaining(['APPLIED','LAN_APPLIED','LAN_RECOVERABLE','LAN_REVIEW']));
  expect(m.update).not.toHaveBeenCalled();
  expect((await management(disable)).state).toBe('API_DISABLED');
  expect(m.update.mock.calls[0][0].data).toEqual({username:null,password:null,connection:{update:{managed:false,revision:{increment:1}}}});
  expect(m.client).toHaveBeenCalledOnce();
  expect(m.path).toHaveBeenCalledOnce();
});

test('verify replacement before overwriting an API account, no detach or RADIUS resync',async()=>{
  const change={...enable,action:'replace-api'};
  m.read.mockReturnValue(local);
  expect((await management(change)).status).toBe(409);
  m.read.mockReturnValue({...local,username:'previous',password:'old',connection:{...local.connection,managed:true}});
  m.login.mockRejectedValueOnce(new Error('denied'));
  expect((await management(change)).status).toBe(409);
  expect(m.update).not.toHaveBeenCalled();
  expect((await management(change)).state).toBe('API_REPLACED');
  expect(m.update).toHaveBeenCalledOnce();
  const {data,where}=m.update.mock.calls[0][0];
  expect(where.connection.is.managed).toBe(true);
  expect(Object.keys(data).sort()).toEqual(['connection','password','port','username']);
  expect(data.connection).toEqual({update:{managed:true,revision:{increment:1}}});
  expect(decryptSecret(data.password)===change.password).toBe(true);
  expect(m.command.mock.calls).toEqual([['/system/identity/print']]);
});
