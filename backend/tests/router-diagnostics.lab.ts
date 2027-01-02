// From backend: node node_modules/vitest/vitest.mjs run --config tests/router-diagnostics.lab.config.ts
// Optionally set ROUTER_DIAGNOSTICS_FIXTURES to a temporary directory for the browser test.
// Replace every network, storage and process boundary. Never instantiate the real RouterOS client.
import { beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { POST as status } from '@/app/api/network/routers/status/route';
import { GET } from '@/app/api/network/routers/[id]/diagnostics/route';
import { destinationChecks, inspectRouterOs } from "@/server/services/mikrotik/router-inspection";

const mocks = vi.hoisted(() => ({
  devices:vi.fn(),store:vi.fn(),client:vi.fn(),router: vi.fn(), aggregate: vi.fn(), count: vi.fn(), command: vi.fn(), close: vi.fn(), login: vi.fn(),
  socket: vi.fn(), reachable: true, tool: vi.fn(), scope: vi.fn(), network: true, samples: vi.fn(), provisions:vi.fn(),pending:vi.fn(),manage:false,
}));
vi.mock('node:net', async original => ({
  isIPv4: (await original<typeof import('node:net')>()).isIPv4,
  default: {
    Socket: class {
      handlers = new Map<string, () => void>();
      setTimeout() {}
      destroy() {}
      once(event: string, fn: () => void) { this.handlers.set(event, fn); }
      connect() { mocks.socket(); this.handlers.get(mocks.reachable ? 'connect' : 'timeout')!(); }
    },
  },
}));
vi.mock('@/server/services/network/direct-radius',async original=>({
  ...await original<typeof import('@/server/services/network/direct-radius')>(),pathIssue:async()=>null,
}));
vi.mock('node-routeros', () => ({
  RouterOSAPI: class {
    constructor(opts:unknown){mocks.client(opts)}
    on() {}
    connect = mocks.login;
    write = mocks.command;
    close = mocks.close;
  },
}));
vi.mock('@/server/middleware/api-auth', () => ({
  requirePermission: (key: string) => {
    if (key === 'routers.manage') return {authorized:mocks.manage,userId:'lab'};
    if (key === 'network.view') return {authorized:mocks.network,userId:'lab'};
    expect(key).toBe('routers.view');
    return { authorized: true, userId:'lab', session: {} };
  },
}));
vi.mock('@/server/auth/resolve-operator-scope', () => ({ resolveSessionOperatorScope: mocks.scope }));
vi.mock('@/server/db/client', () => ({
  prisma: {
    router: { findUnique: mocks.router,findMany:mocks.devices },
    sessionObservation:{findMany:async()=>[]},$executeRaw:mocks.store,
    routerProvision: { findMany: mocks.provisions, findFirst: mocks.pending },
    radacct: { aggregate: mocks.aggregate }, $queryRaw: mocks.count,
  },
}));
vi.mock('@/server/services/radius/field-check', () => ({fieldCheck:mocks.samples}));
vi.mock('@/server/services/radius/coa.service', () => ({ isRadclientAvailable: mocks.tool }));
vi.mock('@/server/crypto/secret-vault', () => ({ decryptSecret: (value: string) => value,decryptSecretSafe:(value:string)=>value }));

const device = {
  id: 'router-a', name: 'شبكة ألف', nasname: '192.0.2.5', type: 'mikrotik', port: 8728,
  username: 'lab', password: 'private-password', secret: 'private-secret', authMode: 'radius', isActive: true,
};
const commands = ['/system/identity/print', '/radius/print', '/radius/incoming/print', '/ip/hotspot/profile/print', '/system/resource/print'];
const history = (age: number) => ({ _max: {
  acctupdatetime: new Date(Date.now() - age * 60000), acctstarttime: new Date(Date.now() - 7200000), acctstoptime: null,
} });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.manage=false;
  mocks.scope.mockResolvedValue({ isGlobal: false, allowedRouterIds: [device.id] });
  mocks.router.mockResolvedValue(device);
  mocks.aggregate.mockResolvedValue(history(5));
  mocks.count.mockResolvedValue([]);
  mocks.tool.mockResolvedValue(true);
  mocks.network = true;
  mocks.samples.mockResolvedValue(null);
  mocks.provisions.mockResolvedValue([]);
  mocks.reachable = true;
  mocks.command.mockImplementation(async (cmd: string) => [
    [{ name: 'router-a' }], [{ address: '192.0.2.6', secret: 'raw-secret' }],
    [{ accept: 'yes', port: '3799' }], [{ 'use-radius': 'true' }], [{ version: '7.18.2 (stable)', secret: 'raw-secret' }],
  ][commands.indexOf(cmd)]);
});

