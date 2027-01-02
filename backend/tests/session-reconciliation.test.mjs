import * as testLogger from '../src/server/logger.ts';
import * as errorUtils from '../src/lib/error-utils.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { sessionSyncResponse } from '../src/server/services/radius/session-sync-response.ts';

const nas = { id: 'one', name: 'first', addresses: ['192.0.2.1'] };
const other = { id: 'two', name: 'second', addresses: ['192.0.2.2'] };
const clock = () => new Date('2026-01-01T12:00:00Z');

const target = load('../src/server/services/radius/target.ts', {
  '@/server/auth/tenant-scope': {}, '@/server/db/client': {},
});
const { reconcilePppoeSessions } = load('../src/server/services/radius/pppoe-session-sync.ts', { './target': target });

function reconcile(db, routers, read) {
  return reconcilePppoeSessions(db, async id => [...await read(id)].map(username => ({username})),
    { routerIds: routers.map(r => r.id) });
}

function row(id, overrides = {}) {
  return {
    radacctid: BigInt(id), username: 'u' + id, nasipaddress: nas.addresses[0],
    acctuniqueid: 'a' + id, acctsessionid: 's' + id, acctstoptime: null,
    acctstarttime: new Date('2026-01-01T11:00:00Z'), acctupdatetime: new Date('2026-01-01T11:44:59Z'),
    acctsessiontime: 2700, acctinputoctets: 9007199254740993n, acctoutputoctets: 0n, ...overrides,
  };
}

// Apply the query predicates to mutable data so interim packets and Stops
// arriving during the RouterOS read can be represented independently.
function fixture(rows) {
  const reads = [], writes = [];
  const db = {
    $queryRaw: async () => [{ observed: clock() }],
    $transaction: async fn => fn(db),
    activityLog: {create:async ({data})=>assert.equal(data.action,"SESSION_RECONCILED")},
    router: { findMany: async () => [nas,other].map(r => ({
      ...r, nasname: r.addresses[0], isActive: true, authMode: 'radius', updatedAt: clock(),
    })) },
    radacct: {
      findFirst: async () => rows.length ? { radacctid: rows.at(-1).radacctid } : null,
      findMany: async ({ where, take, select, orderBy }) => {
        if(where.radacctid.in) return rows.filter(r => where.radacctid.in.includes(r.radacctid) &&
          r.acctstoptime===where.acctstoptime && r.acctterminatecause===where.acctterminatecause);
        reads.push({ take, orderBy });
        return rows.filter(s => s.acctstoptime === where.acctstoptime && where.nasipaddress.in.includes(s.nasipaddress)
          && s.radacctid > where.radacctid.gt && s.radacctid <= where.radacctid.lte)
          .slice(0, take).map(s => Object.fromEntries(Object.keys(select).map(k => [k, s[k]])));
      },
      updateMany: async ({ where, data }) => {
        writes.push(where);
        const matching = rows.filter(s => s.acctstoptime === where.acctstoptime && where.OR.some(pred =>
          Object.entries(pred).every(([key, value]) => s[key] === value)));
        matching.forEach(s => Object.assign(s, data));
        return { count: matching.length };
      },
    },
    pppoeUser: {
      findMany: async ({ where }) => where.username.in.filter(name => name !== 'orphan')
        .map(username => ({ username, connectionType: 'PPPOE', routerId: username === 'misassigned' ||
          rows.find(r => r.username === username)?.nasipaddress === other.addresses[0] ? other.id : nas.id })),
    },
    hotspotVoucher: { findMany: async () => [{ code: 'voucher' }] },
  };
  return { db, reads, writes };
}

test('pagination reaches stale sessions beyond the first 500, without polling per page', async () => {
  const rows = Array.from({ length: 551 }, (_, i) => row(i + 1));
  const { db, reads, writes } = fixture(rows);
  const active = new Set(rows.slice(0, 500).map(r => r.username));
  let calls = 0;
  const result = await reconcile(db, [nas], async () => ++calls && active);
  assert.equal(calls, 2);
  assert.deepEqual(reads.map(r => [r.take, r.orderBy.radacctid]), [[500, 'asc'], [500, 'asc']]);
  assert.equal(result.total, 551);
  assert.equal(result.synced, 500);
  assert.equal(result.closed, 51);
  assert.deepEqual(writes.map(w => w.OR.length), [50, 1]);
  assert.equal(rows[499].acctstoptime, null);
  assert.deepEqual(rows[550].acctstoptime, clock());
});

