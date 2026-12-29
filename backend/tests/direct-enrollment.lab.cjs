// Disposable MariaDB only. Real admin handlers, Prisma, ownership, NAS identity and script generation.
// Replace authenticated principal, kernel route probe, system reload and cache at their process boundaries.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const url=new URL(process.env.DATABASE_URL);
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'33953');
assert.equal(url.pathname,'/phase_radsql');
assert.equal(url.username,'fixture');
process.env.SECRETS_ENCRYPTION_KEY=randomUUID();
process.env.RADIUSPLUS_DEPLOYMENT_MODE='local';
const {prisma}=require('@/server/db/client');
const scoped=(path,values)=>{
  const filename=require.resolve(path);
  require.cache[filename]={filename,id:filename,exports:values,loaded:true};
};
const user={id:'lab',role:'SUPER_ADMIN'};
const principal={userId:user.id,session:{user},authorized:true};
let syncCount=0;
scoped('@/server/middleware/api-auth',{requirePermission:async()=>principal});
scoped('@/server/auth/resolve-operator-scope',{resolveSessionOperatorScope:async()=>({
  userId:user.id,role:user.role,isGlobal:true,isDenied:false,allowedRouterIds:null,
})});
scoped('@/server/cache/redis',{invalidateKey:async()=>{},CACHE_KEYS:{routers:'routers'}});
scoped('@/server/services/activity-log.service',{logActivity:async()=>{}});
scoped('@/server/services/radius/freeradius.service',{reloadFreeRadius:async()=>{syncCount++}});
const direct=require('@/server/services/network/direct-radius');
scoped('@/server/services/network/direct-radius',{...direct,
  pathIssue:(cfg,ip,nas,coa)=>direct.pathIssue(cfg,ip,nas,coa,
    [{dev:'lan',address:'192.168.99.3',mask:'255.255.255.0'}],async dst=>({dst,dev:'lan'}))});
const add=require('@/app/api/network/routers/route');
const setup=require('@/app/api/network/routers/[id]/setup-radius/route');
const {subscriberRouterEvidence}=require('@/server/services/radius/access-policy');
const {decryptSecret}=require('@/server/crypto/secret-vault');
const req=body=>({json:async()=>body});
test('direct LAN enrollment through SQL, source isolation, conflict, rotation and redacted scripts',async t=>{
  t.after(()=>prisma.$disconnect());
  assert.equal(await prisma.routerConnection.count(),0);
  const body={name:'lab-direct',ipAddress:'192.168.99.4',nasIpAddress:'192.168.99.5',secret:randomUUID(),
    connection:{method:'LAN_DIRECT',serverIp:'192.168.99.3',service:'both',backupIp:'192.168.99.8',sharedBackupConfirmed:true}};
  const result=await add.POST(req(body));
  assert.equal(result.status,200);
  const payload=await result.json();
  assert.equal(JSON.stringify(payload).includes(body.secret),false);
  const {id}=payload.router;
  const load=()=>prisma.router.findUniqueOrThrow({where:{id},include:{connection:true}});
  const row=await load();
  assert.ok(row.connection.syncedAt);
  assert.equal(row.username,null);
  assert.equal(row.vpnClientId,null);
  assert.equal(row.password,null);
  assert.ok(row.secret.startsWith('enc:v1:')&&decryptSecret(row.secret)===body.secret);
  assert.deepEqual((await subscriberRouterEvidence(prisma,[row])).get(id).addresses,[body.nasIpAddress]);
  assert.equal((await add.POST(req(body))).status,409);
  assert.equal((await add.POST(req({...body,name:'other',ipAddress:'192.168.99.6',nasIpAddress:'192.168.99.7'}))).status,409);
  assert.equal(syncCount,1);
  assert.equal(await prisma.routerConnection.count(),1);
  for(const params of [{service:'hotspot',server:'lab',profile:'only-lab'},{service:'ppp',confirmPpp:true}]){
    const response=await setup.POST(req(params),{params:Promise.resolve({id})});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.config.nasSrcAddress,body.nasIpAddress);
    assert.equal(data.config.radiusServer,body.connection.serverIp);
    assert.equal(data.config.backupServer,body.connection.backupIp);
    assert.equal(JSON.stringify(data).includes(body.secret),false);
    assert.equal((data.script.match(/\/radius add /g)||[]).length,2);
    assert.match(data.script,/:local hrSecret ""/);
    assert.doesNotMatch(data.script,/\/ip (firewall|route)|\/interface/);
  }
  const secret=randomUUID();
  const rotate=await add.PUT(req({id,secret}));
  assert.equal(rotate.status,200);
  assert.equal(JSON.stringify(await rotate.json()).includes(secret),false);
  const changed=await load();
  assert.ok(changed.connection.syncedAt&&changed.connection.revision===2);
  assert.ok(decryptSecret(changed.secret)===secret);
  assert.equal(syncCount,2);
});
