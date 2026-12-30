import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import * as planner from '../src/server/services/network/remote-site-planner.ts';

const require=createRequire(import.meta.url);
function load(file,deps) {
  const txt=readFileSync(new URL('../src/'+file+'.ts',import.meta.url),'utf8');
  const code=ts.transpileModule(txt,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports={};
  new Function('exports','require',code)(exports,k=>{
    if(k==='./network/direct-radius') return require('../src/server/services/network/direct-radius.ts');
    if(k==='./mikrotik/transport') return require('../src/server/services/mikrotik/transport.ts');
    if(k==='zod'||k==='node:crypto') return require(k);
    if(Object.hasOwn(deps,k)) return deps[k];
    throw Error('unexpected dependency '+k);
  });
  return exports;
}
const pub=Buffer.alloc(32,17).toString('base64');
const peer=Buffer.alloc(32,20).toString('base64');
const descriptor={public:pub,pin:'c'.repeat(64),iface:'wg0',port:51820,hub:'10.40.8.1',dell:'10.40.8.2'};
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const calls=[];
const registry=load('server/services/network/gateway-registry',{
  '@/server/db/client':{},'./remote-site-planner':planner,'./remote-site-helper':{invokeRemoteSiteHelper:async data=>{
    calls.push(data);return {ok:true,secret:'NEVER_RETURN',token:'NEVER_RETURN',ready:false,rx:12,version:'1.0.0'};
  }},
});
const g=registry.decode(encode(descriptor),'hrwg','البوابة الأولى','8.8.4.4');
const site={id:'c'+'r'.repeat(24),name:'المكلا',wgPublicKey:peer,onboardingMode:g.id,slot:3,kind:'v7',hubPublicIp:g.host,
  hubTunnelIp:g.hub,dellTunnelIp:g.dell,wgPort:g.port,wgInterface:g.iface,apiPort:8728,coaPort:3799,tunnelIp:'10.40.8.3',
  nasSourceIp:'10.40.8.3',radiusEnabled:false,existingPeer:false,updatedAt:new Date()};
test('Mukalla first contact emits only a scoped RouterOS v7 setup with a locally generated key',()=>{
  const src=planner.gatewayBootstrap({...site,name:'do not interpolate'},pub);
  assert.match(src,/wireguard\/add name=hr-site-3 disabled=yes/);
  assert.match(src,/allowed-address=10\.40\.8\.2\/32/);
  assert.match(src,/dst-address=10\.40\.8\.2\/32/);
  assert.match(src,/wireguard\/enable/);
  assert.match(src,/on-error=/);
  assert.ok(src.includes(pub));
  assert.doesNotMatch(src,/private-key|^\/radius|secret|password|0\.0\.0\.0|\/nat|hotspot|pppoe|sudo|ssh|<HUB|do not interpolate/i);
  for(const update of [{kind:'v6_l2tp'},{dellTunnelIp:'10.1.1.1\n'},{hubPublicIp:'127.0.0.1'},{apiPort:22}]){
    assert.throws(()=>planner.gatewayBootstrap({...site,...update},pub));
  }
  assert.doesNotMatch(planner.gatewayBootstrap({...site,existingPeer:true},pub),/\/add|wireguard\/enable/);
  assert.doesNotMatch(planner.gatewayBootstrap({...site,kind:'relay',nasSourceIp:'192.168.9.1'},pub),/\/interface\/wireguard|PPTP/);
});
test('registry validates public descriptors and rejects aliasing, CIDR collisions and wrong bindings',async()=>{
  assert.ok(registry.pack(g).length<=255);
  assert.equal(g.iface,'hrwg');
  assert.ok(registry.conflicts({...g,id:'x',public:peer,hub:'10.40.8.4',host:'8.8.8.8',dell:'10.40.8.5'},[g]));
  assert.ok(!registry.matches(g,{...site,tunnelIp:'10.40.9.3'}));
  for(const fields of [{hub:'127.0.0.1'},{dell:g.hub},{secret:'bad'},{iface:'bad name'},{pin:'short'}]){
    assert.throws(()=>registry.decode(encode({...descriptor,...fields}),'hrwg','موقع','8.8.4.4'));
  }
  await assert.rejects(registry.command(g,'apply',{...site,wgInterface:'wg9'}));
  const info=await registry.command(g,'inspect',site);
  assert.equal(calls.length,1);
  assert.equal(calls[0].site.radius,false);
  assert.equal(info.ready,false);
  assert.equal(info.rx,12);
  assert.doesNotMatch(JSON.stringify(info),/NEVER_RETURN/);
});
test('dashboard blocks foreign origins, revoked permissions and unpreviewed apply before helper I/O',async()=>{
  const db={activityLog:{create:async()=>({id:'audit'}),update:async()=>{}},remoteSite:{findUnique:async()=>site},
    appFlag:{findUnique:async()=>null,deleteMany:async()=>({count:0})}};
  let allowed=false;
  const api=load('app/api/network/gateways/route',{
    'next/server':{NextResponse:Response},'@/server/db/client':{prisma:db},
    '@/server/middleware/api-auth':{requirePermission:async p=>({authorized:allowed&&p==='routers.manage',userId:'admin',
      session:{user:{email:'test'}},response:Response.json({},{status:403})})},
    '@/server/middleware/operation-access':{requireGlobalOperation:p=>p},
    '@/server/middleware/rate-limit':{rateLimit:async()=>false},
    '@/lib/parse-body':{parseBody:async(req,schema)=>({data:schema.parse(await req.json())})},
    '@/server/cache/redis':{},'@/server/crypto/secret-vault':{},'@/server/services/network/remote-site-planner':planner,
    '@/server/network/cloud-path-evidence':require('../src/server/network/cloud-path-evidence.ts'),
    '@/server/network/cloud-performance':require('../src/server/network/cloud-performance.ts'),
    '@/server/services/network/site-prefix':require('../src/server/services/network/site-prefix.ts'),
    '@/server/services/network/site-enrollment':{enrollmentCommand:require('zod').z.never()},
    '@/server/services/network/gateway-registry':{...registry,gateways:async()=>[g],exclusive:async(id,f)=>f()},
  });
  const before=calls.length;
  const origin=new URL(process.env.NEXTAUTH_URL||'https://panel.test').origin;
  const request=from=>new Request(origin+'/api/network/gateways',{method:'POST',headers:{origin:from},
    body:JSON.stringify({id:g.id,authorized:true,action:'apply',routerRevision:null,siteId:site.id,revision:site.updatedAt.toISOString()})});
  assert.equal((await api.POST(request(origin))).status,403);
  allowed=true;
  assert.equal((await api.POST(request('https://other.test'))).status,403);
  const response=await api.POST(request(origin));
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/معاينة/);
  assert.equal(calls.length,before);
});