test('new starts, late starts on another NAS, racing updates and Stops never become cron closures', async () => {
  const rows = [row(1), row(2), row(3), row(4), row(5)];
  const { db, writes } = fixture(rows);
  let polls = 0;
  const result = await reconcile(db, [nas, other], async id => {
    if (id !== nas.id) return new Set();
    if (++polls === 1) {
      rows[0].acctupdatetime = clock();
      rows[1].acctinputoctets++;
      rows[2].acctstoptime = new Date('2026-01-01T11:59:30Z');
      rows.push(row(6, { acctstarttime: clock() }), row(7, { nasipaddress: other.addresses[0] }));
    }
    return new Set(polls === 2 ? ['u4'] : []);
  });
  assert.equal(result.closed, 1);
  assert.equal(result.skipped, 3);
  assert.equal(result.synced, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual(rows.filter(r => r.acctterminatecause).map(r => r.username), ['u5']);
  assert.equal(rows[2].acctstoptime.getUTCSeconds(), 30);
});

test('grace period, missing timestamps, orphans, vouchers and mismatched owners stay untouched', async () => {
  const rows = [
    row(1, { acctstarttime: null }), row(2, { acctstarttime: clock() }), row(3, { acctupdatetime: clock() }),
    row(4, { username: 'orphan' }), row(5, { username: 'voucher' }), row(6, { username: 'misassigned' }),
    row(7, { acctstarttime: new Date(+clock() - 299000) }), row(8, { acctupdatetime: new Date(+clock() - 300000) }),
  ];
  const { db, writes } = fixture(rows);
  const result = await reconcile(db, [nas], async () => new Set());
  assert.equal(result.skipped, rows.length);
  assert.equal(result.orphaned, 1);
  assert.equal(result.closed, 0);
  assert.equal(writes.length, 0);
});

test('failure in either poll preserves that NAS while a healthy router can complete', async () => {
  for (const failAt of [1, 2]) {
    const rows = [row(1), row(2, { nasipaddress: other.addresses[0] })];
    const { db } = fixture(rows);
    let polls = 0;
    const pppoe = await reconcile(db, [nas, other], async id => {
      if (id === nas.id && ++polls === failAt) throw Error('offline');
      return new Set();
    });
    assert.equal(rows[0].acctstoptime, null);
    assert.deepEqual(rows[1].acctstoptime, clock());
    assert.equal(pppoe.succeeded, 1);
    assert.equal(pppoe.failed, 1);
    assert.equal(pppoe.closed, 1);
    const { status, body } = await syncRoute(async () => pppoe, [nas,other])('pppoe');
    assert.equal(status, 207);
    assert.equal(body.success, false);
    assert.equal(body.partial, true);
  }
});

function load(file, deps, env = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { process: {env}, exports, Date, Error, URLSearchParams, clearInterval, setTimeout: fn=>fn(), require: key => {
    if (key === '@/server/logger') return testLogger;
    if (key === '@/lib/error-utils') return errorUtils;
    assert.ok(Object.hasOwn(deps, key), key);
    return deps[key];
  } });
  return exports;
}

test('manual session ownership rejects overlapping PPPoE and voucher identities', async () => {
  let card = true, ppp = true;
  const { sessionOwner } = load('../src/server/services/radius/target.ts', {
    '@/server/auth/tenant-scope': { buildPppoeScopeWhere: () => ({ allowed:true, where:{routerId:'r'} }) },
    '@/server/db/client': { prisma: {
      hotspotVoucher: {
        findUnique: async () => card ? {id:'v'} : null,
        findFirst: async ({where}) => card && where.routerId==='r' ? {id:'v'} : null,
      },
      pppoeUser: { findFirst: async () => ppp ? {id:'p'} : null },
    } },
  });
  assert.equal(await sessionOwner({},'r','card'),null);
  ppp = false;
  assert.equal(await sessionOwner({},'r','card'),'hotspot');
  card = false; ppp = true;
  assert.equal(await sessionOwner({},'r','card'),'pppoe');
});