async function run(deep: boolean, fixture?: string, expected = 200) {
  const request = new NextRequest('http://localhost/api/network/routers/router-a/diagnostics' + (deep ? '?deep=1' : ''));
  const response = await GET(request, { params: Promise.resolve({ id: device.id }) });
  expect(response.status).toBe(expected);
  const payload = await response.json();
  expect(JSON.stringify(payload)).not.toMatch(/private-password|private-secret|raw-secret/);
  if (fixture && process.env.ROUTER_DIAGNOSTICS_FIXTURES) {
    await writeFile(join(process.env.ROUTER_DIAGNOSTICS_FIXTURES, fixture + '.json'), JSON.stringify(payload));
  }
  return payload.data;
}
const check = (data: { checks: { id: string; status: string; detailAr: string }[] }, id: string) =>
  data.checks.find(row => row.id === id)!;

test('a reachable API cannot turn unconfirmed RADIUS sessions into active ones', async () => {
  const lastReceipt = new Date(Date.now() - 20 * 60000);
  mocks.count.mockResolvedValue([{ip:device.nasname, opened:98n, recent:0n, lastReceipt}]);
  const report = await run(false);
  expect(report.connectionReport).toMatchObject({sessions:0, stale:98, receiptWindowMinutes:15,
    lastReceipt:lastReceipt.toISOString()});
  expect(report.radiusAccounting).toMatchObject({state:'degraded', activeSessionsCount:0, staleSessionsCount:98});
});

test('diagnostics report the observed service windows instead of a flat fallback', async () => {
  const row = {ip:device.nasname, opened:2n, recent:0n, lastReceipt:new Date(Date.now() - 20 * 60000),
    minWindowSeconds:180n, maxWindowSeconds:180n};
  mocks.count.mockResolvedValue([row]);
  const report = await run(false);
  expect(report.connectionReport).toMatchObject({receiptWindowMinutes:3});
  expect(check(report, 'accounting_health').detailAr).toContain('180');
  mocks.count.mockResolvedValue([{...row,maxWindowSeconds:900n}]);
  expect((await run(false)).connectionReport).toMatchObject({
    receiptWindowMinutes:null, minWindowSeconds:180, maxWindowSeconds:900,
  });
});

test('TCP alone proves neither API auth nor RADIUS auth or CoA readiness', async () => {
  const data = await run(false, 'basic');
  expect(data.api).toMatchObject({ tcpReachable: true, state: 'untested', authenticationVerified: false, lastSuccessAt: null });
  expect(data.radiusAuth.state).toBe('untested');
  expect(data.coa.state).toBe('untested');
  expect(check(data, 'coa_readiness').status).toBe('untested');
  expect(mocks.login).not.toHaveBeenCalled();
  expect(mocks.command).not.toHaveBeenCalled();
});

