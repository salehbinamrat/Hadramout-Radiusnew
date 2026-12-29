// Real route, profile operations and encrypted ledger with a simulated RouterOS API.
import {randomUUID} from 'node:crypto';
import {NextRequest} from 'next/server';
import {beforeEach,expect,test,vi} from 'vitest';
import {POST} from '@/app/api/network/routers/[id]/local-profiles/route';
import {routerOsTls,withRouterDeadline} from '@/server/services/mikrotik/transport';

type Row=Record<string,string>;
type RecordEntry={id:string;actorId:string;routerId:string;intent:string;state:string;expiresAt:Date;snapshot?:string};
const m=vi.hoisted(()=>({
  records:new Map<string,RecordEntry>(),grant:vi.fn(),current:vi.fn(),router:vi.fn(),tls:vi.fn(),send:vi.fn(),
  firewall:vi.fn(),release:vi.fn(),live:vi.fn(),path:vi.fn(),connect:vi.fn(),
}));
vi.mock('@/server/middleware/api-auth',()=>({requirePermission:m.grant}));
vi.mock('@/server/middleware/operation-access',()=>({requireRouterOperation:(auth:unknown)=>auth}));
vi.mock('@/server/middleware/rate-limit',()=>({rateLimit:()=>false,RateLimitPresets:{}}));
vi.mock('@/server/services/cron-lock.service',()=>({acquireCronLock:()=> 'lock',releaseCronLock:m.release}));
vi.mock('@/server/services/network/direct-radius',async original=>({
  ...await original<typeof import('@/server/services/network/direct-radius')>(),pathIssue:m.path,
}));
vi.mock('@/server/network/radius-endpoint',()=>({radiusServerAddress:()=> '10.10.4.8'}));
vi.mock('@/server/services/radius/freeradius.service',()=>({prepareLanRadius:m.firewall}));
vi.mock('node-routeros',()=>({RouterOSAPI:class{
  constructor(opts:{tls:object;port:number}){m.tls(opts.port,opts.tls)}
  on(){}
  connect=m.connect;
  write=m.send;
  close(){}
}}));
vi.mock('@/server/db/client',()=>{
  type Query={where:Omit<RecordEntry,'expiresAt'>&{expiresAt?:{gt:Date}};data:RecordEntry};
  function find({where}:Query){
    const row=where.id?m.records.get(where.id):[...m.records.values()].reverse().find(r=>
      r.state===where.state&&r.routerId===where.routerId&&r.actorId===where.actorId&&r.intent===where.intent);
    return row&&row.state===where.state&&(!where.expiresAt||
      (row.expiresAt>where.expiresAt.gt&&row.actorId===where.actorId&&row.intent===where.intent&&row.routerId===where.routerId))
      ? row : null;
  }
  return {prisma:{router:{findUnique:m.router,findFirst:m.current},cronLock:{findFirst:m.live},
    routerProvision:{
      create:({data}:Query)=>m.records.set(data.id,{...data}),
      findFirst:find,
      update:({where,data}:Query)=>Object.assign(m.records.get(where.id)!,data),
      updateMany:async(query:Query)=>{
        const row=find(query);
        if(row)Object.assign(row,query.data);
        return {count:row?1:0};
      },
    }}};
});

const origin='https://admin.test',id=randomUUID(),admin={authorized:true,isGlobal:true,userId:'owner'};
const device={id,nasname:'10.10.4.1',ipAddress:'10.10.4.1',ports:1812,coaPort:3799,type:'mikrotik',
  port:8729,username:'api',password:randomUUID(),secret:randomUUID(),isActive:true,authMode:'radius',updatedAt:new Date(0),
  remoteSites:[],connection:{source:'10.10.4.1',serverIp:'10.10.4.8',method:'LAN_DIRECT',managed:true,
    service:'hotspot',accountingPort:1813,revision:1,syncedAt:new Date()}};