test('hotspot preserves completed batches if a later batch and the final count fail', async () => {
  let batches = 0;
  const cleanup = [];
  const cards = Array.from({length: 500}, (_, id) => ({id: String(id), code: 'v'+id, expiresAt: new Date(Date.now()+600000)}));
  const db = {
    $executeRaw: async sql => { cleanup.push(sql[0]); return 0; },
    hotspotVoucher: {
      findFirst: async () => ({id:'501'}),
      count: async () => { throw Error('private database error'); },
    },
    $transaction: async fn => {
      if (fn.name === 'purgeAttempts') return fn();
      if (++batches === 2) throw Error('private database error');
      const replies = [[{}], cards, [{username:'v1', groupname:'hotspot-a-v1', id:1, value:'10', shared:0n}]];
      return fn({$queryRaw: async () => replies.shift(), $executeRaw: async () => 1});
    },
  };
  const jobs = load('../src/server/cron/voucher-minute.ts', {
    '@/server/db/client': { prisma: db },
    '@prisma/client': { Prisma: { join: items => items, sql: s => s } },
    '@/server/services/cron-lock.service': {
      acquireCronLock: async () => 'fixture', startHeartbeat: () => null, releaseCronLock: async () => {},
    },
    '@/server/services/mikrotik/hotspot-voucher.service': { fetchAllVoucherStatusesFromMikrotik: async () => ({ results: [] }) },
    '@/server/services/voucher-access': { retryRetiredVouchers: async () => {}, disconnectExpiredVoucherSessions: async () => ({disconnected:2}) },
    '@/server/services/voucher-protection': {purgeAttempts: async () => cleanup.push('attempts protected and purged')},
    '@/server/services/radius/hotspot-sync.service': {
      syncVoucherStatusFromRadius: async () => ({ activated: 3, expired: 6, errors: [] }),
    },
  });
  const hotspot = await jobs.runHotspotSync();
  assert.equal(hotspot.expiryAcks,2);
  assert.equal(cleanup.length,2);
  assert.equal(cleanup[0],'attempts protected and purged');
  assert.match(cleanup[1],/DELETE FROM cron_lock WHERE job_key LIKE 'card!_dc!_%' ESCAPE '!'\s+AND expires_at <= UTC_TIMESTAMP\(3\) ORDER BY job_key LIMIT 5000/);
  assert.equal(hotspot.activated, 3);
  assert.equal(hotspot.expired, 6);
  assert.equal(hotspot.timeoutUpdated, 1);
  assert.equal(hotspot.timeoutMissing, 499);
  assert.equal(hotspot.total, null);
  assert.equal(hotspot.errors.length, 2);
  assert.doesNotMatch(JSON.stringify(hotspot), /private database error/);
});

function syncRoute(runPppoeSessionSync, routers = [nas]) {
  const { POST } = load('../src/app/api/sessions/sync/route.ts', {
    'next/server': { NextResponse: { json: (body, { status }) => ({ body, status }) } },
    '@/server/db/client': { prisma:{router:{findMany:async () => routers.map(r => ({...r,authMode:'radius'}))}} },
    '@/server/middleware/api-auth': { requireAnyPermission: async () => ({ authorized: true }) },
    '@/server/auth/resolve-operator-scope': { resolveSessionOperatorScope:async () => ({isGlobal:true}) },
    '@/server/auth/tenant-scope': { intersectRouterScope: () => ({allowed:true,where:{}}) },
    '@/server/cron/additional-jobs': { runPppoeSessionSync },
    '@/server/services/mikrotik/display-sampler': { invalidateDisplaySessions: () => {} },
    '@/server/services/mikrotik/active-sessions.service': {},
    '@/server/services/session-sync-report': { storeSessionObservations: async () => {}, lastSessionObservations: async () => new Map() },
    '@/server/services/radius/session-sync-response': { sessionSyncResponse },
  });
  return type => POST({ nextUrl: new URL('https://example.invalid/api/sessions/sync?type=' + type) });
}