test('local controls exclude remote sites and reveal only current actor undo eligibility',async()=>{
  mocks.router.mockResolvedValue({...device,ports:1812});
  expect((await run(false)).connectionReport.localProfiles).toBe(false);
  mocks.scope.mockResolvedValue({isGlobal:true});
  const entry={state:'LAN_APPLIED',actorId:'lab',expiresAt:new Date(Date.now()+60000)};
  mocks.provisions.mockResolvedValue([entry,{...entry,actorId:'another'},{...entry,expiresAt:new Date(0)}]);
  const report=(await run(false)).connectionReport;
  expect(report.localProfiles).toBe(true);
  expect(report.history.map((h:{canUndo:boolean})=>h.canUndo)).toEqual([true,false,false]);
  expect(JSON.stringify(report.history)).not.toMatch(/actorId|expiresAt|another/);
  const pending={...entry,state:'LAN_REVIEW'};
  mocks.provisions.mockResolvedValue([pending,{...pending,actorId:'another'},
    {...pending,state:'LAN_RUNNING',expiresAt:new Date(0)},{...pending,state:'LAN_RECOVERABLE'}]);
  const recovery=(await run(false)).connectionReport.history;
  expect(recovery.map((h:{canReview?:boolean})=>h.canReview)).toEqual([true,false,false,undefined]);
  expect(recovery[3].canUndo).toBe(true);
  expect(JSON.stringify(recovery)).not.toMatch(/actorId|expiresAt|another|snapshot/);
  mocks.router.mockResolvedValue({...device,ports:1812,remoteSites:[{kind:'v7',onboardingMode:'remote'}]});
  expect((await run(false)).connectionReport.localProfiles).toBe(false);
});

test('a pending review survives twenty newer previews and cannot leak to scoped staff',async()=>{
  mocks.router.mockResolvedValue({...device,ports:1812});
  mocks.provisions.mockImplementation(async()=>Array.from({length:20},(_,i)=>({id:'preview-'+i,state:'LAN_PREVIEW'})));
  await run(false);
  expect(mocks.pending).not.toHaveBeenCalled();
  mocks.scope.mockResolvedValue({isGlobal:true});
  mocks.pending.mockResolvedValue({id:'paused',actorId:'lab',state:'LAN_RUNNING',expiresAt:new Date(Date.now()+60000)});
  const report=(await run(false)).connectionReport;
  expect(mocks.pending).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({routerId:device.id,actorId:'lab',intent:'local-hotspot'}),
  }));
  expect(report.history.at(-1)).toEqual({id:'paused',state:'LAN_RUNNING',canReview:true});
});
test('four failed commands and a 31-minute-old packet never pass, even with zero stale open sessions', async () => {
  mocks.command.mockRejectedValue(new Error('private-password'));
  mocks.aggregate.mockResolvedValue(history(31));
  const data = await run(true, 'failed');
  expect(data.routerOsInspection).toMatchObject({
    state: 'failed', ok: false, completed: 0, identity: null, radiusEntriesCount: null, hotspotRadiusProfilesCount: null,
  });
  expect(data.routerOsInspection.readings.map((r: { state: string }) => r.state)).toEqual(Array(4).fill('failed'));
  expect(data.api.state).toBe('degraded');
  expect(data.radiusAccounting.state).toBe('degraded');
  expect(check(data, 'accounting_health').status).toBe('warn');
  expect(check(data, 'routeros_readonly').status).toBe('fail');
  expect(data.overallSummaryAr).toContain('تعذّرت جميع');
  expect(mocks.command.mock.calls.map(args => args[0])).toEqual(commands);
  expect(mocks.close).toHaveBeenCalledOnce();
});

test('partial result distinguishes a valid empty list, an unsupported command and malformed data', async () => {
  mocks.command.mockResolvedValueOnce([{ name: 'router-a' }]).mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ accept: 'unknown' }]).mockRejectedValueOnce(new Error('no such command'));
  const data = await run(true, 'partial');
  expect(data.routerOsInspection).toMatchObject({
    state: 'partial', ok: false, completed: 2, radiusEntriesCount: 0, incomingCoaEnabled: null, hotspotRadiusProfilesCount: null,
  });
  expect(check(data, 'routeros_readonly').status).toBe('warn');
  expect(check(data, 'routeros_incoming').status).toBe('fail');
  expect(check(data, 'routeros_hotspot')).toMatchObject({ readingState: 'unsupported' });
  expect(data.coa.state).toBe('untested');
  expect(data.overallSummaryAr).toContain('نجحت 2 من 4');
});