test('private NAS setup only adds and removes its own destination, including a repeated request',async()=>{
  const {updateDestination}=load('server/services/mikrotik/gateway-radius',{
    'node-routeros':{},'@/server/crypto/secret-vault':{},
  });
  let rows=[];
  const writes=[];
  const mock=async (op,params)=>{
    if(op==='/radius/print'){
      assert.ok(!params.join('').includes('secret'));
      return rows;
    }
    writes.push(op);
    if(op==='/radius/add'){
      assert.ok(params.includes('=address='+site.dellTunnelIp));
      assert.ok(params.includes('=src-address='+site.nasSourceIp));
      rows.push({'.id':'*1',address:site.dellTunnelIp,'src-address':site.nasSourceIp,
        'authentication-port':'1812','accounting-port':'1813',service:'hotspot',comment:'hr-managed-'+site.id,disabled:'false'});
    }else if(op==='/radius/remove'){
      assert.deepEqual(params,['=.id=*1']);
      rows=rows.filter(r=>r['.id']!=='*1');
    }
    return [];
  };
  const send=(remove=false)=>updateDestination(mock,site,'a'.repeat(32),'hotspot',remove);
  await send();await send();await send(true);await send(true);
  assert.deepEqual(writes,['/radius/add','/radius/remove']);
  rows=[{'.id':'*A',address:site.dellTunnelIp,comment:'not ours',service:'hotspot'}];
  await assert.rejects(send(),/RADIUS_OWNER/);
  await send(true);
  assert.equal(rows.length,1);
  rows[0].address='10.80.4.10';
  await assert.rejects(send(),/SERVICE_CONFLICT/);
  assert.equal(writes.length,2);
});