test('sync rejects unknown type and reports complete failure even if the job resolves', async () => {
  let calls = 0;
  const pppoe = { routers: [{ id:nas.id, ok:false }], closed:0, errors:['internal network error'] };
  const send = syncRoute(async () => { calls++; return pppoe; });
  assert.equal((await send('oops')).status, 400);
  assert.equal(calls, 0);
  const failed = await send('pppoe');
  assert.equal(failed.status, 503);
  assert.equal(failed.body.success, false);
  assert.equal(failed.body.partial, false);
  assert.doesNotMatch(JSON.stringify(failed), /internal network error/);
  pppoe.routers = [{id:nas.id,ok:true,active:0,readAt:clock().toISOString()}];
  const warning = await send('pppoe');
  assert.equal(warning.status, 207);
  assert.equal(warning.body.summary.warning, true);
  assert.doesNotMatch(JSON.stringify(warning), /internal network error/);
  pppoe.errors = [];
  const complete = await send('pppoe');
  assert.equal(complete.status, 200);
  assert.equal(complete.body.success, true);
  assert.equal(complete.body.summary.observations[0].active, 0);
});

test('both web controls distinguish complete, partial, failed and unverified legacy responses', async () => {
  const jsx = (type, props) => ({type, ...props});
  for (const type of ['pppoe', 'hotspot']) {
    let resets = 0;
    const replies = [
      { summary: {state:'complete', observations:[]} },
      { summary: {state:'partial', observations:[]} },
      Object.assign(new Error(), { body: {summary: {state:'failed', observations:[]}} }),
      { success: true, result: { [type]: { errors: ['driver error'] } } },
      new Error('offline'),
    ];
    const state = [];
    const { SessionSyncPanel } = load('../../frontend/src/app/admin/sessions/_components/SessionSources.tsx', {
      '@/components/admin/PresenceCoverage': {PresenceCoverage:()=>null},
      '@/components/admin/RadiusReceipts': load('../../frontend/src/components/admin/RadiusReceipts.tsx', {
        'react/jsx-runtime': {jsx, jsxs:jsx, Fragment:'fragment'},
      }),
      'react/jsx-runtime': {jsx, jsxs:jsx, Fragment:'fragment'},
      react: {useState: initial => {
        const key = state.push(initial)-1;
        return [initial, value => {state[key] = value;}];
      }},
      'lucide-react': {}, '@/lib/timezone': {},
      '@/lib/api': {apiAdmin: async (url, options) => {
        assert.equal(url, '/api/sessions/sync?type=' + type);
        assert.equal(options.method, 'POST');
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return reply;
      }},
    });
    const panel = SessionSyncPanel({type, routerId:'', routers:[], onRefresh:() => resets++});
    const button = panel.children[0].children[0].children.find(n => n.type === 'button');
    for (const expected of ['complete', 'partial', 'failed', undefined, undefined]) {
      await button.onClick();
      assert.equal(state[1]?.state, expected);
      assert.equal(Boolean(state[2]), !expected);
      assert.doesNotMatch(JSON.stringify(state), /driver error/);
    }
    assert.equal(resets, 5);
  }
});
test('a recent server receipt or three unelapsed accounting intervals prevent an apparent timeout even with NAS skew', async () => {
  const old=new Date(+clock()-800*3600000);
  const rows=[row(1,{acctstarttime:old,acctupdatetime:old,receivedAt:clock()}),
    row(2,{acctstarttime:old,acctupdatetime:null,receivedAt:old}),
    row(3,{acctinterval:600,receivedAt:new Date(+clock()-600000)}),
    row(4,{acctstarttime:old,acctupdatetime:old,receivedAt:old})];
  const {db}=fixture(rows);
  const r=await reconcile(db,[nas],async()=>['u4']);
  assert.equal(r.closed,1);
  assert.deepEqual(rows.map(x=>!!x.acctstoptime),[false,true,false,false]);
  assert.equal(rows[1].acctupdatetime,null);
  assert.equal(rows[1].acctsessiontime,2700);
});
test('a receipt during the second router read prevents closure even with identical counters',async()=>{
  const rows=[row(1,{receivedAt:new Date(+clock()-910000)})];
  let n=0;
  const result=await reconcile(fixture(rows).db,[nas],async()=>{if(++n===2) rows[0].receivedAt=clock();return [];});
  assert.equal(n,2);
  assert.equal(result.closed,0);
});
test('manual cleanup requires two complete PPP and hotspot reads on the owner, including after prolonged outage',async()=>{
  const {reconcileStaleSessions} = load('../src/server/services/radius/pppoe-session-sync.ts', { './target': target });
  for (const scenario of ['active','lost','other','absent']) {
    const start=new Date(+clock()-800*3600000);
    const rows=[row(1,{username:'voucher',acctstarttime:start,acctupdatetime:null,acctinputoctets:0n,receivedAt:start})];
    const {db}=fixture(rows);
    db.pppoeUser.findMany=async()=>[];
    db.hotspotVoucher.findMany=async()=>[{code:'voucher',routerId:scenario==='other'?'two':'one',createdAt:new Date(0)}];
    let polls=0;
    const result=await reconcileStaleSessions(db,async()=>[],async()=>{
      if(++polls===2 && scenario==='lost')throw Error('timeout');
      return polls===2 && scenario==='active'?[{username:'voucher'}]:[];
    },15);
    assert.equal(result.closed,Number(scenario==='absent'));
    assert.equal(rows[0].acctupdatetime,null);
    assert.equal(rows[0].acctinputoctets,0n);
  }
});