test('all read-only settings can be inspected without claiming a live RADIUS test', async () => {
  mocks.aggregate.mockResolvedValue({ _max: { ...history(90)._max, acctstoptime: new Date() } });
  const data = await run(true, 'complete');
  expect(data.routerOsInspection).toMatchObject({ ok: true, state: 'complete', completed: 4, incomingCoaPort: 3799, version: '7.18.2' });
  expect(check(data, 'accounting_health').status).toBe('pass');
  expect(data.radiusAuth.state).toBe('untested');
  expect(data.noProductionMutation).toBe(true);
  expect(data.readOnly).toBe(true);
  expect(mocks.command.mock.calls.map(args => args[0])).toEqual(commands);
  expect(mocks.close).toHaveBeenCalledOnce();
});

test('restricted or unexpected version data never invalidates the other readings or leaks resource fields', async () => {
  const settings = mocks.command.getMockImplementation()!;
  for (const resource of [null, '7.1 secret=raw-secret', 'private-password']) {
    mocks.command.mockImplementation(async (cmd: string) => {
      if (cmd !== '/system/resource/print') return settings(cmd);
      if (resource === null) throw Error('not supported');
      return [{ version: resource }];
    });
    const data = await run(true);
    expect(data.routerOsInspection).toMatchObject({ ok: true, version: null });
    expect(check(data, 'routeros_version').status).toBe('untested');
    expect(mocks.command).toHaveBeenLastCalledWith('/system/resource/print', ['=.proplist=version']);
  }
});

test('a failed accounting read cannot turn into a measured zero', async () => {
  mocks.aggregate.mockRejectedValue(new Error('offline'));
  mocks.count.mockRejectedValue(new Error('offline'));
  const data = await run(false, 'no-history');
  expect(check(data, 'accounting_health').status).toBe('fail');
  expect(data.radiusAccounting).toMatchObject({ state: 'untested', activeSessionsCount: null, staleSessionsCount: null });
});

test('unreachable, unsupported and out-of-scope devices never receive commands', async () => {
  mocks.reachable = false;
  expect((await run(true)).routerOsInspection.state).toBe('failed');
  mocks.router.mockResolvedValue({ ...device, type: 'other' });
  expect((await run(true)).routerOsInspection.state).toBe('unsupported');
  mocks.scope.mockResolvedValue({ isDenied: true, allowedRouterIds: [] });
  await run(true, undefined, 403);
  expect(mocks.socket).toHaveBeenCalledOnce();
  expect(mocks.router).toHaveBeenCalledTimes(2);
  expect(mocks.login).not.toHaveBeenCalled();
  expect(mocks.command).not.toHaveBeenCalled();
});

test('a different incoming port is a warning even with radclient installed', async () => {
  mocks.router.mockResolvedValue({ ...device, coaPort: 1700 });
  const data = await run(true);
  expect(data.coa.state).toBe('untested');
  expect(check(data, 'coa_readiness')).toMatchObject({ status: 'warn', detailAr: expect.stringMatching(/3799.*1700/) });
});

test('latest evidence is scoped and truncation cannot show a stale success', async () => {
  const samples = [{source:device.nasname,status:'active'}, {source:device.nasname,status:'rejected',label:'رفض موثق'}];
  mocks.samples.mockResolvedValue({samples,truncated:false});
  mocks.reachable = false;
  expect((await run(false)).connectionReport.authState).toBe('متصل جزئيًا');
  mocks.samples.mockResolvedValue({samples,truncated:true});
  expect((await run(false)).connectionReport.authState).toBe('تعذر التحقق');
  mocks.network = false;
  expect((await run(false)).connectionReport.accounting).toBe('تعذر التحقق');
  expect(mocks.samples).toHaveBeenCalledTimes(2);
});

const expected={source:'10.34.0.1',server:'10.34.0.3',backup:'10.34.0.4',service:'both',auth:1812,acct:1813};
const entry={address:expected.server,'src-address':expected.source,service:'hotspot,ppp',
  'authentication-port':'1812','accounting-port':'1813',disabled:'no'};