let ppp:Row;
let profiles:Row[],servers:Row[],radius:Row[],writes:string[],trap:string,source:string;
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('NEXTAUTH_URL',origin);
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',randomUUID());
  m.records.clear();
  m.grant.mockReturnValue(admin);
  m.router.mockResolvedValue(device);
  m.current.mockResolvedValue({id});
  m.live.mockResolvedValue({ownerToken:'lock'});
  m.firewall.mockResolvedValue('verified');
  profiles=['shared','other','third','unused'].map((name,i)=>({'.id':'*'+(i+1),name,
    'use-radius':'false','radius-accounting':i===2?'true':'false','radius-interim-update':'received'}));
  servers=['shared','shared','third','other'].map((profile,i)=>({profile,name:'hs-'+i}));
  ppp={'use-radius':'false',accounting:'true','interim-update':'0s'};
  radius=[];writes=[];trap='';source=device.nasname;
  m.send.mockImplementation(async(path:string,args:string[])=>{
    const data:Record<string,Row[]>={
      '/system/resource/print':[{version:'6.49.24 (stable)'}],
      '/radius/incoming/print':[{port:'1700',accept:'yes'}],
      '/ppp/aaa/print':[ppp],
      '/system/identity/print':[{name:'MAIN'}],
      '/ip/address/print':[{address:source+'/24',disabled:'false'}],
      '/ip/hotspot/print':servers,'/ip/hotspot/profile/print':profiles,'/radius/print':radius,
    };
    if(data[path]){
      expect(args).toHaveLength(1);
      expect(args[0]).toMatch(/^=.proplist=/);
      expect(args[0]).not.toMatch(/secret|password/);
      return structuredClone(data[path]);
    }
    const values:Row={};
    for(const arg of args){
      const [,k,...v]=arg.split('=');
      values[k]=v.join('=');
    }
    if(path==='/ppp/aaa/set'){
      expect(Object.keys(values).sort()).toEqual(['accounting','interim-update','use-radius']);
      if(trap==='ppp')throw Error('device trap');
      ppp={...values}; writes.push('ppp');
    }else if(path==='/radius/add'){
      expect(values.secret===device.secret).toBe(true);
      delete values.secret;
      radius.push({...values,'.id':'*A',disabled:'false'});
      writes.push('add');
    }else if(path==='/radius/remove'){
      expect(values['.id']).toBe('*A');
      radius=[];writes.push('remove');
    }else if(path==='/ip/hotspot/profile/set'){
      const key=values['.id'];
      if(trap===key)throw Error('device trap');
      expect(Object.keys(values).sort()).toEqual(['.id','radius-accounting','radius-interim-update','use-radius']);
      const profile=profiles.find(p=>p['.id']===key)!;
      for(const flag of ['use-radius','radius-accounting'])profile[flag]=String(values[flag]==='yes');
      profile['radius-interim-update']=values['radius-interim-update']==='5m'?'00:05:00':values['radius-interim-update'];
      writes.push(key);
      if(trap==='lost')throw Error('connection dropped');
    }else throw Error('unexpected command');
    return [];
  });
});
async function call(body:object={action:'preview'},site=origin){
  const reply=await POST(new NextRequest(origin+'/api/network/routers/'+id+'/local-profiles',{
    method:'POST',headers:{origin:site},body:JSON.stringify(body),
  }),{params:Promise.resolve({id})});
  const data=await reply.json();
  for(const privateValue of [device.password,device.secret,'snapshot','enc:v1:'])expect(JSON.stringify(data)).not.toContain(privateValue);
  expect(reply.headers.get('cache-control')).toContain('no-store');
  return {...data,status:reply.status};
}
const apply=(operation:string,selected=['*1'],externalConfirmed?:boolean)=>call({action:'apply',approved:true,operation,selected,externalConfirmed});
const undo=(operation:string)=>call({action:'rollback',approved:true,operation});
test('one destination, shared servers, selected IDs only, no duplicate writes, verified undo',async()=>{
  const old=structuredClone(profiles);
  const p=await call();
  expect((await call()).operation).toBe(p.operation);
  expect(m.records.size).toBe(1);
  expect(p.profiles.map((r:Row)=>r.id)).toEqual(['*1','*2','*3']);
  expect(p.profiles[0].servers).toEqual(['hs-0','hs-1']);
  expect(m.records.get(p.operation)?.snapshot).toMatch(/^enc:v1:/);
  expect(writes).toEqual([]);
  expect(m.tls).toHaveBeenCalledWith(8729,{rejectUnauthorized:true});
  expect((await apply(p.operation,['*1','*3'])).state).toBe('LAN_APPLIED');
  expect(m.firewall).toHaveBeenCalledWith(device.nasname,device.connection.serverIp);
  expect(radius).toMatchObject([{service:'hotspot','src-address':device.nasname,address:device.connection.serverIp,
    'authentication-port':'1812','accounting-port':'1813',comment:'hr-local-'+id}]);
  expect(profiles[1]).toEqual(old[1]);
  expect((await apply(p.operation)).status).toBe(409);
  expect((await apply((await call()).operation)).state).toBe('LAN_KEPT');
  expect(writes).toEqual(['add','*1','*3']);
  expect((await undo(p.operation)).state).toBe('LAN_RESTORED');
  expect((await undo(p.operation)).status).toBe(409);
  expect(writes).toEqual(['add','*1','*3','*3','*1','remove']);
  expect(profiles).toEqual(old);
});
test('reject forged IDs, extra parameters, wrong actor, expiry and stale device inventory',async()=>{
  const {operation}=await call();
  for(const bad of [['*1','*1'],['*4'],['*B'],['shared'],['*1 /system']])
    expect((await apply(operation,bad)).status).toBeGreaterThanOrEqual(400);
  expect((await call({action:'apply',operation,approved:true,selected:['*1'],service:'ppp'})).status).toBe(400);
  m.grant.mockReturnValue({...admin,userId:'another'});
  expect((await apply(operation)).status).toBe(409);
  m.grant.mockReturnValue(admin);
  m.records.get(operation)!.expiresAt=new Date(0);
  expect((await apply(operation)).status).toBe(409);
  expect(m.firewall).not.toHaveBeenCalled();
  const fresh=await call();
  servers.push({name:'another',profile:'shared'});
  expect((await apply(fresh.operation)).status).toBe(409);
  expect(writes).toEqual([]);
});
test('WAN, VPN, untrusted API, unsupported services, wrong source and operator destinations are protected',async()=>{
  expect((await call({},'https://foreign.test')).status).toBe(403);
  m.grant.mockReturnValueOnce({...admin,isGlobal:false});
  expect((await call()).status).toBe(403);
  for(const patch of [{remoteSites:[{id}]},{vpnClientId:id},{port:8728},
    {connection:{...device.connection,method:'ADVANCED'}},{connection:{...device.connection,service:'unknown'}}]){
    m.router.mockResolvedValueOnce({...device,...patch});
    expect((await call()).status).toBe(409);
  }
  m.path.mockResolvedValueOnce('no route');
  expect((await call()).status).toBe(409);
  expect(m.connect).not.toHaveBeenCalled();
  m.connect.mockRejectedValueOnce(Error('untrusted certificate'));
  expect((await call()).status).toBe(409);
  source='10.10.4.99';
  expect((await call()).status).toBe(409);
  source=device.nasname;
  radius.push({address:'10.10.4.42',service:'ppp,hotspot'});
  expect((await call()).status).toBe(409);
  expect(writes).toEqual([]);
});
test('legacy standalone registration uses only trusted TLS, never its old plaintext port',async()=>{
  m.router.mockResolvedValue({...device,connection:null,port:8728});
  const p=await call();
  expect(p.status).toBe(200);
  expect(m.tls).toHaveBeenCalledWith(8729,{rejectUnauthorized:true});
  expect(writes).toEqual([]);
});
test('nonselected pre-enabled servers would become active on first destination',async()=>{
  profiles[1]['use-radius']='true';
  const {operation}=await call();
  expect((await apply(operation)).status).toBe(409);
  expect(writes).toEqual([]);
  expect((await apply(operation,['*1','*2'])).state).toBe('LAN_APPLIED');
});
test('cannot override denied firewall or sync errors, separate explicit confirmation for external firewall',async()=>{
  const {operation}=await call();
  m.firewall.mockRejectedValueOnce(Error()).mockResolvedValueOnce('legacy').mockResolvedValueOnce('missing').mockResolvedValue('external');
  expect((await apply(operation)).status).toBe(409);
  expect((await apply(operation,['*1'],true)).status).toBe(409);
  expect((await apply(operation,['*1'],true)).status).toBe(409);
  expect((await apply(operation)).state).toBe('EXTERNAL');
  expect(writes).toEqual([]);
  expect((await apply(operation,['*1'],true)).state).toBe('LAN_APPLIED');
});
test('loss of lock at the actual write boundary aborts',async()=>{
  const {operation}=await call();
  m.live.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockResolvedValueOnce(null);
  expect((await apply(operation)).status).toBe(409);
  expect(writes).toEqual([]);
  expect(m.release).toHaveBeenCalledTimes(2);
});
test('partial trap restores profiles and removes only the newly-created destination',async()=>{
  const before=structuredClone(profiles);
  trap='*2';
  const {operation}=await call();
  expect((await apply(operation,['*1','*2'])).status).toBe(409);
  expect(m.records.get(operation)?.state).toBe('LAN_RESTORED');
  expect(writes).toEqual(['add','*1','*1','remove']);
  expect(profiles).toEqual(before);
});
test('uncertain outcome is flagged for review, never force reverted',async()=>{
  trap='lost';
  const {operation}=await call();
  expect((await apply(operation)).status).toBe(409);
  expect(m.records.get(operation)?.state).toBe('LAN_REVIEW');
  expect(writes).toEqual(['add','*1']);
});
test('manual changes after apply prevent undo',async()=>{
  const {operation}=await call();
  expect((await apply(operation)).state).toBe('LAN_APPLIED');
  profiles[0]['radius-interim-update']='2m';
  expect((await undo(operation)).status).toBe(409);
  expect(writes).toEqual(['add','*1']);
});
test('API-SSL transport and bounded reads on a half-open device',async()=>{
  expect(routerOsTls(8729)).toEqual({tls:{rejectUnauthorized:true}});
  expect(routerOsTls(8728)).toEqual({});
  const mark=vi.fn();
  await expect(withRouterDeadline(new Promise(()=>{}),5,mark)).rejects.toThrow('timeout');
  expect(mark).toHaveBeenCalledOnce();
});