test('temporary registration sends a fixed JSON POST and can retry without writing RouterOS settings',()=>{
  const v7={...site,apiPort:8729};
  const enroll={site:site.id,origin:'https://join.example.test',request:'d'.repeat(48),resend:false};
  const text=planner.gatewayBootstrap(v7,pub,enroll);
  assert.ok(text.includes('url="https://join.example.test/api/public/site-enrollment" http-method=post check-certificate=yes http-max-redirect-count=0'));
  assert.ok(text.includes('http-data=$hrBody output=user as-value'));
  assert.ok(text.includes('dst-port=8729'));
  assert.equal(text.split(enroll.request).length,2);
  assert.doesNotMatch(text,/private-key|password|0\.0\.0\.0|hotspot|pppoe|:parse|:execute|\/import|\/nat|\/radius|http:\/\//i);
  const retry=planner.gatewayBootstrap(v7,pub,{...enroll,resend:true});
  assert.match(retry,/Review site peer/);
  assert.doesNotMatch(retry,/\/(?:add|remove|enable|set)\b/);
  for(const origin of ['http://join.example.test','https://join.example.test?a','https://127.0.0.1','https://a.b/c',
    'https://join.example.test"','https://a.local','https://user@join.example.test','https://host.test\n']){
    assert.throws(()=>planner.gatewayBootstrap(v7,pub,{...enroll,origin}),/INVALID_ENROLLMENT/);
  }
  for(const fields of [{existingPeer:true},{kind:'relay'},{apiPort:8728}]){
    assert.throws(()=>planner.gatewayBootstrap({...v7,...fields},pub,enroll),/INVALID_ENROLLMENT/);
  }
});

test('API-SSL verifies the certificate even without a direct WireGuard key on a relay',async()=>{
  const clients=[];
  const settings=load('server/services/router-settings',{
    'node-routeros':{RouterOSAPI:class{
      constructor(opts){clients.push(opts);}
      on(){}
      async connect(){throw Error('untrusted');}
      async close(){}
    }},
    '@/server/crypto/secret-vault':{decryptSecretSafe:s=>s},
  });
  const input={ipAddress:site.tunnelIp,port:8729,username:'fixture',password:'synthetic'};
  assert.equal(await settings.verifyRouterApi(input),false);
  assert.equal(await settings.verifyRouterApi(input,peer),false);
  assert.equal(clients.length,2);
  assert.ok(clients.every(opts=>opts.tls.rejectUnauthorized));
});

test('gateway freshness expires with the oldest handshake, even just after a login',()=>{
  const now=Date.now();
  const evidence={status:'connected',lastHandshakeAgeSec:170,lastVerifiedAt:new Date(now-10000),
    lastApiReachable:true,lastReturnRouteOk:true};
  assert.equal(registry.freshManagement(evidence,now),true);
  assert.equal(registry.freshManagement(evidence,now+1),false);
  for(const change of [{lastHandshakeAgeSec:null},{lastHandshakeAgeSec:-1},{lastHandshakeAgeSec:1.25},
    {lastVerifiedAt:null},{lastVerifiedAt:new Date(now+1)},{lastApiReachable:false},{lastReturnRouteOk:false},
    {status:'radius_pending'},{status:'suspended'}]){
    assert.equal(registry.freshManagement({...evidence,...change},now),false);
  }
});

test('central and site proof require matching ownership and cannot authorize changes to adopted peers',async()=>{
  const good={ok:true,ready:true,adopted:false,routes:true,firewall:true,pending:false,age:180,dellAge:0};
  let response=good;
  const {command}=load('server/services/network/gateway-registry',{
    '@/server/db/client':{},'./remote-site-planner':planner,
    './remote-site-helper':{invokeRemoteSiteHelper:async()=>response},
  });
  assert.equal((await command(g,'inspect',site)).ready,true);
  for(const change of [{dellAge:181},{age:181},{dellAge:undefined},{age:-1},{age:'8'},{dellAge:null},
    {pending:true},{pending:undefined},{adopted:true},{firewall:false},{routes:false},{ready:false}]){
    response={...good,...change};
    assert.equal((await command(g,'inspect',site)).ready,false,JSON.stringify(change));
  }
  const peer={...site,existingPeer:true};
  response={...good,adopted:true,firewall:false,ready:false};
  assert.equal((await command(g,'preview',peer)).readOnlyPath,false);
  assert.equal((await command(g,'inspect',peer)).readOnlyPath,true);
  assert.equal((await command(g,'inspect',peer)).ready,false);
  response={...response,adopted:false};
  assert.equal((await command(g,'inspect',peer)).readOnlyPath,false);
});

test('API-SSL checks trust, private endpoint identity and the enrolled peer using the installed driver',async t=>{
  // Loopback only. Substitute the ephemeral port and lab CA, leaving verification enabled.
  const {createServer}=await import('node:tls');
  const {execFileSync}=await import('node:child_process');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {RouterOSAPI}=require('node-routeros');
  const dir=mkdtempSync(join(tmpdir(),'hr-api-tls-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function endpoint(ip){
    execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes',
      '-days','1','-subj','/CN=fixture','-addext','subjectAltName=IP:'+ip,
      '-keyout','lab.key','-out','lab.crt'],{cwd:dir,stdio:'ignore',timeout:10000});
    return {cert:readFileSync(join(dir,'lab.crt')),key:readFileSync(join(dir,'lab.key'))};
  }
  const correct=endpoint('127.0.0.1'),mismatch=endpoint('127.0.0.2');
  const commands=[];
  let destination=false;
  const server=createServer(correct,socket=>{
    let input=Buffer.alloc(0),words=[];
    socket.on('data',chunk=>{
      input=Buffer.concat([input,chunk]);
      while(input.length && input.length>input[0]){
        const n=input[0];
        assert.ok(n<128,'short ASCII fixture words only');
        if(n)words.push(input.subarray(1,n+1).toString());
        input=input.subarray(n+1);
        if(n)continue;
        const command=words[0],tag=words.find(w=>w.startsWith('.tag='));
        const args=words.slice(1).filter(w=>w!==tag);
        words=[];
        commands.push(command);
        const reply=(type,...fields)=>Buffer.concat([
          ...[type,tag,...fields].map(w=>Buffer.concat([Buffer.of(w.length),Buffer.from(w)])),Buffer.of(0)]);
        const done=reply('!done');
        if(command==='/login')socket.write(done);
        else if(command==='/system/identity/print')socket.write(Buffer.concat([reply('!re','=name=lab'),done]));
        else if(command==='/interface/wireguard/print')socket.write(Buffer.concat([reply('!re','=public-key='+peer,'=disabled=false'),done]));
        else if(command==='/radius/print'){
          assert.doesNotMatch(args.join(','),/secret/);
          const row=reply('!re','=.id=*1','=address='+site.dellTunnelIp,'=src-address=127.0.0.1',
            '=service=hotspot','=authentication-port=1812','=accounting-port=1813',
            '=comment=hr-managed-'+site.id,'=disabled=false');
          socket.write(Buffer.concat([destination?row:reply('!empty'),done]));
        }else if(command==='/radius/add'){
          assert.equal(destination,false);
          assert.ok(args.includes('=src-address=127.0.0.1') && args.includes('=address='+site.dellTunnelIp));
          assert.ok(args.includes('=service=hotspot') && args.includes('=comment=hr-managed-'+site.id));
          destination=true;
          socket.write(done);
        }else if(command==='/radius/remove'){
          assert.deepEqual(args,['=.id=*1']);
          destination=false;
          socket.write(done);
        }else assert.fail('unexpected device operation');
      }
    });
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  let trust=false;
  class Fixture extends RouterOSAPI{
    constructor(options){
      assert.equal(options.port,8729);
      assert.equal(options.tls.rejectUnauthorized,true);
      super({...options,port:server.address().port,tls:{...options.tls,...(trust&&{ca:[correct.cert,mismatch.cert]})}});
    }
  }
  const {verifyRouterApi}=load('server/services/router-settings',{
    'node-routeros':{RouterOSAPI:Fixture},'@/server/crypto/secret-vault':{decryptSecretSafe:v=>v},
  });
  const account={ipAddress:'127.0.0.1',port:8729,username:'lab',password:'synthetic'};
  assert.equal(await verifyRouterApi(account,peer),false);
  trust=true;
  server.setSecureContext(mismatch);
  assert.equal(await verifyRouterApi(account,peer),false);
  assert.deepEqual(commands,[],'login must wait for certificate trust and endpoint validation');
  server.setSecureContext(correct);
  assert.equal(await verifyRouterApi(account,pub),false);
  assert.equal(await verifyRouterApi(account,peer),true);
  const read=['/login','/system/identity/print','/interface/wireguard/print'];
  assert.deepEqual(commands,[...read,...read]);

  // Exercise the full destination operation over TLS, including empty results
  // and idempotent retries, without contacting an actual router.
  const {provisionDestination}=load('server/services/mikrotik/gateway-radius',{
    'node-routeros':{RouterOSAPI:Fixture},'@/server/crypto/secret-vault':{decryptSecret:v=>v},
  });
  const device={...account,id:'lab',nasname:account.ipAddress,isActive:true,authMode:'radius',ports:1812,secret:'x'.repeat(32)};
  const binding={...site,routerId:device.id,nasSourceIp:device.nasname,apiPort:account.port};
  const apply=(remove=false,key=peer)=>provisionDestination({...binding,wgPublicKey:key},device,'hotspot',remove);
  commands.length=0;
  server.setSecureContext(mismatch);
  await assert.rejects(apply(),/RADIUS_UNCONFIRMED/);
  assert.deepEqual(commands,[]);
  server.setSecureContext(correct);
  await assert.rejects(apply(false,pub),/RADIUS_UNCONFIRMED/);
  assert.deepEqual(commands,['/login','/interface/wireguard/print']);
  await apply();
  await apply();
  assert.equal(destination,true);
  await apply(true);
  await apply(true);
  assert.equal(destination,false);
  assert.deepEqual(commands.filter(c=>c==='/radius/add'||c==='/radius/remove'),['/radius/add','/radius/remove']);
});

test('direct TLS preview, fresh authorization, apply, idempotent keep, conflict and guarded rollback',async()=>{
 const calls=[]; let entries=[],identity='fixture',closed=0;
 class Device{
  constructor(o){assert.equal(o.tls.rejectUnauthorized,true);assert.equal(o.port,8729)}
  on(){} async connect(){} async close(){closed++}
  async write(path,args){
   if(path==='/system/identity/print')return [{name:identity}];
   if(path==='/radius/print'){assert.doesNotMatch(args.join(),/secret/);return entries}
   calls.push(path);
   if(path==='/radius/add'){
    const row=Object.fromEntries(args.filter(a=>!a.startsWith('=secret=')).map(a=>a.slice(1).split('=')));
    entries=[{...row,'.id':'*A',disabled:'false'}];
   }else if(path==='/radius/remove')entries=[];
   else assert.fail('unapproved operation');
   return [];
  }
 }
 const deps={'node-routeros':{RouterOSAPI:Device},'@/server/crypto/secret-vault':{decryptSecret:()=> 'x'.repeat(40)}};
 deps['./gateway-radius']=load('server/services/mikrotik/gateway-radius',deps);
 const {provisionDirect}=load('server/services/mikrotik/direct-provision',deps);
 const device={id:'router',port:8729,ports:1822,username:'fixture',password:'sealed',secret:'sealed',isActive:true,
  updatedAt:new Date(),authMode:'radius',nasname:'192.168.55.2',ipAddress:'192.168.55.3',
  connection:{managed:true,source:'192.168.55.2',serverIp:'192.168.55.1',accountingPort:1823,service:'both',syncedAt:new Date(),revision:1}};
 const run=(mode,snapshot=null,authorize=async()=>{})=>provisionDirect(device,mode,snapshot,authorize);
 const empty=await run('preview');
 assert.equal(empty.entry,null);
 let checks=0;
 await assert.rejects(run('apply',empty,async()=>{if(++checks===2)throw Error('revoked')}),/revoked/);
 assert.equal(calls.length,0);
 const applied=await run('apply',empty);
 assert.equal(applied.entry,'*A');
 assert.equal(entries[0]['accounting-port'],'1823');
 assert.ok(!JSON.stringify(applied).includes('x'.repeat(40)));
 assert.deepEqual(await run('preview'),applied);
 await assert.rejects(run('apply',empty),/CHANGED/);
 identity='another';
 await assert.rejects(run('rollback',applied),/CHANGED/);
 identity='fixture';
 entries[0]['.id']='*B';
 await assert.rejects(run('rollback',applied),/CHANGED/);
 entries[0]['.id']='*A';
 await run('rollback',applied);
 assert.equal(entries.length,0);
 assert.deepEqual(calls,['/radius/add','/radius/remove']);
 assert.equal(closed,8);
});

test('field capture is read only through its fixed, protected file without following links or growing files', async () => {
  const descriptor = {uid:0, mode:0o640, nlink:1, size:2, dev:11, ino:5, ctimeMs:5, isFile:()=>true}
  const folder = {uid:0, mode:0o750, isDirectory:()=>true}
  let opened = descriptor, closed = 0, reads = 0
  const expected = '/etc/hadramout-cloud/'+site.id+'.json'
  const {constants} = require('node:fs')
  const {readFieldEvidence} = load('server/network/cloud-path-evidence',{
    'node:fs':{constants},
    'node:fs/promises':{
      lstat:async path=>path==='/etc/hadramout-cloud'?folder:descriptor,
      open:async (path,flags)=>{
        assert.equal(path,expected)
        assert.ok(flags&constants.O_NOFOLLOW)
        return {
          stat:async()=>opened,
          read:async(bytes,n)=>{
            assert.equal(bytes.length,2)
            reads++
            bytes.write('{}'[n],n)
            return {bytesRead:1}
          },
          close:async()=>{closed++},
        }
      },
    },
  })
  await assert.rejects(readFieldEvidence('../anything'))
  assert.deepEqual(await readFieldEvidence(site.id),{})
  assert.equal(closed,1)
  for(const change of [{uid:1000},{mode:0o666},{size:8*1024*1024+1},{nlink:2},{isFile:()=>false}]){
    const saved={...descriptor}
    Object.assign(descriptor,change)
    await assert.rejects(readFieldEvidence(site.id))
    Object.assign(descriptor,saved)
  }
  opened={...descriptor,ino:6}
  await assert.rejects(readFieldEvidence(site.id))
  assert.equal(closed,2)
  assert.equal(reads,2)
})

test('dashboard scopes field advice to both gateway checks, current registration and verified accounting',async()=>{
  const now = Date.now(), revision = new Date(now-10000)
  const alternate = {...g,id:'gw_'+'e'.repeat(24),public:peer,hub:'10.80.1.1',dell:'10.80.1.2',
    host:'8.8.8.8',iface:'hralt',name:'البديلة'}
  const current={...site,updatedAt:revision,radiusEnabled:true,dellApplied:true,lastRadiusValidated:true,
    lastVerifiedAt:new Date(now-1000),lastHandshakeAgeSec:3,lastApiReachable:true,lastReturnRouteOk:true,
    status:'connected',router:{isActive:true,ipAddress:site.nasSourceIp,nasname:site.nasSourceIp,
      updatedAt:revision,authMode:'radius',port:site.apiPort}}
  let health=true, fileReads=0
  const last = {action:'GATEWAY_MEASURE',status:'success',
    metadata:JSON.stringify({source:'agent-v1',at:now,outcome:'reply',checkedThrough:now+90000})}
  const db={
    activityLog:{create:async()=>({id:'audit'}),update:async()=>{},findMany:async()=>[],findFirst:async opts=>{
      assert.equal(opts.where.description,alternate.id)
      return last
    }},
    $queryRaw:async()=>[],remoteSite:{findUnique:async()=>current},company:{findMany:async()=>[{id:'org'}]},
    appFlag:{findUnique:async()=>null},
  }
  const path=(gateway,ms)=>{
    const rows=Array.from({length:24},(_,i)=>({at:now-i*3600000,outcome:'reply',ms,sent:1,lost:0}))
    return {workload:'test',auth:rows,accounting:rows,proof:{
      tenant:'org',gateway,nas:site.nasSourceIp,site:site.id,observedAt:now,passedSince:now-86400000,
      secure:true,authentication:true,accounting:true,disconnect:true,identity:true,sessions:true,
      routes:true,isolation:true,wanUnchanged:true,compatible:true,
    }}
  }
  const evidence={source:'field-v1',days:1,interval:3600000,now,minimumGainMs:10,lastSwitch:0,
    primary:path(g.id,125),secondary:path(alternate.id,97),unrelated:'NEVER_ECHO'}
  const api=load('app/api/network/gateways/route',{
    'next/server':{NextResponse:Response},'@/server/db/client':{prisma:db},
    '@/server/middleware/api-auth':{requirePermission:async p=>({authorized:p==='routers.manage',userId:'admin',
      session:{user:{email:'test'}}})},
    '@/server/middleware/operation-access':{requireGlobalOperation:p=>p},
    '@/server/middleware/rate-limit':{rateLimit:async()=>false},
    '@/lib/parse-body':{parseBody:async(req,schema)=>{
      const parsed=schema.safeParse(await req.json())
      return parsed.success?{data:parsed.data}:{error:Response.json({},{status:400})}
    }},
    '@/server/cache/redis':{},'@/server/crypto/secret-vault':{},'@/server/services/network/remote-site-planner':planner,
    '@/server/network/cloud-path-evidence':{
      ...require('../src/server/network/cloud-path-evidence.ts'),
      readFieldEvidence:async id=>{fileReads++;assert.equal(id,site.id);return evidence},
    },
    '@/server/network/cloud-performance':require('../src/server/network/cloud-performance.ts'),
    '@/server/services/network/site-prefix':require('../src/server/services/network/site-prefix.ts'),
    '@/server/services/network/site-enrollment':{enrollmentCommand:require('zod').z.never()},
    '@/server/services/network/gateway-registry':{...registry,gateways:async()=>[g,alternate],exclusive:async(id,f)=>f(),
      command:async (host,op)=>{
        assert.equal(op,'health')
        assert.equal(host.id,g.id)
        return {age:health?1:181,dellAge:1,version:'1.1.1',dellVersion:'1.1.1',
          recoverySupported:true,recovery:0,dellRecovery:0}
      }},
  })
  const origin=new URL(process.env.NEXTAUTH_URL||'https://panel.test').origin
  const target={siteId:site.id,revision:revision.toISOString(),routerRevision:revision.toISOString()}
  const measure=async (extra={})=>api.POST(new Request(origin+'/api/network/gateways',{method:'POST',headers:{origin},
    body:JSON.stringify({action:'measure',id:g.id,target,authorized:true,...extra})}))
  const compare=async (extra={})=>(await (await measure(extra)).json()).measurement.comparison
  assert.equal((await measure({proof:evidence})).status,400)
  assert.equal(await compare({target:undefined}),undefined)
  assert.equal((await compare({target:{...target,routerRevision:null}})).decision,'insufficient')
  health=false
  assert.equal((await compare()).decision,'insufficient')
  health=true
  current.lastRadiusValidated=false
  assert.equal((await compare()).decision,'insufficient')
  assert.equal(fileReads,0)
  current.lastRadiusValidated=true
  const report=await compare()
  assert.equal(report.decision,'review')
  assert.equal(report.expires,now+90000)
  assert.equal(report.secondary,alternate.name)
  assert.doesNotMatch(JSON.stringify(report),/NEVER_ECHO|org|proof|session|tenant/)
  last.status='warning'
  assert.equal((await compare()).decision,'insufficient')
  last.status='success'
  last.metadata=JSON.stringify({outcome:'reply',source:'agent-v1',at:now,checkedThrough:now+86400000})
  assert.equal((await compare()).decision,'insufficient')
})