test('each destination and service is independent from packet evidence',()=>{
  expect(destinationChecks([entry],expected).map(r=>r.status)).toEqual(['pass','pass','warn','warn']);
  for(const corrupt of [{'src-address':'10.34.0.5'},{disabled:'yes'},{'authentication-port':'1813'}]){
    expect(destinationChecks([{...entry,...corrupt}],expected)[0].status).toBe('warn');
  }
  expect(destinationChecks([entry,entry],expected)[0].detailAr).toContain('أكثر من وجهة');
});
test.each([
  ['00:05:00','300s','pass','pass'],
  ['5m0s','1m','pass','warn'],
  ['received','00:00:00','warn','warn'],
  ['1m','5m','warn','pass'],
  ['5m','raw-secret','pass','warn'],
])('profile cadence for PPP %s and Hotspot %s is independently inspected',async(ppp,hotspot,pStatus,hStatus)=>{
  mocks.command.mockImplementation(async(cmd:string)=>{
    if(cmd==='/ppp/aaa/print')return [{'use-radius':'yes',accounting:'yes','interim-update':ppp}];
    if(cmd==='/ip/hotspot/profile/print')return [{'use-radius':'yes','radius-accounting':'yes','radius-interim-update':hotspot}];
    return [];
  });
  const data=await inspectRouterOs({host:expected.source,port:8729,username:'lab',password:'private-password',expected},[]);
  expect(data.observations.find(r=>r.id==='ppp_cadence')?.status).toBe(pStatus);
  expect(data.observations.find(r=>r.id==='hotspot_cadence')?.status).toBe(hStatus);
  expect(JSON.stringify(data)).not.toContain('raw-secret');
  expect(mocks.command.mock.calls.every(([cmd])=>cmd.endsWith('/print'))).toBe(true);
});
test('optional time, PPP and profile readings omit raw secrets and never mutate settings',async()=>{
  mocks.command.mockImplementation(async (cmd:string)=>{
    const fixtures:Record<string,object> = {
      '/system/ntp/client/print':{enabled:'yes',status:'synchronized'},
      '/ip/hotspot/profile/print':{'use-radius':'yes','radius-accounting':'yes'},
      '/ppp/aaa/print':{'use-radius':'yes',accounting:'no'},
      '/radius/print':entry,
    };
    return [{...fixtures[cmd],secret:'raw-secret'}];
  });
  const data=await inspectRouterOs({host:expected.source,port:8729,username:'lab',password:'private-password',expected},[]);
  expect(data.observations.find(r=>r.id==='time_sync')?.status).toBe('pass');
  expect(data.observations.find(r=>r.id==='ppp_accounting')?.status).toBe('warn');
  expect(data.observations.find(r=>r.id==='hotspot_accounting')?.status).toBe('untested');
  expect(JSON.stringify(data)).not.toContain('raw-secret');
  for(const [cmd,args] of mocks.command.mock.calls){
    expect(cmd.endsWith('/print')).toBe(true);
    expect(args[0]).toMatch(/^=\.proplist=/);
    expect(args[0]).not.toMatch(/secret|password/);
  }
});

test('AWS PPP evidence is distinct from WireGuard, IPsec and actual RouterOS inspection', async () => {
  const site = { kind:'v6_l2tp', onboardingMode:'aws_management_only', routerOsVersion:'6.49.17',
    lastReturnRouteOk:true, lastHandshakeAgeSec:null, lastVerifiedAt:new Date() };
  mocks.router.mockResolvedValue({...device,remoteSites:[site]});
  expect((await run(false)).connectionReport).toMatchObject({tunnel:'متصل جزئيًا',tunnelNote:expect.stringContaining('PPP'),
    declaredVersion:'6.49.17',version:null});
  mocks.router.mockResolvedValue({...device,remoteSites:[{...site,lastReturnRouteOk:false}]});
  expect((await run(false)).connectionReport.tunnel).toBe('تعذر التحقق');
  mocks.router.mockResolvedValue({...device,remoteSites:[{...site,onboardingMode:'management_only',lastHandshakeAgeSec:1}]});
  expect((await run(false)).connectionReport).toMatchObject({tunnel:'متصل جزئيًا',tunnelNote:expect.stringContaining('البوابة')});
});
test('recorded handshake also ages after verification and future timestamps are not trusted',async()=>{
  for(const [seconds,age,tunnel] of [[30,10,'يعمل'],[30,160,'تعذر التحقق'],[240,1,'لم يتم اختباره'],[-100,1,'لم يتم اختباره']] as const){
    mocks.router.mockResolvedValue({...device,remoteSites:[{kind:'v7',onboardingMode:'aws_pinned_manual',
      lastReturnRouteOk:true,lastHandshakeAgeSec:age,lastVerifiedAt:new Date(Date.now()-seconds*1000)}]});
    expect((await run(false)).connectionReport.tunnel).toBe(tunnel);
  }
});

