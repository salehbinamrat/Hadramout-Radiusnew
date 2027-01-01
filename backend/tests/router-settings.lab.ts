/** From backend: pnpm exec vitest run --config tests/router-settings.lab.config.ts
 * In-memory store and simulated RouterOS, cache, reload and audit sinks only.
 * Assertions compare keys and booleans. Never dump request bodies or credentials.
 */
import { beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST, PUT, DELETE } from '@/app/api/network/routers/route';
import { POST as testApi } from '@/app/api/network/routers/test/route';
import { localScriptForCopy, routerForm, routerPayload } from '../../frontend/src/app/admin/network/routers/router-form';

const fixture = vi.hoisted(() => ({
  dependency: 'other', deletion: [] as string[],
  emptyIdentity: false, failureReason: '', tls: false, probes: 0, closed: 0, reloads: 0, failSync: false, writes: 0, fail: false, denied: false, scoped: false, leaked: false,
  password: crypto.randomUUID(), secret: crypto.randomUUID(), community: crypto.randomUUID(),
  row: {} as Record<string, unknown>, keys: [] as string[],
}));
vi.mock('@/server/services/network/direct-radius', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/services/network/direct-radius')>(), pathIssue: async () => null,
}));
vi.mock('server-only', () => ({}));
vi.mock('node-routeros', () => ({
  RouterOSAPI: class {
    constructor(config: {tls?:{rejectUnauthorized?: boolean}}) {
      fixture.tls = config.tls?.rejectUnauthorized === true;
    }
    on() {}
    async connect() { fixture.probes++; }
    async write(command:string) {
      if (command !== '/system/identity/print') throw new Error('unexpected write');
      if (fixture.fail) throw new Error(fixture.failureReason + ' ' + fixture.password);
      return fixture.emptyIdentity ? [] : [{ name: 'fixture' }];
    }
    async close() { fixture.closed++; }
  },
}));
vi.mock('@/server/middleware/rate-limit', () => ({rateLimit: () => null, RateLimitPresets: {strict: 'strict'}}));
vi.mock('@/server/middleware/api-auth', () => ({
  requirePermission: () => ({ authorized: true, userId:'lab', session: { user: { id: 'lab', role:'SUPER_ADMIN' } } }),
  requireAnyPermission: () => ({ authorized: true, session: { user: { id: 'lab' } } }),
}));
vi.mock('@/server/auth/permissions', () => ({ isSuperAdmin: () => true }));
vi.mock('@/server/auth/resolve-operator-scope', () => ({
  resolveSessionOperatorScope: () => ({ userId:'lab', role:'SUPER_ADMIN', isGlobal: !fixture.denied && !fixture.scoped, isDenied: fixture.denied, allowedRouterIds: fixture.scoped ? ['r'] : null }),
}));
vi.mock('@/server/cache/redis', () => ({
  cacheAside: (_key: string, _ttl: number, read: () => unknown) => read(),
  CACHE_KEYS: {}, CACHE_TTL: {}, invalidateKey: () => {},
}));
vi.mock('@/server/services/radius/freeradius.service', () => ({
  prepareLanRadius: (source:string,server:string) => {
    fixture.reloads++;
    if(fixture.failSync)throw Error(fixture.secret);
    return source==='192.168.77.4'&&server==='192.168.77.5'?'verified':'external';
  },
  reloadFreeRadius: () => { fixture.reloads++; if (fixture.failSync) throw new Error(fixture.secret); },
}));
vi.mock('@/server/services/activity-log.service', () => ({
  logActivity: ({ metadata }: { metadata: unknown }) => { fixture.leaked ||= sensitive(metadata); },
}));
vi.mock('@/server/db/client', () => ({ prisma: {
  routerConnection:{updateMany:()=>({count:1})},
  $transaction: async (work: (tx: unknown) => Promise<boolean>, opts: { isolationLevel: string }) => {
    expect(opts.isolationLevel).toBe('Serializable');
    const lookup = (name: string) => ({ findFirst: ({ where }: {where: {routerId: string}}) => {
      expect(where).toEqual({ routerId: 'r' });
      fixture.deletion.push(name);
      return fixture.dependency === name ? { id: 'linked' } : null;
    } });
    if(fixture.dependency==='direct'||fixture.dependency==='plus') return work({
      router: {findMany:()=>fixture.writes?[fixture.row]:[],findFirst:()=>fixture.writes?{id:'r'}:null, create:({data}:{data:Record<string,unknown>})=>{
        fixture.writes++; fixture.row=data; return data;
      }},
      remoteSite:{findFirst:()=>null},
    });
    return work({
      $queryRaw: (parts: TemplateStringsArray, id: string) => {
        expect(parts.join('?')).toMatch(/FROM nas WHERE id=\? FOR UPDATE/);
        expect(id).toBe('r');
        fixture.deletion.push('lock');
        return fixture.dependency === 'gone' ? [] : [{id}];
      },
      voucherRadiusGrant: {count: (args:{where:{routerId:string}})=> Number(!!lookup('grant').findFirst(args))},
      radiusMember: {count: (args:{where:{routerId:string}})=> Number(!!lookup('member').findFirst(args))},
      hotspotVoucher: lookup('voucher'),
      pppoeUser: lookup('subscriber'),
      remoteSite: lookup('site'),
      router: { delete: ({where}: {where: {id:string}}) => {
        expect(where).toEqual({id:'r'});
        fixture.deletion.push('delete');
        if (fixture.dependency === 'other') throw Object.assign(new Error(), {code:'P2003'});
        fixture.writes++;
      } },
    });
  },
  router: {
    findUnique: () => fixture.row,
    findMany: () => [fixture.row],
    findFirst: () => null,
    create: ({ data }: { data: Record<string, unknown> }) => {
      fixture.writes++;
      fixture.row = data;
      return fixture.row;
    },
    update: ({ data }: { data: Record<string, unknown> }) => {
      fixture.writes++;
      fixture.keys = Object.keys(data).sort();
      fixture.row = { ...fixture.row, ...data };
      return fixture.row;
    },
  },
  remoteSite: { findFirst: () => fixture.dependency==='site'?{id:'linked'}:null },
  vpnClient: { findMany: () => [] },
} }));

