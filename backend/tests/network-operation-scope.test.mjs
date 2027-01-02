import * as policy from '../src/lib/radius-security-policy.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = file => readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8');
const compiled = new Map();
function moduleFrom(file, deps) {
  if (!compiled.has(file)) {
    const output = ts.transpileModule(source(file), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    compiled.set(file, new Function('exports', 'require', output));
  }
  const exports = {};
  compiled.get(file)(exports, key => {
    if (Object.hasOwn(deps, key)) return deps[key];
    if (key === '@/server/services/mikrotik/transport') return require('../src/server/services/mikrotik/transport.ts');
    if (key === '@/server/network/radius-endpoint') return require('../src/server/network/radius-endpoint.ts');
    if (key === '@/server/services/network/nas-secret') return require('../src/server/services/network/nas-secret.ts');
    if (key === '@/server/services/network/site-prefix') return require('../src/server/services/network/site-prefix.ts');
    if (key === '@/lib/radius-security-policy') return policy;
    if (['node:net','date-fns-tz','util','crypto','stream','stream/promises','path'].includes(key)) return require(key);
    if (key.startsWith('@/') || ['nanoid','fs'].includes(key)) return {};
    throw new Error('Unexpected dependency ' + key);
  });
  return exports;
}

function fixture() {
  const actor = { id: 'staff', isActive: true, role: 'TECHNICIAN', collectorRouterIds: ['west'] };
  const events = [];
  const session = { user: { id: actor.id, role: actor.role } };
  let permission = true;
  const deps = {
    'next/server': { NextResponse: Response },
    '@/server/middleware/api-auth': { requirePermission: async () => permission ?
      { authorized: true, userId: 'staff', session } :
      { authorized: false, response: Response.json({}, { status: 401 }) } },
    '@/server/db/client': { prisma: {
      adminUser: { findUnique: async () => actor },
      router: { findUnique: async ({where}) => { events.push(where); return null; } },
      networkServer: { findMany: async () => { events.push('inventory'); return []; } },
      networkOLTRouter: {
        findMany: async ({where}) => { events.push(where); return []; },
        delete: async ({where}) => { events.push(where); return {}; },
        update: async ({where}) => { events.push(where); return { olt: {} }; },
      },
      splice_points: { findUnique: async () => { events.push('splice'); return null; } },
      vpnServer: { findMany: async () => { events.push('vpn'); return []; } },
      radcheck: { findMany: async () => { events.push('radius'); return []; }, count: async () => 0 },
    } },
    '@/server/network/vpn-directory': { localIds: [] },
    '@/server/network/tunnel-status': {}, '@/server/network/tunnel-settings': {},
    '@/server/crypto/secret-vault': {}, '@/server/services/isolation.service': {},
    'fs/promises': { readFile: async () => { events.push('file'); return '{}'; } },
    child_process: { exec() { throw Error('no host commands'); }, execFile() { throw Error('no host commands'); } },
    'node-routeros': {}, os: {},
  };
  const scope = moduleFrom('server/auth/tenant-scope', deps);
  deps['./tenant-scope'] = deps['@/server/auth/tenant-scope'] = scope;
  deps['@/server/auth/resolve-operator-scope'] = moduleFrom('server/auth/resolve-operator-scope', deps);
  deps['@/server/middleware/operation-access'] = moduleFrom('server/middleware/operation-access', deps);
  const route = path => moduleFrom('app/api/' + path + '/route', deps);
  const request = { url: 'http://localhost/?connectionId=link', nextUrl: new URL('http://localhost/'),
    json: async () => { events.push('body'); return {connectionId:'link',action:'invalid'}; } };
  return { actor, session, events, request, route, deps, deny() { permission = false; } };
}
const target = id => ({params: Promise.resolve({id})});

test('a delegated permission and stale role do not grant machine-wide reads or writes', async () => {
  const f = fixture();
  f.session.user.role = 'SUPER_ADMIN';
  for (const [path, method] of [
    ['network/vps-l2tp-info','GET'], ['network/vpn-server','GET'], ['network/servers','GET'],
    ['admin/cloudflare-tunnel','POST'], ['freeradius/radcheck','GET'], ['network/routers/test-gateway','POST'],
  ]) {
    const run = f.route(path)[method];
    assert.equal((await run(f.request)).status,403,path);
  }
  assert.deepEqual(f.events,[]);
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const get = f.route('network/servers').GET;
  assert.equal((await get()).status,200);
  f.actor.isActive = false;
  assert.equal((await get()).status,403);
  f.actor.isActive = true;
  f.session.user.id = 'different';
  assert.equal((await get()).status,403);
  f.deny();
  assert.equal((await get()).status,401);
  assert.deepEqual(f.events,['inventory']);
});

test('router endpoints respect current scope before querying the device or reading a body', async () => {
  const f = fixture();
  for (const [path, method] of [['interfaces','GET'],['setup-radius','POST'],['setup-isolir','POST'],
    ['detect-public-ip','POST'],['uplinks','GET'],['uplinks','POST'],['uplinks','PUT'],['uplinks','DELETE']]) {
    const run = f.route('network/routers/[id]/' + path)[method];
    assert.equal((await run(f.request,target('east'))).status,403,path);
  }
  assert.deepEqual(f.events,[]);
  const get = f.route('network/routers/[id]/uplinks').GET;
  assert.equal((await get(f.request,target('west'))).status,200);
  f.actor.collectorRouterIds = ['east'];
  assert.equal((await get(f.request,target('west'))).status,403);
  assert.deepEqual(f.events,[{routerId:'west'}]);
});

test('uplink edits cannot use a connection ID from another router', async () => {
  const f = fixture();
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const uplinks = f.route('network/routers/[id]/uplinks');
  for (const run of [uplinks.PUT, uplinks.DELETE]) {
    assert.equal((await run(f.request,target('west'))).status,200);
    assert.deepEqual(f.events.at(-1),{id:'link',routerId:'west'});
  }
});

test('retired splice detail and deletion never access persisted records', async () => {
  const f = fixture();
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const route = f.route('network/splices/[id]');
  for (const run of [route.GET, route.DELETE]) {
    assert.equal((await run(f.request,target('retired'))).status,410);
  }
  assert.deepEqual(f.events,[]);
});

// Keep a separate list of expected operations. Loading these handlers uses only
// the in-memory authorization record. No network, file store or command is available.
const machineOperations = {
  'pppoe/areas': 'POST PUT DELETE',
  'admin/cloudflare-tunnel': 'GET POST',
  'admin/ippool/[...path]': 'GET POST PUT DELETE',
  'admin/ippool': 'POST DELETE',
  'admin/system/freeradius-backup/download': 'GET',
  'admin/system/freeradius-backup/restore': 'POST',
  'admin/system/freeradius-backup': 'GET POST',
  'backup/create': 'POST',
  'backup/delete/[id]': 'DELETE',
  'backup/download/[id]': 'GET',
  'backup/health': 'GET',
  'backup/history': 'GET',
  'backup/restore': 'POST',
  'backup': 'GET POST',
  'backup/telegram/settings': 'GET PUT',
  'backup/telegram/test': 'POST',
  'freeradius/cleanup-stale': 'POST',
  'freeradius/config/list': 'GET',
  'freeradius/config/read': 'POST',
  'freeradius/config/save': 'POST',
  'freeradius/logs': 'GET',
  'freeradius/radcheck': 'GET POST DELETE',
  'freeradius/radtest': 'POST',
  'freeradius/restart': 'POST',
  'freeradius/start': 'POST',
  'freeradius/status': 'GET',
  'freeradius/stop': 'POST',
  'network/auto-connect': 'POST',
  'network/connections': 'DELETE',
  'network/customers/assign': 'GET POST PUT DELETE',
  'network/impact': 'GET',
  'network/nodes/[id]': 'GET PUT DELETE',
  'network/nodes': 'POST',
  'network/quality': 'GET',
  'network/routers/[id]/uplinks': 'POST PUT DELETE',
  'network/routers/test': 'POST',
  'network/routers/test-gateway': 'POST',
  'network/servers': 'GET POST PUT DELETE',
  'network/trace': 'GET',
  'network/vpn-client': 'GET POST PATCH PUT DELETE',
  'network/vpn-routing': 'POST',
  'network/vpn-server/l2tp-control': 'POST',
  'network/vpn-server/pptp-control': 'POST',
  'network/vpn-server': 'GET POST PUT DELETE',
  'network/vpn-server/setup': 'POST',
  'network/vpn-server/sstp-control': 'POST',
  'network/vpn-server/test': 'POST',
  'network/vps-info': 'GET',
  'network/vps-l2tp-info': 'GET',
  'network/vps-l2tp-peer': 'GET POST PATCH',
  'network/vps-wg-peer': 'GET POST PATCH',
  'system/radius': 'GET POST',
};

test('all unscoped network and host operations reject a live branch technician, even with delegated permissions', async () => {
  const f = fixture();
  for (const [path, methods] of Object.entries(machineOperations)) {
    const route = f.route(path);
    for (const method of methods.split(' ')) {
      const response = await route[method](f.request,target('west'));
      assert.equal(response.status,403,method + ' ' + path);
      assert.equal(response.headers.get('cache-control'),'private, no-store',path);
      assert.deepEqual(f.events,[],path);
    }
  }
});

test('a device connection failure closes the client without exposing driver errors', async () => {
  const f = fixture();
  const sentinel = 'fixture-unexpected-detail';
  f.deps['@/server/db/client'].prisma.router.findUnique = async () => ({ id: 'west', isActive: true });
  f.deps['@/server/crypto/secret-vault'].decryptSecretSafe = () => '';
  f.deps['node-routeros'].RouterOSAPI = class {
    async connect() { throw new Error(sentinel); }
    async close() { f.events.push('closed'); }
  };
  for (const [path, method] of [['interfaces','GET'],['detect-public-ip','POST']]) {
    const response = await f.route('network/routers/[id]/' + path)[method](f.request,target('west'));
    assert.equal(response.status,503);
    assert.equal((await response.text()).includes(sentinel),false);
  }
  assert.deepEqual(f.events,['closed','closed']);
});

test('preparing a script on an assigned router cannot create global RADIUS defaults', async () => {
  const f = fixture();
  const db = f.deps['@/server/db/client'].prisma;
  const revision = '2036-02-01T00:00:00.000Z';
  db.router.findUnique = async () => ({ id: 'west', name: 'west', type:'mikrotik', updatedAt:revision, nasname: '192.0.2.10', isActive: true });
  db.radgroupreply = {
    async findFirst() { f.events.push('read'); return null; },
    async create() { f.events.push('write'); },
  };
  const endpoint = await import('../src/server/network/radius-endpoint.ts');
  f.deps['@/server/network/radius-endpoint'] = { ...endpoint, radiusServerAddress: () => '10.0.3.39' };
  f.deps['@/server/crypto/secret-vault'].decryptSecret = () => 'synthetic';
  const network=await import('../src/server/services/network/direct-radius.ts');
  let routeAvailable=true;
  f.deps['@/server/services/network/direct-radius']={...network,pathIssue:(config,host,src,port)=>
    network.pathIssue(config,host,src,port,[{address:'192.168.88.4',mask:'255.255.255.0',dev:'lan'}],
      async dst=>({dst,dev:routeAvailable?'lan':'other'}))};
  const run = f.route('network/routers/[id]/setup-radius').POST;
  const preview = (body)=>run({json:async()=>body},target('west'));
  const hotspot={service:'hotspot',server:'hs-vlan24 home',profile:'hsprof2'};
  const response = await run({json:async()=>hotspot},target('west'));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const prepared = await response.json();
  assert.equal(prepared.localUpdatedAt,revision);
  for (const script of [prepared.scriptRos6, prepared.scriptRos7]) {
    assert.doesNotMatch(JSON.stringify(prepared),/synthetic/);
    assert.match(script,/:local hrSecret ""[\s\S]*:error "Set the NAS secret locally/);
    assert.match(script,/address=10\.0\.3\.39 secret=\$hrSecret src-address=192\.0\.2\.10 /);
    assert.doesNotMatch(script,/require-message-auth=no/);
    assert.match(script,/use-radius=yes radius-accounting=yes/);
  }
  assert.deepEqual(f.events,[]);
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const scoped=(await (await preview(hotspot)).json()).script;
  assert.match(scoped,/service=hotspot called-id="hs-vlan24 home"/);
  assert.doesNotMatch(scoped,/\/ppp|\/ip firewall|remove|profile set \[find\]/);
  assert.match(scoped,/Shared HotSpot profile/);
  for(const payload of [{},{...hotspot,server:'x"\n/quit'},{service:'ppp'}])
    assert.equal((await preview(payload)).status,400);
  const ppp=(await (await preview({service:'ppp',confirmPpp:true})).json()).script;
  assert.match(ppp,/service=ppp /);
  assert.doesNotMatch(ppp,/hotspot|remove/);
  const local={id:'west',isActive:true,nasname:'192.168.88.1',ipAddress:'192.168.88.2',ports:1812,coaPort:3799,
    connection:{source:'192.168.88.1',method:'LAN_DIRECT',serverIp:'192.168.88.4',service:'both',accountingPort:1813,syncedAt:new Date()}};
  db.router.findUnique=async()=>local;
  assert.equal((await preview(hotspot)).status,409);
  f.deps['@/server/crypto/secret-vault'].decryptSecret=()=> 'synthetic-key-fixture';
  routeAvailable=false;
  assert.equal((await preview(hotspot)).status,409);
  routeAvailable=true;
  for(const patch of [{vpnClientId:'old'},{connection:{...local.connection,accountingPort:1812}},
    {connection:{...local.connection,backupIp:'invalid'}}]){
    db.router.findUnique=async()=>({...local,...patch});
    assert.equal((await preview(hotspot)).status,409);
  }
  db.router.findUnique=async()=>local;
  for(const payload of [hotspot,{service:'ppp',confirmPpp:true}]){
    const direct=await (await preview(payload)).json();
    assert.ok(direct.requiresLocalSecret);
    assert.equal(direct.globalPpp,payload.service==='ppp');
    assert.match(direct.script,/hrSecret\] < 16/);
    assert.match(direct.script,/192\[\.\]168\[\.\]88\[\.\]1\//);
    assert.match(direct.script,/disabled=no and invalid=no and address~.*!= 1/);
    assert.match(direct.script,/Review existing RADIUS service[\s\S]+\/radius add /);
    assert.doesNotMatch(JSON.stringify(direct),/synthetic/);
  }
  assert.deepEqual(f.events,[]);
});

test('scoped area counts never read or populate the shared global cache', async () => {
  const f = fixture();
  let cached;
  f.deps['@/server/cache/redis'] = {
    CACHE_KEYS: { areas: 'areas' }, CACHE_TTL: { static: 30 },
    cacheAside: async (key, _ttl, load) => {
      f.events.push(key);
      return cached ??= await load();
    },
  };
  f.deps['@/server/db/client'].prisma.pppoeArea = { findMany: async args => {
    const where = args.include._count.select.users.where;
    if (!where.routerId) return [{ id: 'global', _count: { users: 99 } }];
    assert.deepEqual(where, { routerId: { in: ['west'] }, areaId: 'branch' });
    assert.deepEqual(args.where, { id: 'branch' });
    return [{ id: 'branch', _count: { users: 2 } }];
  } };
  const read = f.route('pppoe/areas').GET;
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  assert.equal((await (await read()).json()).areas[0].userCount,99);
  f.actor.role = f.session.user.role = 'VIEWER';
  f.actor.areaId = 'branch';
  assert.deepEqual(await (await read()).json(), { areas: [{ id: 'branch', _count: { users: 2 }, userCount: 2 }], count: 1 });
  f.actor.isActive = false;
  assert.equal((await read()).status,403);
  assert.deepEqual(f.events, ['areas']);
});

test('remote verification requires the correct relay peer, both routes and a unique bound NAS before using credentials', async () => {
  const f = fixture();
  const db = f.deps['@/server/db/client'].prisma;
  const nas = '192.168.5.1', relay = '10.17.0.9';
  const router = { id: 'A', ipAddress: nas, nasname: nas, username: 'fixture', password: 'fixture', port: 8728, authMode: 'radius', isActive: true };
  const site = { id: 'site', kind: 'relay', tunnelIp: relay, nasSourceIp: nas, router,
    createdAt: new Date(Date.now() - 3600000), updatedAt: new Date(), apiPort: 8728, radiusEnabled: true, dellApplied: true };
  const live = { interfaceUp: true, handshakeAgeSec: 1, siteHandshakeAgeSec: 10 };
  const sites = { [nas]: { returnRouteReady: true, inAllowedIps: true }, [relay]: { returnRouteReady: true, inAllowedIps: true } };
  let conflict = false, timestamp = Date.now() - 5000;
  db.remoteSite = {
    findUnique: async () => site,
    update: async ({where, data}) => {
      assert.equal(where.updatedAt, site.updatedAt);
      return {id: 'site', status: data.status, radiusEnabled: true};
    },
  };
  db.router.findMany = async () => conflict ? [router, router] : [router];
  db.router.findFirst = async () => conflict ? {id:'B'} : null;
  db.radacct = {findFirst: async ({where}) => {
    assert.equal(where.nasipaddress, nas);
    assert.equal(where.OR, undefined); // NAS wall clocks are not local packet receipt evidence.
    const range = where.receivedAt;
    assert.equal(range.lte - range.gte, 1800000);
    return timestamp >= range.gte && timestamp <= range.lte ? {radacctid:1} : null;
  }};
  f.deps['@/server/middleware/rate-limit'] = {rateLimit:async () => null, RateLimitPresets:{}};
  f.deps['@/server/logger'] = {createLogger: () => ({error() {}})};
  f.deps['@/server/services/radius/access-policy'] = await import('../src/server/services/radius/access-policy.ts');
  f.deps['@/server/services/network/remote-site-helper'] = {invokeRemoteSiteHelper:async ({siteIps}) => {
    assert.deepEqual(siteIps,[relay,nas]);
    return {ok:true,live,sites};
  }};
  f.deps['@/server/services/router-settings'] = {verifyRouterApi:async settings => {
    f.events.push(settings.ipAddress);
    return true;
  }};
  const post = f.route('network/remote-sites/[id]/verify').POST;
  assert.equal((await post(f.request,target('site'))).status,403);
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const verify = async () => {
    const result = await post(f.request,target('site'));
    assert.equal(result.status,200);
    return (await result.json()).checks;
  };
  assert.equal((await verify()).actuallyConnected, true);
  assert.deepEqual(f.events,[nas]);
  for (const age of [null, -1, 181, undefined]) {
    live.siteHandshakeAgeSec = age;
    assert.equal((await verify()).actuallyConnected,false);
  }
  live.siteHandshakeAgeSec = 5;
  sites[nas].returnRouteReady = false;
  assert.equal((await verify()).returnRouteReady,false);
  sites[nas].returnRouteReady = true;
  router.ipAddress = relay;
  assert.equal((await verify()).apiChecked,false);
  router.ipAddress = nas;
  conflict = true;
  assert.equal((await verify()).radiusValidated,false);
  assert.deepEqual(f.events,[nas]);
  conflict = false;
  timestamp=Date.now()-31*60_000;
  const noReceipt=await verify();
  assert.equal(noReceipt.apiReachable,true);
  assert.equal(noReceipt.actuallyConnected,false);
  router.username = router.password = '';
  for (const age of [31, -5]) {
    timestamp = Date.now() - age * 60_000;
    assert.equal((await verify()).actuallyConnected,false);
  }
  timestamp = Date.now() - 5000;
  assert.equal((await verify()).radiusValidated,true);
  site.updatedAt = new Date();
  db.remoteSite.update = async () => { throw {code:'P2025'}; };
  assert.equal((await post(f.request,target('site'))).status,409);
});

test('onboarding a relay stores the NAS as the API target and keeps the chosen CoA port with RADIUS off', async () => {
  const f = fixture();
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const db = f.deps['@/server/db/client'].prisma;
  Object.assign(f.deps, {
    'node:crypto':require('node:crypto'), zod:require('zod'),
    '@/lib/parse-body':{parseBody:async (request,schema) => ({data:schema.parse(await request.json())})},
    '@/server/middleware/rate-limit': {rateLimit:async () => null, RateLimitPresets:{}},
    '@/server/logger':{createLogger:() => ({error(){}})},
    '@/server/cache/redis':{invalidateKey:async () => {}, CACHE_KEYS:{}},
    '@/server/services/activity-log.service': {logActivity:async () => {}},
    '@/lib/routeros-version':await import('../src/lib/routeros-version.ts'),
  });
  f.deps['@/server/services/network/remote-site-planner'] = moduleFrom('server/services/network/remote-site-planner',f.deps);
  f.deps['@/server/crypto/secret-vault'].encryptSecretIfConfigured=()=> 'sealed-fixture';
  const body = { name:'site', slot:7, kind:'relay', routerOsVersion:'5.26', nasSourceIp:'10.2.0.1', tunnelIp:'10.44.0.7',
    hubTunnelIp:'10.44.0.1', dellTunnelIp:'10.44.0.2', hubPublicIp:'1.1.1.1', coaPort:1700 };
  let stored, conflict = false;
  db.remoteSite = {findFirst:async()=>null,findMany:async () => [], create:async ({data}) => ({...data, id:'site'})};
  db.router.findFirst = async ({where}) => {
    assert.deepEqual(where.OR, [{nasname:{in:[body.nasSourceIp,body.tunnelIp]}},{ipAddress:{in:[body.nasSourceIp,body.tunnelIp]}}]);
    return conflict ? {name:'other'} : null;
  };
  db.router.create = async ({data}) => {stored=data;};
  db.$transaction = fn => fn(db);
  const post = f.route('network/remote-sites').POST;
  const create = () => post({json:async () => body});
  for(const stale of [{existingPeer:true},{wgPublicKey:'stale'}]){
    const res=await post({json:async()=>({...body,kind:'v6_l2tp',routerOsVersion:'6.49.17',...stale})});
    assert.equal(res.status,400);
    assert.equal(stored,undefined);
  }
  const response = await create();
  assert.equal(response.status,201);
  const data = await response.json();
  assert.equal(data.site.routerOsVersion,'5.26');
  assert.equal(data.site.radiusEnabled,false);
  assert.equal(data.site.snippets.optionalRadiusSteps,null);
  assert.equal(stored.ipAddress,body.nasSourceIp);
  assert.equal(stored.coaPort,1700);
  assert.equal(stored.authMode,'local');
  assert.equal(JSON.stringify(data).includes(stored.secret),false);
  body.awsOnly=true;
  assert.equal((await create()).status,400);
  delete body.dellTunnelIp;
  const standalone=await (await create()).json();
  assert.equal(standalone.site.onboardingMode,'aws_management_only');
  assert.equal(standalone.site.dellTunnelIp,body.hubTunnelIp);
  assert.doesNotMatch(standalone.site.snippets.awsHubSteps,/Dell|FORWARD/);
  assert.equal(stored.authMode,'local');
  assert.equal(JSON.stringify(standalone).includes(stored.secret),false);
  db.remoteSite.findFirst=async()=>({id:'another'});
  assert.equal((await create()).status,409);
  db.remoteSite.findFirst=async()=>null;
  stored = null;
  conflict = true;
  assert.equal((await create()).status,409);
  body.kind = 'v7';
  assert.equal((await create()).status,400);
  assert.equal(stored,null);
});

function remoteFixture() {
  const f = fixture();
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const db = f.deps['@/server/db/client'].prisma;
  const nas = '10.23.0.9';
  const router = {id:'A', name:'test', isActive:true, authMode:'local', ipAddress:nas, nasname:nas,
    port:8728, username:'test', password:'test', updatedAt:new Date(Date.now()-10000)};
  const site = {id:'site', routerId:router.id, router, apiPort:8728, nasSourceIp:nas, tunnelIp:nas,
    onboardingMode:'aws_management_only', kind:'v6_l2tp', hubTunnelIp:'10.23.0.1', radiusEnabled:false,
    status:'configured', updatedAt:new Date(), lastVerifiedAt:new Date(), lastReturnRouteOk:true, lastApiReachable:true};
  const history = [];
  Object.assign(f.deps, {
    zod:require('zod'), '@/lib/error-utils':{getErrorMessage:()=> 'fixture'},
    '@/lib/parse-body':{parseBody:async (request,schema) => ({data:schema.parse(await request.json())})},
    '@/server/middleware/rate-limit':{rateLimit:async()=>null,RateLimitPresets:{}},
    '@/server/logger':{createLogger:()=>({error(){}})},
    '@/server/cache/redis':{invalidateKey:async()=>{},CACHE_KEYS:{}},
    '@/server/services/activity-log.service':{logActivity:async row=>history.push(row.action)},
    '@/server/services/network/remote-site-planner':{generateRemoteSiteSnippets:()=>({})},
    '@/server/services/radius/freeradius.service':{reloadFreeRadius:async()=>history.push(router.authMode)},
    '@/server/services/router-settings':{verifyRouterApi:async()=>{history.push('api'); return true;}},
  });
  db.$transaction = async fn => {
    const copy = {removed:site.removed,...site};
    try { return await fn(db); } catch (e) { Object.assign(site,copy); throw e; }
  };
  db.$queryRaw = async()=>[{authMode:router.authMode}];
  db.pppoeUser = db.hotspotVoucher = {findFirst:async()=>null};
  db.remoteSite = {
    findUnique:async()=>({...site}), findFirst:async()=>null,
    delete:async()=>{site.removed=true;},
    update:async({data,where})=>{
      assert.equal(where.updatedAt, site.updatedAt);
      if (where.status) assert.equal(where.status, site.status);
      Object.assign(site,data,{updatedAt:new Date()});
      return {...site};
    },
  };
  db.router.findFirst = async()=>null;
  db.router.update = async({data,where})=>{assert.equal(where.updatedAt,router.updatedAt); Object.assign(router,data);};
  const call = (method,body) => f.route('network/remote-sites/[id]')[method]({json:async()=>body},target('site'));
  return {f,db,site,router,history,patch:action=>call('PATCH',{action,authorized:true}),
    remove:(both=true)=>call('DELETE',{authorized:true,removeRouterRecord:both})};
}

test('remote NAS syncs both ways, preserves pending failure and retries only the saved state', async()=>{
  const {f,site,history,patch,remove} = remoteFixture();
  assert.equal((await patch('retry_radius')).status,409);
  assert.equal((await patch('enable_radius')).status,200);
  assert.equal((await remove(false)).status,409);
  const service = f.deps['@/server/services/radius/freeradius.service'];
  const reload = service.reloadFreeRadius;
  service.reloadFreeRadius = async()=>{throw Error('timeout');};
  const failed = await patch('disable_radius');
  assert.equal(failed.status,202);
  assert.equal((await failed.json()).syncPending,true);
  assert.equal(site.status,'radius_pending');
  assert.equal((await remove()).status,409);
  service.reloadFreeRadius = reload;
  assert.equal((await patch('retry_radius')).status,200);
  assert.equal(site.status,'configured');
  assert.equal(site.radiusEnabled,false);
  assert.deepEqual(history,['radius','REMOTE_SITE_RADIUS_ENABLED','REMOTE_SITE_RADIUS_PENDING','local','REMOTE_SITE_RADIUS_DISABLED']);
});

test('newer router settings, ambiguous NAS and expired or future checks prevent activation',async()=>{
  const {db,site,router,history,patch}=remoteFixture();
  for(const time of [null,new Date(Date.now()+60000),new Date(Date.now()-301000)]) {
    site.lastVerifiedAt=time;
    assert.equal((await patch('enable_radius')).status,409);
  }
  site.lastVerifiedAt=new Date();
  router.updatedAt=new Date(Date.now()+1000);
  assert.equal((await patch('enable_radius')).status,409);
  router.updatedAt=site.lastVerifiedAt;
  db.router.findFirst=async()=>({id:'other'});
  assert.equal((await patch('enable_radius')).status,409);
  assert.deepEqual(history,[]);
});

test('remote site delete preserves voucher scope, propagates router conflicts and distinguishes record-only removal',async()=>{
  const {site,db,history,remove}=remoteFixture();
  db.hotspotVoucher={findFirst:async()=>({id:'bound'})};
  assert.equal((await remove()).status,409);
  assert.equal(site.removed,undefined);
  db.hotspotVoucher.findFirst=async()=>null;
  db.router.delete=async()=>{throw {code:'P2003'};};
  assert.equal((await remove()).status,409);
  assert.equal(site.removed,undefined);
  assert.deepEqual(history,[]);
  assert.equal((await remove(false)).status,200);
  assert.equal(site.removed,true);
});

test('AWS direct PPP needs the exact peer, hybrid uses WG and old helpers never authorize PPP probes',async()=>{
  const {f,site,history}=remoteFixture();
  let ppp=true, direct=true;
  f.deps['@/server/services/network/remote-site-helper']={invokeRemoteSiteHelper:async payload=>{
    assert.equal(payload.transport,direct?'ppp':undefined);
    if(direct) assert.equal(payload.localIp,site.hubTunnelIp);
    return {ok:true,live:{pppPeerUp:ppp, interfaceUp:true,siteHandshakeAgeSec:2},
      sites:{[site.nasSourceIp]:{returnRouteReady:true,inAllowedIps:true}}};
  }};
  const verify=async()=> (await (await f.route('network/remote-sites/[id]/verify').POST(f.request,target('site'))).json()).checks;
  assert.equal((await verify()).pppPeerUp,true);
  ppp=false;
  assert.equal((await verify()).transportReady,false);
  site.onboardingMode='management_only';
  direct=false;
  assert.equal((await verify()).wgInterfaceUp,true);
  assert.deepEqual(history,['api','api']);
});

test('manual cloud backup refuses unencrypted fallback and isolated drill records its actual operator',async()=>{
  const f=fixture();
  const calls=[];
  let configured=false;
  Object.assign(f.deps,{
    '@/server/logger':{logInfo(){},logError(){}},
    '@/server/crypto/backup-crypto':{isDedicatedBackupKeyConfigured:()=>configured},
    '@/server/services/backup.service':{
      createBackup:async(type,scope)=>{
        calls.push([type,scope]);
        return {backup:{id:'test',filename:'fixture.sql.gz.enc',filesize:42,createdAt:new Date()}};
      },
      runBackupRestoreDrill:async(actor)=>{calls.push(actor.userId); return {success:true};},
    },
    '@/server/services/activity-log.service':{logActivity:async()=>{}},
    '@/server/runtime/workload-guard':{workloadGuard:{acquire:()=>({acquired:true,release(){}})}},
  });
  const backup=f.route('backup/create').POST;
  const drill=f.route('backup/drill').POST;
  const request={json:async()=>({scope:'full',requireEncryption:true})};
  assert.equal((await drill(request)).status,403);
  f.actor.role=f.session.user.role='SUPER_ADMIN';
  assert.equal((await backup(request)).status,409);
  assert.deepEqual(calls,[]);
  configured=true;
  const prior=process.env.BACKUP_ENCRYPTION_ENABLED;
  try {
    process.env.BACKUP_ENCRYPTION_ENABLED='false';
    assert.equal((await backup(request)).status,409);
    process.env.BACKUP_ENCRYPTION_ENABLED='true';
    assert.equal((await (await backup(request)).json()).encrypted,true);
    assert.equal((await drill(request)).status,200);
    assert.deepEqual(calls,[['manual','full'],'staff']);
  } finally {
    if(prior===undefined)delete process.env.BACKUP_ENCRYPTION_ENABLED;
    else process.env.BACKUP_ENCRYPTION_ENABLED=prior;
  }
});

function isolationLab(t) {
  const f = fixture();
  const before = process.env.RADIUSPLUS_DEPLOYMENT_MODE;
  t.after(() => {
    if (before == null) delete process.env.RADIUSPLUS_DEPLOYMENT_MODE;
    else process.env.RADIUSPLUS_DEPLOYMENT_MODE = before;
  });
  process.env.RADIUSPLUS_DEPLOYMENT_MODE = 'aws';
  const company = {id:'only',isolationEnabled:true,isolationIpPool:'10.20.5.128/28',isolationRateLimit:'1M/1M',
    isolationServerIp:null, bankAccounts:'private'};
  const db = f.deps['@/server/db/client'].prisma;
  db.company = {
    findFirst:async()=>company,
    findUniqueOrThrow:async()=>company,
    update:async({data,select})=>{
      const row = {...company,...data};
      return select ? Object.fromEntries(Object.keys(select).map(k=>[k,row[k]])) : row;
    },
  };
  db.router.findUnique=async()=>({id:'west',name:'west',nasname:'10.32.0.5',vpnClientId:'legacy',
    vpnClient:{vpnIp:'10.32.0.5',vpnType:'WIREGUARD',vpnServer:{subnet:'10.32.0.0/24'}}});
  db.$queryRaw=async()=>[{id:company.id}];
  db.radgroupreply={deleteMany:async()=>({count:0}), createMany:async()=>({count:4})};
  db.$transaction=async work=>typeof work==='function'?work(db):Promise.all(work);
  f.deps.child_process.execFile = (name,args,opts,done)=>{f.events.push(name);done(null,{stdout:''})};
  Object.assign(f.deps,{
    'server-only':{},'node:os':require('node:os'),
    '@/server/logger':{logInfo(){},logError(){},logWarn(){}},
    '@/lib/timezone':{formatWIB:()=>''},
    '@/server/services/activity-log.service':{logActivity:async()=>{}},
    '@/lib/error-utils':{getErrorMessage:()=>''},
  });
  f.deps['@/server/network/radius-endpoint']=moduleFrom('server/network/radius-endpoint',f.deps);
  f.deps['@/lib/image-magic']=moduleFrom('lib/image-magic',f.deps);
  const service = f.deps['@/server/services/isolation.service']=moduleFrom('server/services/isolation.service',f.deps);
  const global=()=>{ f.actor.role=f.session.user.role='SUPER_ADMIN'; };
  return {...f,company,db,service,global};
}

test('AWS preview requires a saved billing address, never a legacy VPN or URL override', async t=>{
  const f=isolationLab(t);
  const script=f.route('network/routers/[id]/setup-isolir').POST;
  for (const ip of [null,'127.0.0.1','169.254.4.4','0.0.0.0','localhost','10.20.5.132']){
    f.company.isolationServerIp=ip;
    const r=await script(f.request,target('west'));
    assert.equal(r.status,409,String(ip));
    assert.equal((await r.json()).script,undefined);
  }
  f.company.isolationServerIp='10.31.4.10';
  f.company.isolationAllowDns=false;
  const response=await script(f.request,target('west'));
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.config.billingServer,'10.31.4.10');
  assert.equal(data.config.poolRange,'10.20.5.130-10.20.5.142');
  assert.doesNotMatch(data.script,/dst-port=53|wg0|10\.32\.0\.1\b/);
  process.env.RADIUSPLUS_DEPLOYMENT_MODE='hybrid';
  assert.equal((await (await script(f.request,target('west'))).json()).config.billingServer,'10.32.0.1');
  process.env.RADIUSPLUS_DEPLOYMENT_MODE='aws';
  f.global();
  f.company.isolationServerIp=null;
  const preview=f.route('admin/settings/isolation/mikrotik-script').GET;
  const req={url:'https://example.org/?billingIp=10.1.1.4'};
  assert.equal((await preview(req)).status,409);
  f.company.isolationServerIp='10.31.4.10';
  f.service.clearIsolationSettingsCache();
  const generated=await (await preview(req)).json();
  assert.match(generated.script,/to-addresses=10\.31\.4\.10 /);
  assert.doesNotMatch(generated.script,/YOUR_RADIUS|10\.1\.1\.4|\/ppp aaa/);
});

test('isolation range respects subnet boundaries and never substitutes another pool',t=>{
  const {service:s}=isolationLab(t);
  assert.deepEqual(s.getCidrRange('10.5.8.0/24'),{startIp:'10.5.8.100',endIp:'10.5.8.200',gateway:'10.5.8.1'});
  assert.deepEqual(s.getCidrRange('10.5.8.252/30'),{startIp:'10.5.8.254',endIp:'10.5.8.254',gateway:'10.5.8.253'});
  for(const cidr of ['10.0.0.1/24','0.0.0.0/0','10.0.0.0/31','10.0.0.0/32','invalid'])
    assert.throws(()=>s.getCidrRange(cidr));
});

test('both isolation writes enforce global scope and AWS saves never probe ppp0 or expose company data',async t=>{
  const f=isolationLab(t);
  for(const route of ['settings/isolation','admin/settings/isolation']){
    const handler=f.route(route);
    f.actor.role=f.session.user.role='TECHNICIAN';
    assert.equal((await handler.PUT(f.request)).status,403);
    assert.deepEqual(f.events,[]);
    f.global();
    for(const data of [{isolationServerIp:'127.0.0.1'},{isolationRateLimit:'1M/1M extra'},{isolationIpPool:'10.0.0.3/24'}])
      assert.equal((await handler.PUT({json:async()=>data})).status,400);
    const r=await handler.PUT({json:async()=>({isolationIpPool:'10.11.12.0/29'})});
    assert.equal(r.status,200);
    assert.doesNotMatch(await r.text(),/bankAccounts/);
    assert.deepEqual(f.events,[]);
  }
});

test('AWS manual NAS needs the matching fresh site peer on AWS and does not depend on a Dell or API login',async()=>{
  const {f,site,router,patch,history}=remoteFixture();
  Object.assign(router,{username:null,password:null});
  Object.assign(site,{kind:'v7',onboardingMode:'aws_pinned_manual',lastApiReachable:false,
    dellTunnelIp:site.hubTunnelIp,wgPublicKey:Buffer.alloc(32,12).toString('base64'),wgInterface:'hrwg'});
  f.deps['@/server/services/network/standalone-path']=await import('../src/server/services/network/standalone-path.ts');
  f.deps['@/server/network/radius-endpoint']={radiusServerAddress:()=>site.hubTunnelIp};
  const live={interfaceUp:true,localIp:site.hubTunnelIp,peerMatched:false,siteHandshakeAgeSec:12};
  f.deps['@/server/services/network/remote-site-helper']={invokeRemoteSiteHelper:async req=>{
    assert.equal(req.action,'status');
    assert.equal(req.expectedPeer,site.wgPublicKey);
    return {ok:true,live,sites:{[site.tunnelIp]:{returnRouteReady:true,inAllowedIps:true}}};
  }};
  assert.equal((await patch('enable_radius')).status,409);
  assert.deepEqual(history,[]);
  live.peerMatched=true;
  assert.equal((await patch('enable_radius')).status,200);
  assert.equal(router.authMode,'radius');
  assert.equal(site.onboardingMode,'aws_pinned_manual');
  assert.deepEqual(history,['radius','REMOTE_SITE_RADIUS_ENABLED']);
});

test('database upload rechecks scope and capacity on every part and cannot publish before verification', async () => {
  const f = fixture();
  const log = [];
  let busy = false, valid = false, saved = 0, active = 0;
  Object.assign(f.deps, {
    '@/server/runtime/workload-guard': {workloadGuard:{acquire(lane) {
      assert.equal(lane, 'db_backup');
      if (busy) return { acquired: false };
      active++;
      return { acquired: true, release() { active--; } };
    }}},
    '@/server/services/activity-log.service': { logActivity: async entry => log.push(entry) },
    '@/server/services/backup-upload': await import('../src/server/services/backup-upload.ts'),
    '@/server/services/backup.service': { saveVerifiedUpload: async () => { saved++; return 'uploaded_fixture.sql.gz.enc'; } },
    '@/server/services/backup-mariadb': {
      withRestoreWorkspace: run => run('isolated'),
      liveSchema: async () => 'expected',
      async verifyCopy(dir, file, suffix, schema, recovery, after) {
        assert.equal(active, 1);
        assert.deepEqual([dir, suffix, schema, recovery], ['isolated', '.sql', 'expected', undefined]);
        assert.equal(await file.readFile('utf8'), 'lab');
        if (!valid) throw Error('private SQL row');
        return {savedFilename: await after?.(file, 'digest')};
      },
    },
  });
  const post = f.route('backup/restore').POST;
  const send = (command, body) => post(new Request('https://example.test/api/backup/restore', {
    method:'POST', headers:{'X-Backup-Upload':command,'Content-Type':'application/octet-stream'}, body,
  }));
  const start = () => send('start sql 3', 'lab');
  assert.equal((await start()).status,403);
  f.actor.role = f.session.user.role = 'SUPER_ADMIN';
  const {uploadId,verified} = await (await start()).json();
  assert.equal(verified, false);
  f.actor.isActive = false;
  const finish = () => send('save ' + uploadId + ' 3');
  assert.equal((await finish()).status,403);
  f.actor.isActive = true;
  busy = true;
  assert.equal((await finish()).status,429);
  busy = false;
  const failure = await finish();
  assert.equal(failure.status,422);
  assert.doesNotMatch(await failure.text(), /private SQL row/);
  assert.doesNotMatch(log.at(-1).description, /private SQL row/);
  assert.equal(saved,0);
  valid = true;
  for (const command of ['verify','save']) {
    const ack = await (await start()).json();
    const proof = await (await send(command + ' ' + ack.uploadId + ' 3')).json();
    assert.equal(proof.verified,true);
    assert.equal(proof.applied,false);
    assert.equal(Boolean(proof.savedFilename),command==='save');
  }
  assert.equal(saved,1);
  assert.equal(active,0);
  assert.deepEqual(log.map(e=>e.action),['backup_upload','backup_restore_preview','backup_upload']);
});

test('global HotSpot sync rejects a stale scope, malformed target and non-public plan before any write', async () => {
  const f = fixture();
  const writes = [];
  const profiles = [{id:'legacy',name:'legacy'}];
  const db = f.deps['@/server/db/client'].prisma;
  db.managementResource = {findMany:async ({where}) => {
    assert.equal(where.kind,'profile');
    return [{resourceId:'assigned'}];
  }};
  const reads = [];
  db.hotspotProfile = {findMany:async ({where}) => {
    reads.push(where);
    return profiles.filter(p => !where.id?.equals || p.id===where.id.equals);
  }};
  f.deps['@/server/services/radius/hotspot-sync.service'] = {
    syncProfileToRadius:async id => { writes.push(['radius',id]); return {sharedGroup:false}; },
    syncExistingHotspotVoucherRates:async id => { writes.push(['historical',id]); return 1; },
  };
  f.deps['@/server/services/mikrotik/hotspot-profile.service'] = {
    syncHotspotProfileToAllLocalRouters:async id => {
      writes.push(['local',id]);
      return {total:1,success:1,failed:0,results:[]};
    },
    syncAllHotspotProfilesToLocalRouters:async targets => {
      writes.push(['all',targets]);
      return {totalProfiles:1,totalRouters:1,results:[]};
    },
  };
  const post = f.route('hotspot/profiles/sync').POST;
  const send = body => post(new Request('https://example.test/api/hotspot/profiles/sync',{ method:'POST', body }));
  f.session.user.role='SUPER_ADMIN';
  assert.equal((await send('{}')).status,403);
  f.actor.role='SUPER_ADMIN';
  for (const body of ['','{','null','[]','{"profileId":null}','{"profileId":""}','{"id":"legacy"}'])
    assert.equal((await send(body)).status,400,body);
  for(const profileId of ['edition','assigned'])
    assert.equal((await send(JSON.stringify({profileId}))).status,404);
  assert.deepEqual(writes,[]);
  assert.equal((await send('{"profileId":"legacy"}')).status,200);
  assert.equal((await send('{}')).status,200);
  assert.deepEqual(writes,[['radius','legacy'],['local','legacy'],['radius','legacy'],['all',profiles]]);
  assert.equal(reads.length,4);
  for (const where of reads) {
    assert.equal(where.edition,null);
    assert.equal(where.isActive,true);
    assert.deepEqual(where.id.notIn,['assigned']);
  }
  f.actor.isActive=false;
  assert.equal((await send('{}')).status,403);
  assert.equal(writes.length,4);
});