test('configured server grace protects automatic PPPoE sync without treating vouchers as PPP', async()=>{
  const {pppoeGraceMinutes,reconcilePppoeSessions:sync}=load('../src/server/services/radius/pppoe-session-sync.ts',{'./target':target}, {RADIUS_STALE_SESSION_MINUTES:'60'});
  assert.equal(pppoeGraceMinutes(),60);
  assert.equal(pppoeGraceMinutes(''),5);
  for(const value of ['0','10.1','43201','invalid']) assert.equal(pppoeGraceMinutes(value),10080);
  const rows=[row(1,{acctupdatetime:new Date(+clock()-20*60000),acctinterval:300}),
    row(2,{acctstarttime:new Date(+clock()-7200000),acctupdatetime:new Date(+clock()-61*60000),acctinterval:300})];
  const {db}=fixture(rows);
  await sync(db,async()=>[],{routerIds:['one']});
  assert.equal(rows[0].acctstoptime,null);
  assert.deepEqual(rows[1].acctstoptime,clock());
});

test('Hotspot-only NAS never polls PPP, audits only confirmed closures and holds on a revision change',async()=>{
  const {reconcileStaleSessions} = load('../src/server/services/radius/pppoe-session-sync.ts', { './target': target });
  for(const changed of [true,false]){
    const start=new Date(+clock()-3600000);
    const rows=[row(1,{username:'voucher',acctstarttime:start,acctupdatetime:null,receivedAt:start})];
    const {db}=fixture(rows);
    const get=db.router.findMany;
    let revision=1,reads=0,wrong=0;
    db.router.findMany=async()=> (await get()).map(r=>({...r,connection:{source:r.nasname,service:'hotspot',revision}}));
    db.pppoeUser.findMany=async()=>[];
    db.hotspotVoucher.findMany=async()=>[{code:'voucher',routerId:nas.id,createdAt:new Date(+start-5000)}];
    const log=[];
    db.activityLog.create=async({data})=>log.push(data);
    const result=await reconcileStaleSessions(db,async()=>{wrong++;return []},async()=>{
      if(++reads===2&&changed)revision++;
      return [];
    },15,{routerIds:[nas.id],reviewer:{id:'admin',role:'SUPER_ADMIN'}});
    assert.equal(wrong,0);
    assert.equal(reads,2);
    assert.equal(result.closed,changed?0:1);
    assert.equal(log.length,result.closed);
    if(!changed){
      assert.equal(log[0].userId,'admin');
      assert.deepEqual(JSON.parse(log[0].metadata).ids,['1']);
      assert.ok(!log[0].metadata.includes('voucher'));
    }
  }
});

test('an identity boundary before or during double reads protects earlier sessions', async () => {
  for (const before of [true, false]) {
    const rows = [row(1, {receivedAt: new Date('2026-01-01T11:44:59Z')})];
    const {db,writes} = fixture(rows);
    let cutoff = before ? clock() : null;
    db.$queryRaw = async () => [{observed:clock(),cutoff}];
    const result = await reconcile(db, [nas], async () => {cutoff=clock();return new Set()});
    assert.equal(result.closed,0);
    assert.equal(writes.length,0);
    assert.equal(rows[0].acctstoptime,null);
    if (!before) assert.equal(result.failed,1);
  }
});

