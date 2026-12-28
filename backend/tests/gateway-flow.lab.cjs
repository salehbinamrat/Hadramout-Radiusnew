// Only for a fresh, migrated loopback lab. Prisma/transactions are real; host and router I/O are deterministic fixtures.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomBytes}=require('node:crypto');
const url=new URL(process.env.DATABASE_URL);
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/phase_radsql');
process.env.NEXTAUTH_URL='https://panel.test';
process.env.NEXTAUTH_SECRET=randomBytes(32).toString('hex');
process.env.HR_GATEWAY_ENROLLMENT_ORIGIN='https://onboard.example.test';
process.env.SECRETS_ENCRYPTION_KEY=randomBytes(32).toString('hex');
const {prisma}=require('@/server/db/client');
const principal={userId:'owner',session:{user:{email:'owner@example.test',id:'owner'}},authorized:true};
const scoped=(path,values)=>{
  const filename=require.resolve(path);
  require.cache[filename]={filename,id:filename,exports:values,loaded:true};
};
let healthy=false;
let failSync=false;
let probes=0;
let calls=0;
let throttled=false;
scoped('@/server/middleware/api-auth',{requirePermission:async()=>principal});
scoped('@/server/middleware/operation-access',{requireGlobalOperation:async p=>p});
scoped('@/server/middleware/rate-limit',{RateLimitPresets:{strict:{}},rateLimit:async()=>throttled});
scoped('@/server/cache/redis',{invalidateKey:async()=>{},CACHE_KEYS:{routers:'routers'}});
scoped('@/server/services/activity-log.service',{logActivity:async()=>{}});
scoped('@/server/services/radius/freeradius.service',{reloadFreeRadius:async()=>{if(failSync)throw Error('offline');}});
scoped('@/server/services/router-settings',{verifyRouterApi:async()=>{probes++;return true;}});
scoped('@/server/services/network/remote-site-helper',{
  isRemoteSiteHelperInstalled:()=>true,
  invokeRemoteSiteHelper:async p=>{
    calls++;
    assert.equal(p.action,'gateway');
    return {ok:true,version:'1.0.0',ready:healthy,age:healthy?1:600,routes:true,firewall:true,token:'not-for-client'};
  },
});
const api=require('@/app/api/network/gateways/route');
const receiver=require('@/app/api/public/site-enrollment/route');
const sites=require('@/app/api/network/remote-sites/route');
const selected=require('@/app/api/network/remote-sites/[id]/route');
const verification=require('@/app/api/network/remote-sites/[id]/verify/route');
function req(body,method='POST'){
  return new Request('https://panel.test/api/network/gateways',{method,headers:{origin:'https://panel.test'},body:JSON.stringify(body)});
}
const check=async(p,code=200)=>{
  const response=await p;
  const content=await response.json();
  assert.doesNotMatch(JSON.stringify(content),/not-for-client|synth-password|secret"|password"|token"/);
  assert.equal(response.status,code,content.error||'unexpected response');
  return content;
};
test('hybrid registry and remote-site lifecycle use real isolated MariaDB records',async()=>{
  assert.equal(await prisma.remoteSite.count(),0);
  const pub=()=>randomBytes(32).toString('base64');
  const owner=pub();
  const d={pin:randomBytes(32).toString('hex'),hub:'10.80.10.1',dell:'10.80.10.2',iface:'wg1',port:51820,public:owner};
  const pair={action:'pair',name:'بوابة محايدة',host:'8.8.4.4',iface:'hrwg',descriptor:Buffer.from(JSON.stringify(d)).toString('base64url'),authorized:true};
  const {id}=await check(api.POST(req(pair)));
  await check(api.POST(req(pair)),409);
  const input={gatewayId:id,name:'المكلا',slot:3,kind:'v7',tunnelIp:'10.80.10.3',hubPublicIp:pair.host,hubTunnelIp:d.hub,
    dellTunnelIp:d.dell,wgInterface:pair.iface,wgPort:d.port,apiPort:8729,apiUsername:'lab',apiPassword:'synth-password',routerOsVersion:'v7'};
  await check(sites.POST(req({...input,tunnelIp:'10.80.12.3'})),409);
  const {site}=await check(sites.POST(req(input)),201);
  const info=await check(api.GET());
  assert.ok(info.gateways[0].sites[0].bootstrap.includes(owner));
  assert.equal(site.status,'pending_bootstrap');
  assert.equal(site.router.authMode,'local');
  assert.notEqual((await prisma.router.findUnique({where:{id:site.routerId}})).password,input.apiPassword);
  const ctx={params:Promise.resolve({id:site.id})};
  const read=()=>prisma.remoteSite.findUniqueOrThrow({where:{id:site.id}});
  const post=async(action,other={},status=200)=>check(api.POST(req({id,siteId:site.id,revision:(await read()).updatedAt.toISOString(),
    action,authorized:true,...other})),status);
  const patch=(action,status)=>check(selected.PATCH(req({action,authorized:true},'PATCH'),ctx),status);
  await patch('apply_dell',409);
  const before=calls;
  const issue=(resend=false,status=200)=>post('issue',{resend},status);
  const join=async(ticket,key,options={})=>{
    const request=ticket.script.match(/[a-f0-9]{48}/)[0];
    const body=JSON.stringify({site:site.id,key,request,...options.extra});
    const response=await receiver.POST(new Request('https://onboard.example.test/api/public/site-enrollment',{
      method:'POST',headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(body)),
        'x-forwarded-proto':'https',host:'onboard.example.test',...options.headers},body,
    }));
    const value=await response.text();
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal(response.status,options.status||200);
    if(response.ok)assert.match(value,/^[A-F0-9]{12}$/);
    else assert.equal(value,'');
    return value;
  };
  const ticket=await issue();
  await issue(false,409);
  await post('edit',{key:pub()},409);
  const first=pub(),second=pub();
  assert.ok(ticket.script.includes('https://onboard.example.test/api/public/site-enrollment'));
  await join(ticket,first,{headers:{'x-forwarded-proto':'http'},status:404});
  await join(ticket,first,{headers:{host:'panel.test'},status:404});
  await join(ticket,first,{headers:{'content-length':'513'},status:400});
  await join(ticket,first,{extra:{nas:'10.80.10.4'},status:400});
  await join(ticket,first,{extra:{request:'0'.repeat(48)},status:404});
  await join(ticket,owner,{status:404});
  throttled=true;
  await join(ticket,first,{status:429});
  throttled=false;
  const cancelled=await join(ticket,first);
  await post('cancel',{generation:ticket.generation});
  await join(ticket,first,{status:404});
  const expired=await issue(true);
  assert.doesNotMatch(expired.script,/\/(?:add|remove|enable)\b/);
  await prisma.appFlag.update({where:{key:'links.join.'+site.id},data:{createdAt:new Date(Date.now()-610000)}});
  await join(expired,second,{status:404});
  const changed=await issue(true);
  await prisma.remoteSite.update({where:{id:site.id},data:{notes:'revised before approval'}});
  await join(changed,second,{status:404});
  const active=await issue(true);
  await post('cancel',{generation:ticket.generation},409);
  const [a,b]=await Promise.all([join(active,first),join(active,first)]);
  assert.equal(a,b);
  const code=await join(active,second);
  assert.notEqual(a,code);
  await join(active,pub());
  await join(active,pub(),{status:404});
  const listing=await check(api.GET());
  assert.equal(listing.gateways[0].sites[0].enrollment.pending.candidates,3);
  const serialized=JSON.stringify(listing);
  for(const item of [a,code,first,second,active.script.match(/[a-f0-9]{48}/)[0]])assert.ok(!serialized.includes(item));
  assert.equal((await read()).wgPublicKey,null);
  await post('approve',{generation:active.generation,code:cancelled},409);
  assert.equal(calls,before);
  const approveBody={id,authorized:true,action:'approve',siteId:site.id,revision:(await read()).updatedAt.toISOString(),
    generation:active.generation,code};
  const results=await Promise.all([api.POST(req(approveBody)),api.POST(req(approveBody))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await read()).wgPublicKey,second);
  assert.equal((await read()).dellApplied,false);
  assert.equal((await read()).radiusEnabled,false);
  assert.equal(calls,before);
  await join(active,first,{status:404});
  await issue(false,409);
  assert.equal(await prisma.appFlag.count({where:{key:{startsWith:'links.join.'}}}),0);
  assert.equal(await prisma.activityLog.count({where:{action:'GATEWAY_APPROVE',status:'success'}}),1);
  await post('apply',{},409);
  await post('preview');
  await post('apply');
  await post('apply',{},409);
  await post('edit',{key:pub()},409);
  const verify=()=>check(verification.POST(req({}),ctx));
  assert.equal((await verify()).checks.actuallyConnected,false);
  assert.equal(probes,0);
  await patch('enable_radius',409);
  healthy=true;
  assert.equal((await verify()).checks.actuallyConnected,true);
  assert.equal(probes,1);
  failSync=true;
  await patch('enable_radius',202);
  assert.equal((await read()).status,'radius_pending');
  await post('suspend',{},409);
  failSync=false;
  await patch('retry_radius',200);
  assert.equal((await read()).onboardingMode,id);
  assert.equal((await verify()).checks.radiusValidated,false);
  await patch('disable_radius',200);
  await post('suspend');
  await post('edit',{key:pub()});
  await post('preview');
  await post('apply');
  await post('revoke');
  await check(selected.DELETE(req({authorized:true},'DELETE'),ctx));
  await check(api.POST(req({id,action:'unpair',authorized:true})));
  assert.equal((await check(api.GET())).gateways.length,0);
  assert.equal(await prisma.remoteSite.count(),0);
  assert.equal((await prisma.router.findUniqueOrThrow({where:{id:site.routerId}})).authMode,'local');
  assert.equal(await prisma.appFlag.count({where:{key:{startsWith:'links.lock.'}}}),0);
  await prisma.$disconnect();
});