for(const service of ['ppp','both'])test('routed '+service+' requires global approval, checks drift and restores AAA',async()=>{
  m.router.mockResolvedValue({...device,connection:{...device.connection,method:'PRIVATE_ROUTED',service}});
  const selected=service==='ppp'?[]:['*2'];
  const preview=await call();
  expect(preview.version).toBe('6.49.24');
  expect(preview.disconnect).toEqual({port:1700,expected:3799,enabled:true});
  expect(preview.ppp).toMatchObject({radius:false,accounting:true,interval:'0s'});
  expect(m.path.mock.calls[0][0].method).toBe('PRIVATE_ROUTED');
  expect((await apply(preview.operation,selected)).status).toBe(409);
  expect(m.firewall).not.toHaveBeenCalled();
  const approve=(operation:string)=>call({action:'apply',approved:true,operation,selected,confirmPpp:true});
  ppp['interim-update']='1m';
  expect((await approve(preview.operation)).status).toBe(409);
  expect(writes).toEqual([]);
  const {operation}=await call();
  expect((await approve(operation)).state).toBe('LAN_APPLIED');
  expect(radius[0].service).toBe(service==='ppp'?'ppp':'hotspot,ppp');
  expect(ppp).toEqual({'use-radius':'yes',accounting:'yes','interim-update':'5m'});
  expect((await approve((await call()).operation)).state).toBe('LAN_KEPT');
  expect((await undo(operation)).state).toBe('LAN_RESTORED');
  expect(ppp).toEqual({'use-radius':'no',accounting:'yes','interim-update':'1m'});
  expect(writes).toEqual(service==='ppp'?['add','ppp','ppp','remove']:['add','*2','ppp','ppp','*2','remove']);
  if(service==='ppp')expect(m.send.mock.calls.some(([p])=>p.includes('hotspot'))).toBe(false);
});

test('PPP conflict blocks both, rollback on AAA trap preserves Hotspot and existing entries',async()=>{
  m.router.mockResolvedValue({...device,connection:{...device.connection,service:'both'}});
  radius=[{address:'127.0.0.1',service:'ppp'}];
  expect((await call()).status).toBe(409);
  radius=[];
  trap='ppp';
  const {operation}=await call();
  expect((await call({action:'apply',approved:true,operation,selected:['*1'],confirmPpp:true})).status).toBe(409);
  expect(m.records.get(operation)?.state).toBe('LAN_RESTORED');
  expect(writes).toEqual(['add','*1','*1','remove']);
});