test('router-scoped preview excludes unrelated and fresh rows, returns the committed prefix on a page fault and retries only open rows', async () => {
  const rows = Array.from({length:501}, (_,i) => row(i+1));
  rows.push(row(502,{receivedAt:clock()}),row(503,{nasipaddress:other.addresses[0]}));
  const {db,writes}=fixture(rows);
  let calls=0,tx=0;
  const read=async id=>{assert.equal(id,nas.id); calls++; return []};
  db.$transaction=async fn=>{ if(++tx===2) throw Error('injected rollback'); return fn(db); };
  const {reconcileStaleSessions}=load('../src/server/services/radius/pppoe-session-sync.ts',{'./target':target});
  const {POST}=load('../src/app/api/freeradius/cleanup-stale/route.ts',{
    '@/server/services/radius/review-queue':{},'@/server/services/radius/intervals':{},
    '@/server/db/client':{prisma:db},'@/server/services/radius/pppoe-session-sync':{},
    'next/server':{NextResponse:Response},
    '@/server/middleware/api-auth':{requirePermission:async()=>({authorized:true,userId:'a',session:{user:{role:'SUPER_ADMIN'}}})},
    '@/server/middleware/operation-access':{requireGlobalOperation:x=>x},
    '@/server/services/radius/stale-sessions':{configuredGrace:()=>15,
      inspectStaleSessions:(minutes,reviewer,routerId,options)=>reconcileStaleSessions(db,read,read,minutes,{...options,routerIds:[routerId],reviewer})},
  });
  const call=body=>POST({text:async()=>JSON.stringify({routerId:nas.id,staleMinutes:15,...body})});
  const preview=await (await call({preview:true})).json();
  assert.equal(preview.opened,502);
  assert.equal(preview.candidates,501);
  assert.equal(calls,0);
  assert.equal(writes.length,0);
  rows.push(row(504));
  const partial=await call({through:preview.through});
  assert.equal(partial.status,207);
  const result=await partial.json();
  assert.equal(result.cleanedStale,500);
  assert.equal(result.partial,true);
  assert.equal(result.remaining,1);
  assert.equal(result.skipped,2);
  assert.equal(calls,4);
  const retry=await (await call(result.retry)).json();
  assert.equal(retry.cleanedStale,1);
  assert.equal(retry.remaining,0);
  assert.equal(calls,8);
  assert.deepEqual(rows.filter(r=>!r.acctstoptime).map(r=>r.username),['u502','u503','u504']);
});

test('session list eligibility is stricter than presence, and never grants control over a roaming or system card', () => {
  const card={routerId:'nas',createdAt:new Date(+clock()-120000)};
  const base={username:'TEST',acctsessionid:'S1',acctuniqueid:'U1',acctstarttime:clock()};
  const reason=(voucher,ppp=null,control=true,unique=true,session=base)=>
    target.sessionDisconnectReason(control,unique,'nas',session,ppp,voucher);
  assert.equal(reason(card),null);
  assert.equal(reason(null,card),null);
  for(const denied of [reason({...card,routerId:null}),reason({...card,routerId:'other'}),reason(null),
    reason(card,card),reason(card,null,false),reason(card,null,true,false),reason(card,null,true,true,{...base,acctstarttime:null})]){
    assert.ok(denied && !denied.includes('TEST'));
  }
});

test('VPN recovery requires a new trusted receipt and no unresolved service, independent of the old 15 minute default', () => {
  const { accountingRecovered } = load('../src/server/services/network/vpn-watchdog.service.ts',{
    'server-only':{},'node:fs/promises':{},'node:path':{},'@prisma/client':{},'../session-freshness':{},
    '@/server/db/client':{},'@/server/crypto/secret-vault':{},'./vpn-ctl.service':{},
  });
  const reported={lastReceipt:1200000,unconfirmed:0};
  assert.equal(accountingRecovered(reported,1200000),false);
  assert.equal(accountingRecovered({...reported,unconfirmed:1},1190000),false);
  assert.equal(accountingRecovered(reported,1190000),true);
  assert.equal(accountingRecovered(reported,0),true);
});