const endpoint = 'https://localhost/api/network/routers';
const make = (method: string, body: unknown) =>
  new NextRequest(endpoint, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json',origin:'https://localhost' } });
function sensitive(value: unknown) {
  const output = JSON.stringify(value);
  return [fixture.password, fixture.secret, fixture.community].some(piece => output.includes(piece));
}
function metadataPreserved(before: Record<string, unknown>, allowed: string[]) {
  return Object.keys(before).every(key => allowed.includes(key) || before[key] === fixture.row[key]);
}
beforeEach(() => {
  vi.stubEnv("RADIUS_SERVER_IP", "192.0.2.111");
  Object.assign(fixture, { emptyIdentity:false, failureReason:'', tls:false, dependency:'other', deletion:[], probes: 0, closed: 0, reloads: 0, failSync: false, writes: 0, fail: false, denied: false, scoped: false, leaked: false, keys: [] });
  fixture.row = {
    id: 'r', name: 'fixture', shortname: 'legacy', description: 'original',
    type: 'mikrotik', authMode: 'radius', ipAddress: '192.0.2.1', nasname: '192.0.2.2',
    port: 8728, ports: 1812, username: 'lab', password: fixture.password, secret: fixture.secret,
    community: fixture.community, vpnClientId: null, latitude: 5, longitude: 6, isActive: true,
    updatedAt: new Date('2036-01-31T21:00:00Z'),
  };
});

test('redacted list → web edit sends only description and version, without network, migration or reload', async () => {
  const list = await (await GET(new Request('http://localhost/api/network/routers'))).json();
  expect(sensitive(list)).toBe(false);
  const source = list.routers[0];
  const form = routerForm(source);
  form.description = 'updated';
  const body = routerPayload(form, source);
  expect(Object.keys(body).sort()).toEqual(['description', 'expectedUpdatedAt', 'id']);
  const before = fixture.row;
  const response = await PUT(make('PUT', body));
  expect(response.status).toBe(200);
  expect(sensitive(await response.json()) || fixture.leaked).toBe(false);
  expect(fixture.keys).toEqual(['description']);
  expect(metadataPreserved(before, ['description'])).toBe(true);
  expect(fixture.probes + fixture.reloads).toBe(0);
});

test('legacy full edits, blank secrets, zero coordinates and clearing the location preserve every other field', async () => {
  const before = fixture.row;
  const update = {
    id: 'r', name: 'renamed', password: '', secret: null, username: 'lab', port: '8728',
    ipAddress: '192.0.2.1', latitude: 0, longitude: '0', vpnClientId: '',
  };
  expect((await PUT(make('PUT', update))).status).toBe(200);
  expect(fixture.keys).toEqual(['latitude', 'longitude', 'name']);
  expect(metadataPreserved(before, fixture.keys)).toBe(true);
  expect(fixture.row.latitude === 0 && fixture.row.longitude === 0).toBe(true);
  expect((await PUT(make('PUT', { id: 'r', latitude: null, longitude: '' }))).status).toBe(200);
  expect(fixture.row.latitude === null && fixture.row.longitude === null).toBe(true);
  expect(fixture.probes + fixture.reloads).toBe(0);
});

test('a changed API endpoint does not overwrite a separate NAS source, failed verification aborts silently', async () => {
  const before = fixture.row;
  fixture.fail = true;
  const body = { id: 'r', ipAddress: '192.0.2.3' };
  const failed = await PUT(make('PUT', body));
  expect(failed.status).toBe(400);
  expect(fixture.writes).toBe(0);
  expect(sensitive(await failed.json())).toBe(false);
  fixture.fail = false;
  expect((await PUT(make('PUT', body))).status).toBe(200);
  expect(fixture.keys).toEqual(['ipAddress']);
  expect(metadataPreserved(before, fixture.keys)).toBe(true);
  expect([fixture.probes, fixture.closed]).toEqual([2, 2]);
});

for (const type of ['mikrotik', 'gateway', 'other']) {
  test('registration and redacted edit for ' + type, async () => {
    const form = routerForm();
    Object.assign(form, { type, name: 'بوابة', ipAddress: '192.0.2.8', description: 'lab', latitude: '0', longitude: '0' });
    if (type === 'mikrotik') fixture.dependency='plus';
    if (type === 'mikrotik') Object.assign(form, { username: 'lab', password: fixture.password });
    const response = await POST(make('POST', routerPayload(form, null)));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(sensitive(result) || fixture.leaked).toBe(false);
    expect(result.apiVerified).toBe(type === 'mikrotik');
    expect(fixture.probes).toBe(type === 'mikrotik' ? 1 : 0);
    expect(fixture.closed).toBe(fixture.probes);
    expect(fixture.row.type === type && fixture.row.description === 'lab' && !!fixture.row.shortname).toBe(true);
    expect(fixture.row.latitude === 0 && fixture.row.longitude === 0).toBe(true);
    const before = fixture.row;
    const edit = { ...routerForm(result.router), description: 'new' };
    expect((await PUT(make('PUT', routerPayload(edit, result.router)))).status).toBe(200);
    expect(fixture.keys).toEqual(['description']);
    expect(metadataPreserved(before, fixture.keys)).toBe(true);
  });
}

test('scope, unsupported device, invalid fields, stale form and linked device deletion fail without mutation', async () => {
  for (const invalid of [{ port: '12x' }, { port: 65536 }, { latitude: 92 }, { type: 'invalid' }, { isActive: 'false' }]) {
    expect((await PUT(make('PUT', { id: 'r', ...invalid }))).status).toBe(400);
  }
  expect((await POST(make('POST', { type: 'invalid', name: 'test', ipAddress: '192.0.2.7' }))).status).toBe(400);
  expect((await PUT(make('PUT', { id: 'r', name: 'x', expectedUpdatedAt: '2035-01-01T00:00:00.000Z' }))).status).toBe(409);
  expect((await DELETE(new NextRequest(endpoint + '?id=r', { method: 'DELETE' }))).status).toBe(409);
  expect(fixture.deletion).toEqual(['lock','grant','member','voucher','subscriber','site','delete']);
  fixture.denied = true;
  expect((await PUT(make('PUT', { id: 'r', name: 'x' }))).status).toBe(403);
  expect(fixture.probes + fixture.writes + fixture.reloads).toBe(0);
});

test.each([
  ['gone', ['lock']],
  ['grant', ['lock', 'grant']],
  ['member', ['lock', 'grant', 'member']],
  ['site', ['lock', 'grant', 'member', 'voucher', 'subscriber','site']],
  ['voucher', ['lock', 'grant', 'member', 'voucher']],
  ['subscriber', ['lock', 'grant', 'member', 'voucher', 'subscriber']],
] as const)('deletion stops before mutation or reload on %s', async (dependency, steps) => {
  fixture.dependency = dependency;
  const response = await DELETE(new NextRequest(endpoint + '?id=r', { method: 'DELETE' }));
  expect(response.status).toBe(409);
  expect(fixture.deletion).toEqual(steps);
  expect(fixture.probes + fixture.writes + fixture.reloads).toBe(0);
});

test('deleting an unlinked router locks it first and refreshes the NAS list once', async () => {
  fixture.dependency = 'none';
  expect((await DELETE(new NextRequest(endpoint + '?id=r', { method: 'DELETE' }))).status).toBe(200);
  expect(fixture.deletion).toEqual(['lock','grant','member','voucher','subscriber','site','delete']);
  expect([fixture.writes, fixture.reloads, fixture.probes]).toEqual([1,1,0]);
});

test('a router mode change cannot implicitly migrate credentials or disconnect subscribers', async () => {
  const response = await PUT(make('PUT', { id: 'r', authMode: 'local' }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.authModeMigration).toEqual({ triggered: false, mode: 'radius→local', usersAffected: 0 });
  expect(fixture.keys).toEqual(['authMode']);
  expect(fixture.probes).toBe(0);
  expect(fixture.reloads).toBe(1);
  expect(sensitive(body) || fixture.leaked).toBe(false);
});

test('delegated management cannot redirect a saved router or attach a different VPN client', async () => {
  fixture.scoped = true;
  for (const edit of [
    { ipAddress: '192.0.2.8' }, { nasIpAddress: '192.0.2.7' }, { vpnClientId: 'other' },
    { port: 8729 }, { type: 'gateway' },
  ]) {
    expect((await PUT(make('PUT', { id: 'r', ...edit }))).status).toBe(403);
  }
  expect(fixture.probes + fixture.writes + fixture.reloads).toBe(0);
  expect((await PUT(make('PUT', { id: 'r', description: 'ok' }))).status).toBe(200);
  expect(fixture.keys).toEqual(['description']);
});

test('NAS rejects loopback and reports a persisted change when the synchronizer fails', async () => {
  expect((await PUT(make('PUT', {id:'r',nasIpAddress:'127.0.0.1'}))).status).toBe(400);
  expect(fixture.writes).toBe(0);
  fixture.failSync = true;
  const body = await (await PUT(make('PUT',{id:'r',nasIpAddress:'192.0.2.8'}))).json();
  expect(body.success).toBe(false);
  expect(body.radiusWarning).toContain('FreeRADIUS');
  expect(fixture.row.nasname).toBe('192.0.2.8');
  expect(fixture.reloads).toBe(1);
  expect(sensitive(body)).toBe(false);
});

test('a linked site cannot be moved or switched to local mode from a generic edit', async()=>{
  fixture.dependency='site';
  for (const edit of [{authMode:'local'},{ipAddress:'192.0.2.3'},{port:8729}]) {
    expect((await PUT(make('PUT',{id:'r',...edit}))).status).toBe(409);
  }
  expect(fixture.probes + fixture.writes + fixture.reloads).toBe(0);
  expect((await PUT(make('PUT',{id:'r',description:'branch'}))).status).toBe(200);
});

test('LAN_DIRECT ignores stale cloud form state, stores a sealed NAS without API and rejects retries', async ()=>{
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',crypto.randomUUID());
  vi.stubEnv('RADIUSPLUS_DEPLOYMENT_MODE','local');
  fixture.dependency='direct';
  const body={name:'فرع',ipAddress:'192.168.77.6',nasIpAddress:'192.168.77.4',secret:fixture.secret,
    vpnClientId:'stale',connection:{method:'LAN_DIRECT',serverIp:'192.168.77.5',service:'hotspot'}};
  const result=await POST(make('POST',body));
  expect(result.status).toBe(200);
  const payload=await result.json();
  expect(payload.ingress).toBe('verified');
  expect(sensitive(payload)).toBe(false);
  expect(String(fixture.row.secret).startsWith('enc:v1:')).toBe(true);
  expect(fixture.row).toMatchObject({nasname:body.nasIpAddress,password:null,username:null,vpnClientId:null});
  expect((await POST(make('POST',body))).status).toBe(409);
  expect([fixture.probes,fixture.writes,fixture.reloads]).toEqual([0,1,1]);
});

test('direct enrollment requires global authority and safe credentials',async()=>{
  const body={name:'فرع',ipAddress:'192.168.77.6',connection:{method:'LAN_DIRECT',serverIp:'192.168.77.5',service:'ppp'}};
  expect((await POST(make('POST',body))).status).toBe(400);
  fixture.scoped=true;
  expect((await POST(make('POST',{...body,secret:fixture.secret}))).status).toBe(403);
  expect(fixture.writes).toBe(0);
});

test('managed local HotSpot auto-generates and seals a unique NAS key without returning it',async()=>{
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',crypto.randomUUID());
  vi.stubEnv('NEXTAUTH_URL','https://localhost');
  fixture.dependency='direct';
  const connection={method:'LAN_DIRECT',managed:true,serverIp:'192.168.77.5',service:'hotspot'};
  const body={name:'فرع',ipAddress:'192.168.77.6',nasIpAddress:'192.168.77.6',username:'operator',password:fixture.password,port:8729,connection};
  expect((await POST(make('POST',{...body,nasIpAddress:undefined}))).status).toBe(400);
  expect((await POST(make('POST',{...body,port:8728}))).status).toBe(400);
  for(const origin of ['http://localhost','https://other.test']){
    const req=make('POST',body);
    req.headers.set('origin',origin);
    expect((await POST(req)).status).toBe(403);
  }
  expect((await POST(make('POST',{...body,password:'invalid\npassword'}))).status).toBe(400);
  expect(fixture.probes).toBe(0);
  expect((await POST(make('POST',{...body,connection:{...connection,managed:false}}))).status).toBe(400);
  expect((await POST(make('POST',{...body,connection:{...connection,accountingPort:1913}}))).status).toBe(400);
  const response=await POST(make('POST',body));
  expect(response.status).toBe(200);
  const result=await response.json();
  expect(sensitive(result)).toBe(false);
  expect(result.router.secret).toBeUndefined();
  expect(result.router.password).toBeUndefined();
  const {decryptSecret}=await import('@/server/crypto/secret-vault');
  const stored=String(fixture.row.secret);
  expect(stored.startsWith('enc:v1:')).toBe(true);
  const key=decryptSecret(stored);
  expect(/^[0-9a-f]{32}$/.test(key)).toBe(true);
  expect(JSON.stringify(result).includes(key)).toBe(false);
  expect([fixture.probes,fixture.writes,fixture.reloads]).toEqual([1,1,1]);
});

test('inactive routed NAS stays pending without triggering a sync',async()=>{
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',crypto.randomUUID());
  fixture.dependency='direct';
  const body={name:'فرع',ipAddress:'192.168.77.6',nasIpAddress:'192.168.77.4',secret:fixture.secret,isActive:false,
    connection:{method:'PRIVATE_ROUTED',serverIp:'192.168.77.5',service:'ppp'}};
  expect((await POST(make('POST',body))).status).toBe(200);
  expect(fixture.row.isActive).toBe(false);
  expect(fixture.reloads).toBe(0);
});

function localRouter(port = 8728) {
  return {name: 'الفرع', type: 'mikrotik', ipAddress: '192.168.220.1', username: 'lab',
    password: fixture.password, port, authMode:'radius', secret: fixture.secret};
}

test('Plus test and save prove the same device identity and never treat an empty reply as success', async () => {
  fixture.dependency = 'plus';
  vi.stubEnv('SECRETS_ENCRYPTION_KEY',crypto.randomUUID());
  const body = localRouter();
  fixture.emptyIdentity = true;
  const probe = await testApi(make('POST', body));
  expect(probe.headers.get('cache-control')).toBe('private, no-store');
  expect(await probe.json()).toMatchObject({success:false, diagnosis:'identity'});
  expect((await POST(make('POST',body))).status).toBe(400);
  expect([fixture.probes,fixture.closed,fixture.writes,fixture.reloads]).toEqual([2,2,0,0]);
  fixture.emptyIdentity = false;
  const ready = await testApi(make('POST', body));
  expect(await ready.json()).toMatchObject({success:true,identity:'fixture',usedPort:8728});
  const saved = await POST(make('POST',body));
  expect(saved.status).toBe(200);
  expect(sensitive(await saved.json()) || fixture.leaked).toBe(false);
  expect(fixture.row).toMatchObject({ipAddress:body.ipAddress,nasname:body.ipAddress,authMode:'radius',port:8728});
  expect(fixture.row.connection).toBeUndefined();
  expect(String(fixture.row.secret).startsWith('enc:v1:')).toBe(true);
  expect(sensitive(fixture.row)).toBe(false);
  expect([fixture.probes,fixture.closed,fixture.writes,fixture.reloads]).toEqual([4,4,1,1]);
  expect((await POST(make('POST',body))).status).toBe(409);
  expect([fixture.writes,fixture.reloads]).toEqual([1,1]);
});

test.each([
  ['cannot log in', 'auth_failed'], ['ECONNREFUSED', 'port_refused'], ['certificate rejected', 'tls'],
  ['ETIMEDOUT', 'unreachable'], ['not enough permissions','permission'],
])('safe management diagnosis for %s; save remains blocked and no TLS downgrade occurs',async(reason,diagnosis)=>{
  fixture.fail=true;
  fixture.failureReason=reason;
  const result = await (await testApi(make('POST',localRouter(8729)))).json();
  expect(result).toMatchObject({success:false,diagnosis});
  expect(fixture.tls).toBe(true);
  const edit=await PUT(make('PUT',{id:'r', port:8729}));
  expect(edit.status).toBe(400);
  const rejection=await edit.json();
  expect(sensitive([result,rejection])).toBe(false);
  expect(rejection.error).toContain(result.message);
  expect(fixture.tls).toBe(true);
  expect([fixture.probes,fixture.closed,fixture.writes,fixture.reloads]).toEqual([2,2,0,0]);
});

test('NAS-only edit retains management endpoint and never needs a second API login',async()=>{
  fixture.fail=true;
  const response=await PUT(make('PUT',{id:'r',nasIpAddress:'192.168.220.100'}));
  expect(response.status).toBe(200);
  expect(fixture.keys).toEqual(['nasname']);
  expect(fixture.row.ipAddress).toBe('192.0.2.1');
  expect([fixture.probes,fixture.writes,fixture.reloads]).toEqual([0,1,1]);
});

test('only the global manager can test and add a local MikroTik',async()=>{
  fixture.scoped=true;
  expect((await testApi(make('POST',localRouter()))).status).toBe(403);
  expect((await POST(make('POST',localRouter()))).status).toBe(403);
  expect((await PUT(make('PUT',{id:'r',secret:crypto.randomUUID()}))).status).toBe(403);
  expect(fixture.probes+fixture.writes+fixture.reloads).toBe(0);
});

test('local clipboard uses one exact placeholder and escapes RouterOS variables',()=>{
  const line=':local hrSecret ""';
  const script=localScriptForCopy(line,'test$host');
  expect(script).toBe(':local hrSecret "test\\$host"');
  expect(()=>localScriptForCopy(line,'test"host')).toThrow();
  expect(()=>localScriptForCopy(line,'line\nbreak')).toThrow();
  expect(()=>localScriptForCopy(line+'\n'+line,fixture.secret)).toThrow();
  expect(()=>localScriptForCopy('#'+line,fixture.secret)).toThrow();
});