test('observed NAS requires scoped evidence and never returns another source or the declared attribute',async()=>{
  const row={source:device.nasname,status:'rejected',differentAddress:true,declared:'private-declared-ip'};
  mocks.samples.mockResolvedValue({samples:[row]});
  const report=(await run(false)).connectionReport;
  expect(report.packetEvidence).toEqual({state:'OBSERVED',source:device.nasname,declared:'DIFFERENT'});
  expect(JSON.stringify(report)).not.toContain('private-declared-ip');
  mocks.samples.mockResolvedValue({samples:[{...row,source:'192.0.2.22'}]});
  expect((await run(false)).connectionReport.packetEvidence).toEqual({state:'NOT_SEEN',declared:'UNKNOWN'});
  mocks.samples.mockResolvedValue({samples:[row],truncated:true});
  expect((await run(false)).connectionReport.packetEvidence.state).toBe('UNAVAILABLE');
  mocks.network=false;
  expect((await run(false)).connectionReport.packetEvidence.state).toBe('UNAVAILABLE');
});

test('manual LAN management requires both global scope and permission, and never probes an unlinked API',async()=>{
  const updatedAt=new Date();
  const manual={...device,username:null,password:null,nasname:'10.0.0.3',ipAddress:'10.0.0.3',remoteSites:[],
    updatedAt,ports:1812,connection:{method:'LAN_DIRECT',service:'hotspot',managed:false,revision:1,
      source:'10.0.0.3',serverIp:'10.0.0.2',accountingPort:1813,syncedAt:updatedAt}};
  mocks.router.mockResolvedValue(manual);
  expect((await run(false)).connectionReport.apiManagement).toBeNull();
  mocks.scope.mockResolvedValue({isGlobal:true});
  expect((await run(false)).connectionReport.apiManagement).toBeNull();
  mocks.manage=true;
  const report=(await run(true)).connectionReport;
  expect(report.apiManagement).toEqual({expectedUpdatedAt:updatedAt.toISOString()});
  expect(report.management).toBe('غير مطلوب');
  expect(report.localProfiles).toBe(false);
  mocks.router.mockResolvedValue({...manual,vpnClientId:'vpn'});
  expect((await run(false)).connectionReport.apiManagement).toBeNull();
  expect(mocks.socket).not.toHaveBeenCalled();
  expect(mocks.login).not.toHaveBeenCalled();
});

test('API outage preserves a scoped accept and never links another session timestamp to it',async()=>{
  const nasTime=new Date(Date.now()-2000);
  mocks.aggregate.mockResolvedValue({_max:{acctstarttime:nasTime}});
  mocks.reachable=false;
  const sample={source:device.nasname,status:'missing',label:'قبول بلا محاسبة مرتبطة',lastReading:null};
  mocks.samples.mockResolvedValue({samples:[sample]});
  const report=(await run(true)).connectionReport;
  expect(report).toMatchObject({management:'تعذر التحقق',authState:'يعمل',attemptStatus:'missing',accountingTime:null,
    lastNasAccountingAt:nasTime.toISOString(),managementHint:expect.stringContaining('بشكل مستقل')});
  const linked=new Date(Date.now()-42000);
  mocks.samples.mockResolvedValue({samples:[{...sample,status:'active',lastReading:linked}]});
  expect((await run(false)).connectionReport.accountingTime).toBe(linked.toISOString());
  mocks.samples.mockResolvedValue({samples:[{...sample,source:'10.0.0.15',decision:'foreign',ack:true}]});
  const foreign=(await run(false)).connectionReport;
  expect(foreign).toMatchObject({attemptStatus:null,accountingTime:null});
  expect(foreign.decision).toBeUndefined();
  expect(foreign.ack).toBeUndefined();
});

