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
scoped('@/server/middleware/rate-limit',{RateLimitPresets:{strict:{}},rateLimit:async()=>null});
const sites=require('@/app/api/network/remote-sites/route');
const add=require('@/app/api/network/routers/route');
const setup=require('@/app/api/network/routers/[id]/setup-radius/route');
const {subscriberRouterEvidence}=require('@/server/services/radius/access-policy');
const {decryptSecret}=require('@/server/crypto/secret-vault');
const req=body=>({json:async()=>body});
test('direct LAN enrollment through SQL, source isolation, conflict, rotation and redacted scripts',async t=>{
  t.after(()=>prisma.$disconnect());
  assert.equal(await prisma.routerConnection.count(),0);
  const body={name:'lab-direct',ipAddress:'192.168.99.4',nasIpAddress:'192.168.99.5',secret:randomUUID(),
    connection:{method:'LAN_DIRECT',version:'v6',serverIp:'192.168.99.3',service:'both',backupIp:'192.168.99.8',sharedBackupConfirmed:true}};
  const result=await add.POST(req(body));
  assert.equal(result.status,200);
  const payload=await result.json();
  assert.equal(JSON.stringify(payload).includes(body.secret),false);
  const {id}=payload.router;
  const load=()=>prisma.router.findUniqueOrThrow({where:{id},include:{connection:true}});
  const row=await load();
  assert.ok(row.connection.syncedAt);
  assert.equal(row.connection.version,'v6');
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
    assert.equal(data.scriptRos6,data.script);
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
  const other={...body,name:'lab-v7',ipAddress:'192.168.99.6',nasIpAddress:'192.168.99.7',secret:randomUUID(),
    connection:{...body.connection,version:'v7'}};
  const added=await add.POST(req(other));
  assert.equal(added.status,200);
  const otherId=(await added.json()).router.id;
  assert.notEqual(id,otherId);
  const router=await prisma.router.findUniqueOrThrow({where:{id:otherId},include:{connection:true}});
  assert.equal(router.connection.version,'v7');
  assert.equal(router.username,null);
  assert.equal(router.vpnClientId,null);
  const preview=await setup.POST(req({service:'hotspot',server:'lab',profile:'only-lab'}),{params:Promise.resolve({id:otherId})});
  assert.equal(preview.status,200);
  const script=await preview.json();
  assert.equal(script.scriptRos7,script.script);
  assert.ok(script.script.includes('src-address='+other.nasIpAddress));
  assert.ok(!script.script.includes('src-address='+body.nasIpAddress));
  assert.ok(!JSON.stringify(script).includes(other.secret));
  assert.equal(await prisma.routerConnection.count(),2);
  assert.equal((await load()).connection.version,'v6');

  await t.test('two remote RouterOS families coexist with local routers without authorizing an untested NAS',async()=>{
    const cloud={name:'lab-cloud-ppp',slot:3,kind:'v6_l2tp',routerOsVersion:'RouterOS v6.49.17 (long-term)',
      tunnelIp:'10.71.0.3',hubPublicIp:'1.1.1.1',hubTunnelIp:'10.71.0.1',awsOnly:true,nasKey:randomUUID()};
    assert.equal((await sites.POST(req(cloud))).status,409); // disabled deployment
    process.env.RADIUSPLUS_DEPLOYMENT_MODE='AWS_ONLY';
    try{
      const wireguard={...cloud,name:'lab-cloud-wg',slot:4,kind:'v7',routerOsVersion:'RouterOS v7.18.2 (stable)',
        tunnelIp:'10.71.0.4',nasKey:randomUUID()};
      assert.equal((await sites.POST(req({...cloud,existingPeer:true}))).status,400);
      assert.equal((await sites.POST(req({...wireguard,routerOsVersion:cloud.routerOsVersion}))).status,400);
      for(const input of [cloud,wireguard]){
        const saved=await sites.POST(req(input));
        assert.equal(saved.status,201);
        const {site}=await saved.json();
        assert.equal(site.routerOsVersion,input===cloud?'6.49.17':'7.18.2');
        assert.equal(site.onboardingMode,input===cloud?'aws_management_only':'aws_pinned_manual');
        assert.equal(site.radiusEnabled,false);
        assert.equal(site.nasSourceIp,input.tunnelIp);
        assert.equal(site.dellTunnelIp,input.hubTunnelIp);
        assert.ok(!JSON.stringify(site).includes(input.nasKey));
        assert.doesNotMatch(Object.values(site.snippets).join(' '),/Dell|firewall|0\.0\.0\.0\/0/i);
        const nas=await prisma.router.findUniqueOrThrow({where:{id:site.routerId}});
        assert.equal(nas.authMode,'local');
        assert.ok(nas.secret.startsWith('enc:v1:')&&decryptSecret(nas.secret)===input.nasKey);
        assert.ok([400,409].includes((await sites.POST(req(input))).status));
      }
      const inventory=await (await sites.GET()).json();
      assert.equal(inventory.sites.length,2);
      assert.ok(inventory.sites.every(s=>!('username' in s.router)&&!('secret' in s.router)));
      assert.equal(await prisma.routerConnection.count(),2);
      assert.equal((await load()).authMode,'radius');
      assert.equal(syncCount,3);
    }finally{process.env.RADIUSPLUS_DEPLOYMENT_MODE='local'}
  });

  await t.test('Plus local form uses the central NAS table alongside existing sites without a connection wizard',async lab=>{
    const {RouterOSAPI}=require('node-routeros');
    const commands=[];
    lab.mock.method(RouterOSAPI.prototype,'connect',async()=>{});
    lab.mock.method(RouterOSAPI.prototype,'write',async command=>{
      commands.push(command);
      return [{name:'local-lab'}];
    });
    lab.mock.method(RouterOSAPI.prototype,'close',async()=>{});
    process.env.RADIUS_SERVER_IP='192.168.99.3';
    const initialSync=syncCount;
    const key=randomUUID();
    const local={name:'Plus lab',type:'mikrotik',authMode:'radius',ipAddress:'192.168.100.1',
      username:'lab',password:randomUUID(),port:8728,secret:key};
    const response=await add.POST(req(local));
    assert.equal(response.status,200);
    const payload=await response.json();
    assert.ok(payload.apiVerified && !payload.radiusWarning);
    assert.ok(!JSON.stringify(payload).includes(key) && !JSON.stringify(payload).includes(local.password));
    const id=payload.router.id;
    const find=()=>prisma.router.findUniqueOrThrow({where:{id},include:{connection:true}});
    const stored=await find();
    assert.equal(stored.connection,null);
    assert.equal(stored.authMode,'radius');
    assert.equal(stored.nasname,local.ipAddress);
    assert.ok(stored.secret.startsWith('enc:v1:') && decryptSecret(stored.secret)===key);
    assert.equal((await add.POST(req({...local,ipAddress:'192.168.100.2'}))).status,409);
    assert.equal((await add.POST(req({...local,secret:randomUUID(),nasIpAddress:'192.168.100.3'}))).status,409);
    const requestScript=()=>setup.POST(req({service:'hotspot',server:'lab',profile:'profile'}),{params:Promise.resolve({id})});
    const template=await (await requestScript()).json();
    assert.equal(template.localUpdatedAt,payload.router.updatedAt);
    for(const source of [template.scriptRos6,template.scriptRos7]){
      assert.ok(!source.includes(key));
      assert.match(source,/address=192\.168\.99\.3 secret=\$hrSecret src-address=192\.168\.100\.1 /);
    }
    const before=commands.length;
    const edit=await add.PUT(req({id,nasIpAddress:'192.168.100.9',expectedUpdatedAt:payload.router.updatedAt}));
    assert.equal(edit.status,200);
    assert.equal(commands.length,before);
    const rotated=randomUUID();
    assert.equal((await add.PUT(req({id,secret:rotated}))).status,200);
    const after=await find();
    assert.equal(after.ipAddress,local.ipAddress);
    assert.equal(after.nasname,'192.168.100.9');
    assert.ok(after.secret.startsWith('enc:v1:') && decryptSecret(after.secret)===rotated);
    assert.notEqual((await (await requestScript()).json()).localUpdatedAt,template.localUpdatedAt);
    assert.ok(commands.length>0 && commands.every(command=>command==='/system/identity/print'));
    assert.equal(syncCount,initialSync+3);
    assert.equal(await prisma.routerConnection.count(),2);
    assert.equal((await load()).authMode,'radius');
  });
});
