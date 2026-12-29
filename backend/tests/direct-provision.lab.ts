// In-memory operation ledger and RouterOS boundary. Exercise the real route and vault.
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/network/routers/[id]/provision/route';

type Row = { id:string; actorId:string; routerId:string; state:string; snapshot?:string; expiresAt:Date };
const m=vi.hoisted(()=>({
  rows:new Map<string,Row>(), writes:vi.fn(), release:vi.fn(), grant:vi.fn(), live:vi.fn(),
}));
vi.mock('@/server/middleware/api-auth',()=>({requirePermission: m.grant}));
vi.mock('@/server/middleware/operation-access',()=>({requireRouterOperation:(grant:unknown)=>grant}));
vi.mock('@/server/middleware/rate-limit',()=>({rateLimit:()=>false,RateLimitPresets:{}}));
vi.mock('@/server/cache/redis',()=>({CACHE_KEYS:{},invalidateKey:vi.fn()}));
vi.mock('@/server/services/radius/freeradius.service',()=>({reloadFreeRadius:vi.fn()}));
vi.mock('@/server/services/cron-lock.service',()=>({acquireCronLock:()=> 'lock',releaseCronLock:m.release}));
vi.mock('@/server/services/network/direct-radius',async original=>({
  ...await original<typeof import('@/server/services/network/direct-radius')>(),pathIssue:async()=>null,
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
    router:{findUnique:({where}:{where:{id:string}})=>({
      ...where,nasname:'10.33.0.4',ipAddress:'10.33.0.4',ports:1812,coaPort:3799,
      isActive:true,authMode:'radius',updatedAt:new Date(),
      connection:{source:'10.33.0.4',serverIp:'10.33.0.2',method:'LAN_DIRECT',service:'ppp',accountingPort:1813,revision:1},
    }),findFirst:async()=>({id:'exists'})},
    routerProvision:{
      create:({data}:{data:Row})=>m.rows.set(data.id,data),
      findFirst:({where}:Query)=>match(where),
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