test('direct managed probes never downgrade to cleartext or assume the NAS address is the API host',async()=>{
  const local={...device,ipAddress:'10.0.0.3',nasname:'10.0.0.8',port:8729,remoteSites:[],connection:{
    managed:true,source:'10.0.0.8',method:'LAN_DIRECT',serverIp:'10.0.0.2',service:'hotspot',accountingPort:1813}};
  for(const change of [{port:8728},{ipAddress:''},{ipAddress:'192.0.2.5'},{nasname:'10.0.0.9'}]){
    mocks.router.mockResolvedValue({...local,...change});
    const report=(await run(true)).connectionReport;
    expect(report.tcp).toBeNull();
    expect(report.managementHint).toMatch(/8729|NAS/);
  }
  expect(mocks.socket).not.toHaveBeenCalled();
  expect(mocks.login).not.toHaveBeenCalled();
});

const managedRouter={...device,ipAddress:'10.0.1.3',port:8729,nasname:'10.0.1.7',updatedAt:new Date(),
  connection:{managed:true,source:'10.0.1.7'}};
async function pollStatus(router:object){
  mocks.devices.mockResolvedValue([router]);
  const response=await status(new NextRequest('https://admin.test/api/network/routers/status',{
    method:'POST',body:JSON.stringify({routerIds:[device.id,device.id]}),
  }));
  expect(response.status).toBe(200);
  const payload=await response.json();
  expect(JSON.stringify(payload)).not.toMatch(/private-password|private-secret/);
  return payload.statusMap[device.id];
}
test('manual or insecure local records cannot open a monitoring session or generate failure alerts',async()=>{
  for(const override of [{connection:{...managedRouter.connection,managed:false}},{port:8728},{ipAddress:'127.0.0.1'}]){
    expect(await pollStatus({...managedRouter,...override})).toMatchObject({state:'unsupported',
      online:null,alertAction:'suppress',lastSuccessfulAt:null});
  }
  expect(mocks.client).not.toHaveBeenCalled();
  expect(mocks.store).not.toHaveBeenCalled();
});
test('management monitoring requests two fields only over trusted TLS and masks the saved password',async()=>{
  mocks.command.mockResolvedValueOnce([{name:'device private-password'}]).mockResolvedValueOnce([{uptime:'1d'}]);
  expect(await pollStatus(managedRouter)).toMatchObject({state:'ready',uptime:'1d'});
  expect(mocks.client).toHaveBeenCalledWith(expect.objectContaining({host:managedRouter.ipAddress,port:8729,tls:{rejectUnauthorized:true}}));
  expect(mocks.command.mock.calls).toEqual([['/system/identity/print',['=.proplist=name']],['/system/resource/print',['=.proplist=uptime']]]);
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.store).toHaveBeenCalledOnce();
});
test.each([['ERR_TLS_CERT_ALTNAME_INVALID','شهادة'],['CANTLOGIN','حساب'],['ETIMEDOUT','مهلة']])(
  '%s never implies a router outage or a RADIUS failure',async(code,hint)=>{
    mocks.login.mockRejectedValueOnce(Object.assign(new Error('private-secret'),{code}));
    const reading=await pollStatus(managedRouter);
    expect(reading).toMatchObject({state:'failed',online:null,reachable:null,lastSuccessfulAt:null});
    expect(reading.health.reasons[0]).toContain(hint);
    expect(mocks.close).toHaveBeenCalledOnce();
  });
