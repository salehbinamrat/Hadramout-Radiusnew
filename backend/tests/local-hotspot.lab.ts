// Real route, profile operations and encrypted ledger with a simulated RouterOS API.
import {randomUUID} from 'node:crypto';
import {NextRequest} from 'next/server';
import {beforeEach,expect,test,vi} from 'vitest';
import {POST} from '@/app/api/network/routers/[id]/local-profiles/route';
import {routerOsTls,withRouterDeadline} from '@/server/services/mikrotik/transport';

type Row=Record<string,string>;
type RecordEntry={id:string;actorId:string;routerId:string;intent:string;state:string;expiresAt:Date;snapshot?:string};
const m=vi.hoisted(()=>({
  db:undefined as typeof import('@/server/db/client').prisma|undefined,
  lostCommit:false,records:new Map<string,RecordEntry>(),grant:vi.fn(),current:vi.fn(),router:vi.fn(),tls:vi.fn(),send:vi.fn(),
  firewall:vi.fn(),close:vi.fn(),release:vi.fn(),live:vi.fn(),path:vi.fn(),connect:vi.fn(),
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
  close=m.close;
}}));
vi.mock('@/server/db/client',()=>{
  type Query={where:Partial<Omit<RecordEntry,'expiresAt'|'state'>>&{
    state:string|{in:string[]};expiresAt?:{gt:Date}};data:RecordEntry};
  function find({where}:Query){
    const {state,expiresAt,...criteria}=where;
    return [...m.records.values()].reverse().find(row=>
      (typeof state==='string'?state===row.state:state.in.includes(row.state))&&
      (!expiresAt||row.expiresAt>expiresAt.gt)&&
      Object.entries(criteria).every(([key,value])=>row[key as keyof RecordEntry]===value));
  }
  const fake={router:{findUnique:m.router,findFirst:m.current},cronLock:{findFirst:m.live},
    routerProvision:{
      create:({data}:Query)=>m.records.set(data.id,{...data}),
      findFirst:find,
      updateMany:async(query:Query)=>{
        const row=find(query);
        if(row)Object.assign(row,query.data);
        if(m.lostCommit&&query.data.state==='LAN_APPLIED')throw new Error('ambiguous commit');
        return {count:row?1:0};
      },
    }};
  return {get prisma(){return m.db??fake}};
});

const origin='https://admin.test',id=randomUUID(),admin={authorized:true,isGlobal:true,userId:'owner'};
const device={id,nasname:'10.10.4.1',ipAddress:'10.10.4.1',ports:1812,coaPort:3799,type:'mikrotik',
  port:8729,username:'api',password:randomUUID(),secret:randomUUID(),isActive:true,authMode:'radius',updatedAt:new Date(0),
  remoteSites:[],connection:{source:'10.10.4.1',serverIp:'10.10.4.8',method:'LAN_DIRECT',managed:true,
    service:'hotspot',accountingPort:1813,revision:1,syncedAt:new Date()}};
let ppp:Row;
let onRead:((path:string)=>void)|undefined;
let profiles:Row[],servers:Row[],radius:Row[],writes:string[],trap:string,source:string;
beforeEach(()=>{
  vi.resetAllMocks();
  onRead=undefined;m.lostCommit=false;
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
      onRead?.(path);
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
  expect(m.firewall).not.toHaveBeenCalled();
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
  expect(m.firewall).not.toHaveBeenCalled();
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

const review=(operation:string)=>call({action:'review',operation});
test('lost acknowledgement blocks additional writes and permits only an exact, owner-scoped review',async()=>{
  const {operation}=await call();
  const original=structuredClone(profiles);
  trap='lost';
  expect((await apply(operation)).status).toBe(409);
  trap='';
  const row=m.records.get(operation)!;
  expect(row.state).toBe('LAN_REVIEW');
  const {decryptSecret}=await import('@/server/crypto/secret-vault');
  expect(row.snapshot).toMatch(/^enc:v1:/);
  const checkpoint=decryptSecret(row.snapshot!);
  expect(checkpoint.includes(device.secret)||checkpoint.includes(device.password)).toBe(false);
  expect(JSON.parse(checkpoint).after.entry).toBe('*A');
  expect(JSON.parse(checkpoint).after.profiles[0].radius).toBe(false);
  expect((await review(operation)).status).toBe(409);
  expect((await undo(operation)).status).toBe(409);
  expect((await apply((await call()).operation)).status).toBe(409);
  expect(m.firewall).toHaveBeenCalledOnce();
  // Operator restores only the disputed profile in WinBox.
  profiles=original;
  m.grant.mockReturnValue({...admin,userId:'second'});
  expect((await review(operation)).status).toBe(409);
  m.grant.mockReturnValue(admin);
  const deadline=row.expiresAt;
  expect((await review(operation)).state).toBe('LAN_RECOVERABLE');
  expect(row.expiresAt).toEqual(deadline);
  expect((await review(operation)).status).toBe(409);
  expect(writes).toEqual(['add','*1']);
  expect((await undo(operation)).state).toBe('LAN_RESTORED');
  expect(row.snapshot).toBeNull();
  expect(writes).toEqual(['add','*1','remove']);
  expect(m.firewall).toHaveBeenCalledOnce();
});
test('interrupted restoration resumes only from verified settings and leaves PPP untouched',async()=>{
  const {operation}=await call();
  expect((await apply(operation,['*1','*2'])).state).toBe('LAN_APPLIED');
  trap='*1';
  expect((await undo(operation)).status).toBe(409);
  expect(writes).toEqual(['add','*1','*2','*2']);
  const row=m.records.get(operation)!;
  expect(row.state).toBe('LAN_REVIEW');
  // Simulate loss of the worker before its exception handler.
  row.state='LAN_RUNNING';
  trap='';
  const deadline=row.expiresAt;
  row.expiresAt=new Date(1);
  expect((await review(operation)).status).toBe(409);
  row.expiresAt=deadline;
  expect((await review(operation)).state).toBe('LAN_RECOVERABLE');
  expect((await undo(operation)).state).toBe('LAN_RESTORED');
  expect(writes).toEqual(['add','*1','*2','*2','*1','remove']);
});
test('an old interrupted preview can be closed with no writes and never grants undo',async()=>{
  const {operation}=await call();
  const row=m.records.get(operation)!;
  row.state='LAN_RUNNING';
  expect((await review(operation)).state).toBe('LAN_RESTORED');
  expect(row.snapshot).toBeNull();
  expect((await undo(operation)).status).toBe(409);
  expect(m.firewall).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
test('operator edits during synchronisation abort before the first write',async()=>{
  const {operation}=await call();
  m.firewall.mockImplementationOnce(()=>{servers.push({name:'later',profile:'shared'});return 'verified'});
  expect((await apply(operation)).status).toBe(409);
  expect(m.records.get(operation)?.state).toBe('LAN_PREVIEW');
  expect(writes).toEqual([]);
});
test('no idle socket during NAS sync and a fresh TLS connection must succeed before any write',async()=>{
  const {operation}=await call();
  m.firewall.mockImplementationOnce(()=>{
    m.connect.mockRejectedValueOnce(Error('unavailable'));
    return 'verified';
  });
  expect((await apply(operation)).status).toBe(409);
  expect(m.close.mock.invocationCallOrder[1]).toBeLessThan(m.firewall.mock.invocationCallOrder[0]);
  expect(m.connect.mock.invocationCallOrder[2]).toBeGreaterThan(m.firewall.mock.invocationCallOrder[0]);
  expect(m.records.get(operation)?.state).toBe('LAN_PREVIEW');
  expect(writes).toEqual([]);
  expect((await apply(operation)).state).toBe('LAN_APPLIED');
});
test('an unusable legacy key cannot trigger sync or change the router',async()=>{
  m.router.mockResolvedValue({...device,secret:'short'});
  const {operation}=await call();
  expect((await apply(operation)).status).toBe(409);
  expect(m.firewall).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
test('intervening edits after a checkpoint never get overwritten by the next profile write',async()=>{
  const {operation}=await call();
  let reads=0;
  onRead=path=>{
    if(path==='/ip/hotspot/profile/print'&&writes.length===1&&++reads===2)
      profiles[0]['radius-interim-update']='1m';
  };
  expect((await apply(operation)).status).toBe(409);
  expect(profiles[0]['radius-interim-update']).toBe('1m');
  expect(writes).toEqual(['add']);
  expect(m.records.get(operation)?.state).toBe('LAN_REVIEW');
});
test('changed destination options prevent removal, equivalent time formats permit explicit retry',async()=>{
  const {operation}=await call();
  expect((await apply(operation)).state).toBe('LAN_APPLIED');
  for(const patch of [{timeout:'1s'},{timeout:'3s',protocol:'radsec'},{protocol:'udp',realm:'edited'}]){
    Object.assign(radius[0],patch);
    expect((await undo(operation)).status).toBe(409);
    expect(m.records.get(operation)?.state).toBe('LAN_APPLIED');
    expect(writes).toEqual(['add','*1']);
  }
  Object.assign(radius[0],{timeout:'3000ms',realm:''});
  expect((await undo(operation)).state).toBe('LAN_RESTORED');
});
test('ambiguous or inactive source addresses cannot produce an approval',async()=>{
  const driver=m.send.getMockImplementation()!;
  const ip={address:device.nasname+'/24',disabled:'no'};
  for(const rows of [[ip,ip],[{...ip,invalid:'yes'}],[{...ip,disabled:'yes'}]]){
    m.send.mockImplementation((path,args)=>path==='/ip/address/print'?rows:driver(path,args));
    expect((await call()).status).toBe(409);
  }
  expect(m.records.size).toBe(0);
});

test('a lost database acknowledgement cannot trigger rollback after the final commit',async()=>{
  const {operation}=await call();
  m.lostCommit=true;
  expect((await apply(operation)).status).toBe(409);
  expect(writes).toEqual(['add','*1']);
  expect(m.records.get(operation)?.state).toBe('LAN_APPLIED');
  expect((await undo(operation)).state).toBe('LAN_RESTORED');
});

test('permission withdrawal between the final read and the write stops execution',async()=>{
  const {operation}=await call();
  let reads=0;
  onRead=path=>{
    if(path==='/ip/hotspot/profile/print'&&++reads===3)m.grant.mockReturnValue({...admin,isGlobal:false});
  };
  expect((await apply(operation)).status).toBe(409);
  expect(writes).toEqual([]);
  m.grant.mockReturnValue(admin);
  expect((await review(operation)).state).toBe('LAN_RESTORED');
});

// Optional integration run inside the migrated, disposable central lab only.
// The API transport is still a fixture. Use real Prisma predicates and rows.
if(process.env.HRN_LAN_CHECKPOINT_SQL==='yes')test('MariaDB persists an encrypted interrupted checkpoint across requests',async()=>{
  const url=new URL(process.env.DATABASE_URL!);
  expect([process.env.V24_DISPOSABLE_DB,url.hostname,url.port,url.pathname,url.username])
    .toEqual(['yes','127.0.0.1','33953','/phase_radsql','fixture']);
  const {PrismaClient}=await import('@prisma/client');
  expect(process.env.RADIUSPLUS_LAB_MARIADB).toBe('1');
  const {labDriver}=await import('../prisma/lab-driver');
  const db=new PrismaClient({...labDriver()});
  const {encryptSecret,decryptSecret}=await import('@/server/crypto/secret-vault');
  try{
    expect(await db.router.count()).toBe(0);
    m.db=db;
    const {remoteSites,connection,...fields}=device;
    expect(remoteSites).toHaveLength(0);
    await db.router.create({data:{...fields,name:'fixture',shortname:'fixture',password:encryptSecret(device.password),
      secret:encryptSecret(device.secret),connection:{create:connection}}});
    await db.cronLock.create({data:{jobKey:'direct-radius:'+id,ownerToken:'lock',expiresAt:new Date(Date.now()+60000)}});
    const original=structuredClone(profiles);
    const {operation}=await call();
    expect(operation).toBeTruthy();
    trap='lost';
    expect((await apply(operation)).status).toBe(409);
    const read=()=>db.routerProvision.findUniqueOrThrow({where:{id:operation}});
    const row=await read();
    expect(row.state).toBe('LAN_REVIEW');
    expect(row.snapshot).toMatch(/^enc:v1:/);
    const checkpoint=JSON.parse(decryptSecret(row.snapshot!));
    expect(checkpoint.after.entry).toBe('*A');
    expect(checkpoint.after.profiles[0].radius).toBe(false);
    expect((await review(operation)).status).toBe(409);
    profiles=original;trap='';
    expect((await review(operation)).state).toBe('LAN_RECOVERABLE');
    expect(writes).toEqual(['add','*1']);
    expect((await undo(operation)).state).toBe('LAN_RESTORED');
    expect(await read()).toMatchObject({state:'LAN_RESTORED',snapshot:null});
    expect(await db.routerProvision.count()).toBe(1);
    expect(writes).toEqual(['add','*1','remove']);
  }finally{
    m.db=undefined;
    await db.$disconnect();
  }
});
