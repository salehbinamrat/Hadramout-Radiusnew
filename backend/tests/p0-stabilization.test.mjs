import * as errorUtils from '../src/lib/error-utils.ts';
import * as testLogger from '../src/server/logger.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const noop = () => {};
function load(file, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const { outputText, diagnostics } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true }, reportDiagnostics: true,
  });
  assert.equal(diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  const module = { exports: {} };
  const context = { module, exports: module.exports, require: id => {
    if (id === '@/server/logger') return testLogger;
    if (id === '@/server/services/mikrotik/transport') return require('../src/server/services/mikrotik/transport.ts');
    if (id === '@/lib/error-utils') return errorUtils;
    if (id === 'server-only') return {};
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    throw new Error(`Unmocked dependency ${id}`);
  }, console: { log: noop, warn: noop, error: noop }, process, crypto:globalThis.crypto, Date, BigInt, URL, Headers, Set, Map, Promise };
  vm.runInNewContext(outputText, context, { filename: file });
  return module.exports;
}
const guard = load('backend/src/lib/mikrotik-voucher-guard.ts');
const print = load('backend/src/lib/voucher-print-policy.ts');
const quota = load('backend/src/lib/radius-quota.ts');
const reply = { json: (body, options = {}) => ({ body, status: options.status ?? 200, headers: options.headers }) };
const router = { id: 'nas-1', isActive: true, authMode: 'local' };
const account = { accountId: 'local-1', username: 'local-1', accountAuthType: 'local', assignedRouterId: router.id, isRadiusManaged: false };

test('M25 distinguish missing quota, explicit unlimited, exhausted and exact historical print values', () => {
  const output = load('backend/src/server/services/voucher-output.ts', {
    '@/server/db/client': {}, '@prisma/client': {Prisma:{}},
    '@/lib/radius-quota': quota, './voucher-deletion': {voucherInputError: Error},
  });
  for (const unknown of [undefined, -1, NaN, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(quota.formatQuotaBytes(unknown), 'غير موثق');
  }
  const fields = (limit,unit) => output.printFields({
    name:'edition', usage:[limit, 10, 'MINUTES'], validity:[7,'DAYS'], unit,
  });
  assert.equal(fields(null).quota,'غير محدود');
  for(const [limit,expected] of [[null,'غير محدود'],[0,'غير محدود'],[1,'1 ساعة'],[undefined,'غير موثق']]){
    const card=output.printFields({name:'edition',usage:['0',limit,'HOURS'],validity:[3,'DAYS']});
    assert.equal(card.quota,'0 B');
    assert.equal(card.duration,expected);
    assert.equal(card.validity,'3 يوم');
  }
  assert.equal(fields('500000','KB').quota,'500 KB');
  assert.equal(fields('1610612736','GiB').quota,'1.5 GiB');
  assert.equal(fields('0').quota,'0 B');
  for (const invalid of [undefined,'','-1','NaN',1.2,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(fields(invalid).quota,'غير موثق');
  }
  assert.equal(fields('3000000000','MB').quota,'3000 MB');
  assert.equal(fields('3145728000','MiB').quota,'3000 MiB');
  assert.equal(fields('9223372036854775807','B').quota,'9223372036854775807 B');
  const {renderVoucherTemplate}=load('backend/src/lib/utils/templateRenderer.ts');
  const legacy=(printedQuota,usageQuota)=>renderVoucherTemplate("{$vs['quota']}",[{
    code:'0000000001',total:500,profile:{printedQuota,usageQuota},
  }]).trim();
  for(const [value,unit] of [['3000000000','MB'],['3145728000','MiB'],['9223372036854775807','B']]){
    const label=fields(value,unit).quota;
    assert.equal(legacy(label),label);
  }
  assert.equal(legacy(undefined,9223372036854775807n),'9223372036854775807 B');
  assert.equal(legacy(undefined,0n),'0 B');
  assert.equal(legacy(undefined,null),'غير محدود');
  assert.equal(legacy(undefined,Number.MAX_SAFE_INTEGER+1),'غير موثق');
  assert.equal(legacy('<img onerror=alert(1)>'),'غير موثق');

});

test('local writes deny absent ownership, missing scope, missing RADIUS classification and RADIUS accounts', () => {
  for (const candidate of [undefined, null, { ...account, isRadiusManaged: undefined }, { ...account, assignedRouterId: null }, { ...account, accountAuthType: 'radius' }, { ...account, isRadiusManaged: true }]) {
    assert.equal(guard.evaluateLocalHotspotWriteGuard(router, candidate).allowed, false);
    assert.equal(guard.evaluateLocalPppSecretWriteGuard(router, candidate).allowed, false);
  }
  assert.equal(guard.evaluateLocalHotspotWriteGuard(router, account).allowed, true);
});

test('legacy central voucher mutation functions never connect to a router or update data', async () => {
  const service = load('backend/src/server/services/mikrotik/hotspot-voucher.service.ts', { '@/server/db/client': { prisma: new Proxy({}, { get() { throw new Error('unexpected DB access'); } }) } });
  assert.equal((await service.syncVoucherToMikrotik('nas-1', 'v1')).success, false);
  assert.equal((await service.removeVoucherFromMikrotik('nas-1', 'user')).success, false);
  assert.equal((await service.removeBatchVouchersFromMikrotik('nas-1', ['user', 'other'])).failed, 2);
  assert.equal((await service.fetchVoucherStatusFromMikrotik('nas-1')).updated, 0);
  assert.equal((await service.cleanupOrphanedMikrotikUsers('nas-1', { dryRun: false })).removedCount, 0);
});

const noSessions = {
  kind: 'summary', session_count: 0n, identities: 0n, invalid_rows: 0n, active_count: 0n,
  input_count: 0n, output_count: 0n, duration_count: 0n,
  input_bytes: '0', output_bytes: '0', duration_seconds: '0',
};
function usageSnapshot(query) {
  const prisma = {
    $transaction: async (fn, options) => {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return fn({ $queryRaw: query });
    },
  };
  return load('backend/src/server/services/radius/radacct-retention.ts', { '@/server/db/client': { prisma } });
}

test('archive read error propagates and an empty snapshot is not an error', async () => {
  const failed = usageSnapshot(async () => { throw new Error('database unavailable'); });
  await assert.rejects(failed.readVoucherUsageSnapshot('voucher'), /database unavailable/);
  const none = await usageSnapshot(async () => [noSessions]).readVoucherUsageSnapshot('voucher');
  assert.equal(none.archivedUsage.archivedTotalBytes, 0n);
  assert.equal(none.sessionCount, 0);
});

test('live and archive use one parameterized RepeatableRead query; retention cannot delete', async () => {
  let calls = 0;
  const service = usageSnapshot(async (sql, ...args) => {
    calls++;
    assert.match(sql.join('?'), /FROM radacct WHERE username = \?\s+UNION ALL[\s\S]+FROM radacct_usage_archive WHERE username = \?/);
    assert.match(sql.join('?'), /FROM radacct_archive a LEFT JOIN radacct l ON l.acctuniqueid=a.acctuniqueid/);
    assert.match(sql.join('?'), /BINARY a.username<>BINARY \?/);
    assert.match(sql.join('?'), /BINARY l.acctsessionid=BINARY a.acctsessionid/);
    assert.match(sql.join('?'), /WHERE a.username=\? HAVING COUNT/);
    assert.deepEqual(args, ['voucher', 'voucher', 'voucher', 'voucher']);
    return [
      {kind:'archive', archived_total_bytes: 15n, archived_input_bytes: 7n, archived_output_bytes: 8n, archived_session_time: 60},
      {...noSessions, session_count:1n, identities:1n, input_count:1n, output_count:1n,
        duration_count:1n, input_bytes:'9007199254740993', duration_seconds:'1'},
    ];
  });
  const snap = await service.readVoucherUsageSnapshot('voucher');
  assert.equal(snap.archivedUsage.archivedTotalBytes, 15n);
  assert.equal(snap.sessionCount, 1);
  assert.equal(snap.liveUsage.totalInputBytes, 9007199254740993n);
  assert.equal(snap.liveUsage.totalSessionTimeSeconds, 1);
  assert.equal(calls, 1);
  const retained = await service.pruneClosedRadacctHistory({ dryRun: false });
  assert.equal(retained.deletedCount, 0);
  assert.match(retained.skippedReason, /SUSPENDED/);
});

test('voucher status rejects arbitrary code both without session and with unrelated PPPoE session', async () => {
  let queries = 0;
  const route = load('backend/src/app/api/customer/voucher-status/route.ts', { 'next/server': { NextResponse: reply }, '@/server/auth/portal-cookie': { extractPortalToken: (_, headers) => headers.get('authorization') }, '@/server/db/client': { prisma: { customerSession: { findFirst: async ({ where }) => { queries++; assert.equal(where.verified, true); return { userId: 'pppoe-id' }; } }, hotspotVoucher: { findUnique: () => { throw new Error('unauthorized voucher lookup'); } } } } });
  const request = { headers: new Headers(), nextUrl: new URL('https://example.test/api/customer/voucher-status?code=other-user') };
  assert.equal((await route.GET(request)).status, 401);
  assert.equal(queries, 0);
  request.headers.set('authorization', 'token');
  assert.equal((await route.GET(request)).status, 403);
  assert.equal(queries, 1);
});

test('scoped voucher cannot authenticate if NAS is missing or mismatched', () => {
  const base = { code: 'v', status: 'ACTIVE', now: new Date('2026-12-01'), usageQuotaBytes: 1000n, sessions: [], assignedRouterNasIps: ['10.0.0.1'] };
  assert.equal(quota.evaluateVoucherAuthorization(base).allowed, false);
  assert.equal(quota.evaluateVoucherAuthorization({ ...base, requestNasIp: '10.0.0.2' }).allowed, false);
  assert.equal(quota.evaluateVoucherAuthorization({ ...base, requestNasIp: '10.0.0.1' }).allowed, true);
});

test('template selection is per voucher; replacements escape HTML and cannot expand injected placeholders', () => {
  const a = { id: 'a', isActive: true }, b = { id: 'b', isActive: true };
  assert.equal(print.chooseVoucherTemplate(null, a, b).id, 'a');
  assert.equal(print.chooseVoucherTemplate(null, b, a).id, 'b');
  assert.equal(print.chooseVoucherTemplate(a, b, null).id, 'a');
  assert.equal(print.chooseVoucherTemplate(null, { ...a, isActive: false }, b).id, 'b');
  const rendered = print.fillVisualVoucher('{{username}} {{password}} {{qr}}', { username: '<script>{{password}}</script>', password: 'a&b' }, '<img src="data:image/png;base64,AA==">');
  assert.match(rendered, /&lt;script&gt;\{\{password\}\}&lt;\/script&gt;/);
  assert.match(rendered, /a&amp;b/);
  assert.match(rendered, /data:image\/png/);
});

test('admin and agent print rendering use independent profile templates and local QR dependency; agent scope is passed to database', async () => {
  const mk = (code, id, mode) => ({ id:code,profileId:id,code, updatedAt: new Date(code === 'v1' ? 10 : 20), password: 'secret', voucherType: mode, batchCode: 'b', profile: { name: id, sellingPrice: 100, usageQuota: 1000n, voucherTemplateId: id, validityValue: 1, validityUnit: 'DAYS', voucherTemplate: { id, name: id, isActive: true, htmlTemplate: `<div class="hr-voucher-card">${id} {{username}} {{password}} {{qr}}</div>` } }, router: null });
  const calls = [];
  let scope;
  const service = load('backend/src/server/services/voucher-print.service.ts', {
    './voucher-output':load('backend/src/server/services/voucher-output.ts',{
      '@/server/db/client':{prisma:{voucherIssueBatch:{findMany:async()=>[]}}},
      '@prisma/client':{Prisma:{}},'@/lib/radius-quota':quota,'./voucher-deletion':{voucherInputError:Error}
    }),
    '../../lib/print-sheet': load('backend/src/lib/print-sheet.ts',{'node:crypto':require('node:crypto'),'./voucher-sheet.ts':load('backend/src/lib/voucher-sheet.ts')}),
    'node:path':path, 'node:fs/promises':fs.promises,
    'next/server': { NextResponse: reply }, '@/lib/voucher-print-policy': print, '@/lib/radius-quota': quota,
    'qrcode': { toDataURL: async value => { calls.push(value); return 'data:image/png;base64,AA=='; } },
    '@/lib/utils/templateRenderer': load('backend/src/lib/utils/templateRenderer.ts'),
    '@/server/auth/tenant-scope': load('backend/src/server/auth/tenant-scope.ts'),
    './voucher-protection':{protectOutput:async (_tx,rows)=>assert.equal(rows.length,2)},
    '@/server/db/client': { prisma: { $transaction:fn=>fn({}),hotspotVoucher: { findMany: async args => { scope = args.where.agentId; return [mk('v1', 'template-a', 'username_only'), mk('v2', 'template-b', 'different')]; } }, voucherTemplate: { findMany: async ({where}) => Array.from(where.id.in, id => mk('v',id,'same').profile.voucherTemplate), findFirst: async () => null }, company: { findFirst: async () => ({ name: 'Test ISP' }) } } },
  });
  const result = await service.printVoucherHtml({ codes: ['v1', 'v2'], paper: 'a4' }, 'agent-1');
  assert.equal(result.status, 200);
  assert.equal(scope, 'agent-1');
  assert.deepEqual(calls, ['v1', 'v2:secret']);
  assert.match(result.body.html, /template-a v1  <img/);
  assert.match(result.body.html, /template-b v2 secret <img/);
  assert.doesNotMatch(result.body.html, /api\.qrserver\.com/);
  assert.match(result.body.html, /Content-Security-Policy/);
  assert.match(result.body.html, /@font-face\{font-family:Cairo;src:url\(data:font\/ttf;base64,/);
  for (const mm of ['58','80']) {
    const thermal = await service.printVoucherHtml({ codes: ['v1', 'v2'], paper: mm }, 'agent-1');
    assert.equal(thermal.status,200);
    assert.ok(thermal.body.html.includes('width: '+mm+'mm'));
    assert.match(thermal.body.html, /@page \{ size: auto; margin: 0; \}/);
    assert.match(thermal.body.html, /:last-child \{ page-break-after: auto/);
    assert.match(thermal.body.html, /lang="ar" dir="rtl"/);
    const raster = await service.printVoucherHtml({ codes: ['v1', 'v2'], paper: mm, output: 'thermal-raster' }, 'agent-1');
    assert.equal(raster.status, 200);
    assert.equal(raster.body.paper, mm);
    assert.equal(raster.body.count, 2);
    assert.deepEqual([...raster.body.times], [10, 20]);
    assert.equal(raster.headers['Cache-Control'], 'private, no-store');
    const { prefix, parts, suffix } = raster.body;
    assert.equal(prefix + parts.join('\n') + suffix, thermal.body.html);
    assert.match(prefix + parts[0] + suffix, /template-a v1  <img/);
    assert.doesNotMatch(prefix + parts[0] + suffix, /template-b|secret/);
    assert.match(prefix + parts[1] + suffix, /template-b v2 secret <img/);
    assert.doesNotMatch(prefix + parts[1] + suffix, /template-a/);
  }
  const a4 = await service.printVoucherHtml({ codes: ['v1', 'v2'], paper: 'a4', confirmBeforePrint: true }, 'agent-1');
  assert.equal(a4.body.html, result.body.html);
  assert.deepEqual([...a4.body.times], [10, 20]);
  assert.equal(result.body.count, 2);
  assert.equal(result.headers['Cache-Control'], 'no-store');
});

test('accounting retries expired vouchers, targets exact active session and refuses ambiguous NAS', async () => {
  let owner = 'r';
  let calls = [], updates = 0, ambiguous = false, success = true, stale = false, status = 'EXPIRED';
  const cardVersion = new Date('2026-12-13T00:00:00Z');
  const profileVersion = new Date('2026-12-12T00:00:00Z');
  const checkVersion = where => { assert.equal(where.id,'v'); assert.equal(where.status,status); assert.equal(where.updatedAt,cardVersion); assert.equal(where.profile.updatedAt,profileVersion); };
  class Response { constructor(body, options) { this.body = body; this.status = options.status; } static json = reply.json; }
  const adapters = {
    'next/server': { NextResponse: Response }, 'node:net': { isIP: value => value === '10.0.0.1' ? 4 : 0 },
    '@/server/middleware/internal-only': { rejectNonLocal: () => null }, '@/lib/radius-quota': quota,
    '@/server/crypto/secret-vault': { decryptSecret: (v) => v },
    '@/server/services/radius/radacct-retention': { readVoucherUsageSnapshot: async () => ({ liveUsage: {totalBytes:100n,totalSessionTimeSeconds:0}, archivedUsage: { archivedTotalBytes: 0n, archivedSessionTime: 0 } }) },
    '@/server/services/radius/coa.service': { sendDisconnectRequest: async session => { calls.push(session); return { success }; } },
    '@/server/db/client': { prisma: {
      pppoeUser:{findUnique:async()=>null},
      $transaction:async run=>run(adapters['@/server/db/client'].prisma),
      cronLock:{createMany:async()=>({count:1}),updateMany:async()=>({count:1})},
      radiusAttempt:{updateMany:async()=>({count:1})},
      hotspotVoucher: { findUnique: async () => ({ id: 'v', code: 'v', routerId:owner,createdAt:new Date(0), status, updatedAt:cardVersion, profile: { usageQuota: 100n, updatedAt:profileVersion } }), findFirst: async ({where}) => {
      if (where.updatedAt) checkVersion(where);
      else { assert.equal(where.status,'EXPIRED'); assert.equal(where.profile.updatedAt,profileVersion); }
      return stale ? null : {id:'v', code:'v'}; }, updateMany: async ({where,data}) => { updates++; checkVersion(where); assert.equal(data.status,'EXPIRED'); return { count: stale ? 0 : 1 }; } }, radacct: { findMany: async () => [{ username:'v',radacctid:1n,acctuniqueid:'e'.repeat(32),acctstarttime:new Date(2000),nasipaddress: '10.0.0.1', acctsessionid: 'session-1', framedipaddress: '' }] }, router: { findMany: async () => [{ id:'r', coaPort:1700, isActive:true, authMode:'radius', nasname: '10.0.0.1', secret: 'test-secret' }, ...(ambiguous ? [{ nasname: '10.0.0.1', secret: 'other' }] : [])] } } },
  };
  adapters['@/server/services/radius/accounting-dispatch']=load('backend/src/server/services/radius/accounting-dispatch.ts');
  adapters['@/server/services/radius/verified-disconnect']=load('backend/src/server/services/radius/verified-disconnect.ts',adapters);
  const route=load('backend/src/app/api/radius/accounting/route.ts',adapters);
  const request = { json: async () => ({ username: 'v', statusType: 'Interim-Update' }) };
  assert.equal((await route.POST(request)).status, 204);
  assert.equal(calls.length, 1); assert.equal(calls[0].acctSessionId, 'session-1'); assert.equal(calls[0].nasSecret, 'test-secret');
  assert.equal(calls[0].coaPort, 1700);
  owner = 'another';
  assert.equal((await route.POST(request)).status, 503);
  assert.equal(calls.length, 1);
  owner = 'r';
  success = false;
  assert.equal((await route.POST(request)).status, 503);
  ambiguous = true;
  assert.equal((await route.POST(request)).status, 503);
  assert.equal(calls.length, 2); assert.equal(updates, 0);
  // A version mismatch must prevent both the expiry write and NAS disconnect.
  stale = true; ambiguous = false; success = true;
  assert.equal((await route.POST(request)).status,503);
  assert.equal(calls.length,2);
  status = 'ACTIVE';
  assert.equal((await route.POST(request)).status,503);
  assert.equal(updates,1); assert.equal(calls.length,2);
  stale = false;
  assert.equal((await route.POST(request)).status,204);
  assert.equal(updates,2); assert.equal(calls.length,3);
});


test('PPP service helpers reject non-local modes and the real write boundary rejects RADIUS accounts', async () => {
  let connected = false;
  const database = {
    router: {findUnique: async () => ({id:'nas-1', name:'fixture', authMode:'local', isActive:true, ipAddress:'192.0.2.1', username:'fixture', password:'fixture'})},
    radcheck: {findFirst: async () => ({id:1})},
    hotspotVoucher: {findUnique: async () => null},
    pppoeUser: {findUnique: async () => ({id:'u1', routerId:'nas-1', syncedToRadius:true, connectionType:'PPPOE'})},
  };
  const service = load('backend/src/server/services/mikrotik/ppp-secret.service.ts', {
    'node-routeros': {RouterOSAPI: class {constructor(){connected = true; throw new Error('unexpected RouterOS connection');}}},
    '@/server/db/client': {prisma: database}, '@/lib/mikrotik-voucher-guard': guard,
  });
  for (const mode of ['radius', null, undefined, '', 'unknown']) {
    assert.equal(service.shouldCreatePppSecret(mode).shouldCreate, false);
    assert.equal(service.shouldManagePppSecretForSuspend(mode), false);
  }
  assert.equal(service.shouldCreatePppSecret('local').shouldCreate, true);
  assert.equal(service.shouldManagePppSecretForSuspend('local'), true);
  for (const action of ['create','update','delete','enable','disable','rename']) {
    const result = await service.managePppSecret('nas-1', action, {username:'radius-fixture', accountAuthType:'radius'});
    assert.equal(result.success, false);
  }
  assert.equal(connected, false);
});

test('CoA availability uses a bounded shell-free executable probe and fails closed', async () => {
  const calls = [];
  let failed = false;
  const service = load('backend/src/server/services/radius/coa.service.ts', {
    child_process: {execFile: async (...args) => { calls.push(args); if (failed) throw new Error('ENOENT'); return {stdout:'radclient version', stderr:''}; }},
    util: {promisify: fn => fn}, 'fs/promises': {writeFile: async () => {}, unlink: async () => {}},
  });
  assert.equal(await service.isRadclientAvailable(), true);
  assert.equal(calls[0][0], 'radclient');
  assert.equal(calls[0][1].join(','), '-v');
  assert.equal(calls[0][2].timeout, 3000);
  failed = true;
  assert.equal(await service.isRadclientAvailable(), false);
});

test('payroll approval remains an atomic APPROVED-to-PAID transition; duplicate pay is rejected', async () => {
  let state = 'APPROVED', audits = 0;
  const route = load('backend/src/app/api/admin/payroll/periods/[id]/pay/route.ts', {
    'next/server': {NextResponse: reply},
    '@/server/middleware/api-auth': {requirePermission: async permission => {assert.equal(permission,'payroll.approve');return {authorized:true,userId:'fixture'};}},
    '@/server/db/client': {prisma:{payrollPeriod:{findUnique: async () => ({month:'2026-12',_count:{payslips:1}}),updateMany: async ({where,data}) => {
      assert.equal(where.status,'APPROVED'); assert.equal(data.status,'PAID'); assert.ok(data.paidAt instanceof Date); assert.equal('approvedAt' in data,false);
      if (state !== where.status) return {count:0}; state=data.status;return {count:1};
    }}}},
    '@/server/services/kepegawaian.service': {auditKepegawaian: async () => {audits++;}},
  });
  const result = await route.POST({}, {params:Promise.resolve({id:'fixture'})});
  assert.equal(result.status,200);
  assert.equal((await route.POST({}, {params:Promise.resolve({id:'fixture'})})).status,409);
  assert.equal(audits,1);
});


test('RADIUS connection status rejects users without network.view before database or TCP access', async () => {
  for (const status of [401,403]) {
    const route = load('backend/src/app/api/radius/connection-status/route.ts', {
      'next/server': { NextResponse: reply },
      '@/server/middleware/api-auth': { requirePermission: async key => {
        assert.equal(key, 'network.view');
        return { authorized: false, response: { status } };
      }},
      '@/server/db/client': { prisma: new Proxy({}, { get() { throw new Error('unauthorized database access'); } }) },
      '@/server/crypto/secret-vault': { decryptSecretSafe: (v) => v },
      '@/server/auth/resolve-operator-scope': { resolveSessionOperatorScope: async () => ({ isGlobal: true, allowedRouterIds: [] }) },
      '@/server/auth/tenant-scope': { canAccessRouter: () => true },
      net: { Socket: class { constructor() { throw new Error('unauthorized probe'); } } },
    });
    assert.equal((await route.GET({})).status, status);
  }
});

test('external task ownership prevents reset during processing and stale completion', async () => {
  let row = { id: 'pppoe_user:u:sync_radius', entityType:'pppoe_user', entityId:'u', operation:'sync_radius', status:'PROCESSING', lastAttemptAt:new Date(100), retryCount:0, maxRetries:5, payload:{old:true} };
  const matches = where => where.id === row.id && (typeof where.status === 'string' ? row.status === where.status : where.status?.not ? row.status !== where.status.not : where.status?.in ? where.status.in.includes(row.status) : true) && (!where.lastAttemptAt || +where.lastAttemptAt === +row.lastAttemptAt);
  const db = {externalTask:{
    upsert: async ({update}) => {Object.assign(row,update); return row;},
    updateMany: async ({where,data}) => {if(!matches(where)) return {count:0}; Object.assign(row,data);return {count:1};},
    findFirst: async ({where}) => matches(where) ? {...row} : null,
  }};
  const service=load('backend/src/server/services/external-task.service.ts',{'@/server/db/client':{prisma:db},'@prisma/client':{}});
  await assert.rejects(service.enqueueTask(db,'pppoe_user','u','sync_radius',{new:true}),e=>e.code==='EXTERNAL_TASK_BUSY');
  assert.equal(row.status,'PROCESSING');
  assert.equal(row.payload.old,true);
  assert.equal(await service.manualRetryTask(row.id),false);
  assert.equal(await service.markTaskSuccess(row.id,new Date(99),'stale'),false);
  assert.equal(await service.markTaskFailed(row.id,new Date(99),'stale'),false);
  assert.equal(await service.markTaskSuccess(row.id,new Date(100),'ok'),true);
  assert.equal(row.status,'SUCCESS');
  await service.enqueueTask(db,'pppoe_user','u','sync_radius',{new:true});
  assert.equal(row.status,'PENDING');
  assert.equal(row.payload.new,true);
  assert.equal(await service.markTaskSuccess(row.id,new Date(100),'stale'),false);
  assert.equal(await service.manualRetryTask(row.id),false);
  row.status='DEAD';
  assert.equal(await service.manualRetryTask(row.id),false, 'unbound dead task must not replay');
  row.payload={ pppoeUserId:'u', username:'subscriber', routerId:'r', routerRevision:new Date(1).toISOString() };
  assert.equal(await service.manualRetryTask(row.id),true);
  assert.equal(row.status,'PENDING');
});


test('archive rows reject inconsistent, missing, negative or unsafe persisted counters', async () => {
  const valid = {kind:'archive', archived_input_bytes:'9007199254740993',archived_output_bytes:2n,archived_total_bytes:'9007199254740995',archived_session_time:60};
  const read = async rows => (await usageSnapshot(async () => [noSessions,...rows]).readVoucherUsageSnapshot('voucher')).archivedUsage;
  assert.equal((await read([valid])).archivedTotalBytes,9007199254740995n);
  for (const patch of [
    {archived_input_bytes:null}, {archived_input_bytes:-1n},
    {archived_total_bytes:9007199254740996}, {archived_total_bytes:'bad'},
    {archived_total_bytes:0n}, {archived_session_time:-1},
    {archived_session_time:'1.5'}, {archived_session_time:'9007199254740993'},
  ]) await assert.rejects(read([{...valid,...patch}]));
  await assert.rejects(read(null));
  await assert.rejects(read([{...valid, kind:'unknown'}]));
  await assert.rejects(read([valid,valid]));
  assert.equal((await read([])).archivedTotalBytes,0n);
});

test('snapshot rejects ambiguous live session identity and corrupt counters; retains nullable start counters', async () => {
  let rows = [];
  const service = usageSnapshot(async (sql) => {
    const text = sql.join('?');
    assert.match(text, /COUNT\(DISTINCT acctuniqueid\)/);
    assert.match(text, /acctinputoctets < 0 OR acctoutputoctets < 0/);
    return rows;
  });
  const read = () => service.readVoucherUsageSnapshot('voucher');
  const valid = {...noSessions, session_count:2n, identities:2n, output_count:1n, active_count:1n};
  rows = [valid];
  assert.equal((await read()).sessionCount, 2);
  assert.equal((await read()).inputCount, 0);
  assert.equal((await read()).outputCount, 1);
  for (const patch of [{invalid_rows:1n},{identities:1n},{input_bytes:'-1'},{output_bytes:1.5},
    {duration_seconds:-1},{input_count:3n},{active_count:null}]) {
    rows=[{...valid,...patch}]; await assert.rejects(read());
  }
  rows=[]; await assert.rejects(read());
  rows=[valid,valid]; await assert.rejects(read());
  rows=[{...valid,duration_seconds:'1',duration_count:1n},
    {kind:'archive',archived_input_bytes:0n,archived_output_bytes:0n,archived_total_bytes:0n,archived_session_time:Number.MAX_SAFE_INTEGER}];
  await assert.rejects(read(),/Unsafe combined accounting duration/);
  assert.equal((await service.pruneClosedRadacctHistory({dryRun:false})).deletedCount,0);
});

test('authenticated operation limits isolate accounts and quote, issue and print windows', async () => {
  const js = ts.transpileModule(fs.readFileSync(path.join(root, 'backend/src/server/middleware/rate-limit.ts'), 'utf8'),
    { compilerOptions: { target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.CommonJS } }).outputText;
  const api = {};
  let now = 0;
  vm.runInNewContext(js, {
    exports:api, require: id => {
      if (id === 'server-only' || id === '@/lib/proxy-ip') return {};
      throw Error('Redis offline');
    }, setInterval:noop, Date:{now:()=>now},
  });
  for (let i=0;i<5;i++) assert.equal(await api.agentRateLimit('a','issue'),false);
  assert.equal(await api.agentRateLimit('a','issue'),true);
  for (const op of ['quote','print','stock','sell']) assert.equal(await api.agentRateLimit('a',op),false);
  assert.equal(await api.agentRateLimit('b','issue'),false);
  now=60001;
  assert.equal(await api.agentRateLimit('a','issue'),false);
  const auth = load('backend/src/server/middleware/agent-auth.ts', {
    'next/server': { NextResponse: reply },
    '@/server/auth/agent-portal': load('backend/src/server/auth/agent-portal.ts', {
      './portal-cookie': load('backend/src/server/auth/portal-cookie.ts'),
    }),
    '@/server/auth/agent-jwt': {verifyAgentToken: async token=>{
      if (token==='unavailable') throw new Error('fixture');
      return {agentId:'verified'};
    }},
    '@/server/middleware/rate-limit': {agentRateLimit: async(id,op)=>id==='verified' && op==='issue'},
  });
  const request = {headers:new Headers({authorization:'Bearer fixture'})};
  const unavailable = await auth.requireAgentAuth({headers:new Headers({authorization:'Bearer unavailable'})});
  assert.equal(unavailable.authorized,false);
  assert.equal(unavailable.response.status,503);
  const denied = await auth.requireAgentAuth(request,'issue');
  assert.equal(denied.authorized,false);
  assert.equal(denied.response.status,429);
  assert.equal(denied.response.headers['Retry-After'],'60');
  assert.equal((await auth.requireAgentAuth(request,'sell')).authorized,true);
});

test('agent splits conserve the package fee or configured percentage in integer rials',()=>{
  const {allocateCommission,profileTerms}=load('backend/src/server/finance/distribution-terms.ts');
  const root={id:'a',parentShareBps:0};
  const sub={id:'b',parentShareBps:5000,parentAgent:root};
  const pos={id:'c',parentShareBps:2500,parentAgent:sub};
  for(const fixed of [0,1,27,128,999,2147483647]) {
    const fees=allocateCommission(pos,fixed);
    assert.equal(fees.own+fees.parent+fees.principal,fixed);
    assert.equal(fees.principal,Math.floor(fixed/8));
  }
  assert.equal(profileTerms(199,2.5).resellerFee,4);
  for (const p of [-1,100.01,0.001,null,{},'2e1']) assert.equal(profileTerms(1000,p),null);
  for (const p of [0,5,10,12.5,100]) {
    const terms=profileTerms('1000',p);
    assert.equal(terms.resellerFee,p*10);
    assert.equal(terms.costPrice,1000-p*10);
  }
  assert.throws(()=>allocateCommission({...pos,parentShareBps:10001},50));
});

test('provider and authentication failures keep browser subscriptions active', () => {
  const { isExpiredSubscriptionError } = load('backend/src/server/services/push-notification.service.ts', {
    'web-push': {}, '@/server/auth/agent-push-policy': {}, '@/server/auth/agent-devices': {},
    '@/server/db/client': {}, './fcm-push.service': {},
  });
  for (const statusCode of [401, 403, 429, 500, 503, undefined]) {
    assert.equal(isExpiredSubscriptionError({ statusCode, message: 'VAPID expired, upstream not found' }), false);
  }
  assert.equal(isExpiredSubscriptionError({ statusCode: 410 }), true);
  assert.equal(isExpiredSubscriptionError({ status: 404 }), true);
});

test('watchdog diagnostics require a fresh reading and never issue a reboot', async () => {
  const service = load('backend/src/server/antennas/reboot-service.ts', {
    'node:net': {}, ssh2: {}, './policy': {}, './store': {}, './transport': {},
  });
  const now = new Date();
  const latest = { collectedAt: +now, ssh: true, ccq: 64, signal: -50 };
  const node = { state: 'ONLINE', lastSeen: now, latest };
  const read = (overrides, measurements) => service.watchdogReading({ ...node, ...overrides, latest: { ...latest, ...measurements } }, now);
  assert.equal(read({}).ccq, 64);
  assert.equal(read({}, { ccq: 65, signal: -83 }).signal, -83);
  for (const change of [{ ccq: 65 }, { ccq: -1, signal: -200 }, { issue: 'SSH' }, { ssh: false },
    { collectedAt: +now - 901000 }, { collectedAt: +now + 1000 }]) assert.equal(read({}, change), null);
  for (const change of [{ state: 'BLOCKED' }, { state: 'UNREACHABLE' }, { lastSeen: null },
    { maintenanceFrom: new Date(+now - 1), maintenanceTo: new Date(+now + 90000) }]) assert.equal(read(change), null);
  assert.equal(service.computeAntennaHealth({ state: 'UNREACHABLE' }).level, 'offline');
  assert.equal(service.computeAntennaHealth({ state: 'ONLINE', signal: null, ccq: null }).level, 'warning');
  assert.equal(service.runAntennaWatchdogReboots, undefined);
  assert.equal(service.executeAntennaSshAction, undefined);
});

test('cloud diagnostics distinguish unknown data, duplicate NAS, idle and stale accounting', async () => {
  const router = { name:'lab', nasname:'192.0.2.1', isActive:true, coaPort:1700 };
  let routers = [router], reading = null, probes = 0;
  const { runRouterCloudDiagnostics } = load('backend/src/server/services/network/cloud-diagnostics.service.ts', {
    'node:net': { isIPv4: v=>v===router.nasname, createConnection: () => {
      probes++;
      return { setTimeout:noop, destroy:noop, once:(key,cb)=>{ if(key==='connect') cb(); } };
    } },
    './vpn-ctl.service': { runVpnCtl: async()=>({ ok:true, data:{ wgPeer:{online:true}, pingReachable:true, radiusListening:true } }) },
    '@/server/db/client': { prisma: {
      router:{findMany:async()=>routers},
      radacct:{aggregate:async()=>{ if(!reading) throw Error('unavailable'); return reading; }},
    } },
  });
  const run = () => runRouterCloudDiagnostics({ vpnIp:router.nasname });
  const initial = await run();
  assert.equal(initial.overall,'degraded');
  assert.equal(initial.activeSessions,null);
  assert.match(initial.stages[3].detail,/1700.*لم يُختبر/);
  reading = { _count:{_all:0}, _max:{} };
  assert.equal((await run()).activeSessions,0);
  reading = { _count:{_all:1}, _max:{acctupdatetime:new Date(Date.now()-3600000)} };
  assert.equal((await run()).stages[2].status,'warn');
  routers = [router, router];
  assert.equal((await run()).routerName,null);
  assert.equal(probes,3);
  await assert.rejects(runRouterCloudDiagnostics({ vpnIp:'999.0.0.1' }));
});

test('PPPoE ACK leaves accounting to the NAS and only the exact measured Stop counts', async () => {
  const row = { radacctid:1n, acctuniqueid:'one', username:'u', nasipaddress:'192.0.2.2', acctsessionid:'one', framedipaddress:'', acctstarttime:new Date(Date.now()-5000) };
  const router = { id:'r', isActive:true, authMode:'radius', coaPort:1700, secret:'test' };
  let closed, query, writes = 0, calls = 0, matches = [row], ack = true;
  const {disconnectSessions} = load('backend/src/server/services/radius/verified-disconnect.ts', {
    'node:net': require('node:net'),
    '@/server/crypto/secret-vault':{decryptSecret:v=>v},
    '@/server/db/client':{prisma:{router:{findMany:async()=>[router]},radacct:{
      findMany:async()=>matches,
      updateMany:async()=>{writes++;return {count:1};},
      findFirst:async({where})=>{query=where;if(closed instanceof Error) throw closed;return closed;},
    }}},
  });
  const send = async packet => {
    calls++;
    assert.equal(packet.coaPort,1700);
    assert.equal(packet.nasIpAddress,row.nasipaddress);
    return {success:ack};
  };
  const receipts = new Set();
  const run = () => disconnectSessions({username:'u',routerId:'r',createdAt:new Date(0)},send,async()=>true,[row],receipts);
  const stop = { ...row, acctstoptime:new Date(), acctupdatetime:new Date(+row.acctstarttime+1000), acctterminatecause:'Admin-Reset' };
  for (closed of [null, new Error('offline'), {...stop,acctstoptime:null}, {...stop,acctterminatecause:'User-Request'},
      {...stop,acctterminatecause:'NAS-Reboot'}, {...stop,acctterminatecause:'Session-Timeout-Cron'},
      {...stop,acctterminatecause:'Stale-Session-Cleanup'}, {...stop,acctterminatecause:'NAS-Reboot-Cleanup'},
      {...stop,acctstoptime:new Date(0)}, {...stop,acctstoptime:new Date(Date.now()+60000)},
      {...stop,acctupdatetime:new Date(+stop.acctstoptime+1)}, {...stop,username:'U'}, {...stop,acctsessionid:'ONE'}]) {
    receipts.clear();
    assert.equal(await run(),0);
    assert.ok(receipts.has(row.radacctid));
  }
  closed=stop;
  assert.equal(await run(),1);
  assert.deepEqual({...query,acctstoptime:null},{...row,acctstoptime:null});
  assert.deepEqual({...query.acctstoptime},{not:null});
  ack=false;
  receipts.clear();
  assert.equal(await run(),0);
  assert.equal(receipts.size,0);
  const previous=calls;
  matches=[{...row,radacctid:2n}];
  assert.equal(await run(),0);
  matches=[row,row];
  assert.equal(await run(),0);
  assert.equal(calls,previous);
  assert.equal(writes,0);
});

test('MariaDB adapter maps only the admin email index to an email conflict', () => {
  const { isDuplicateAdminEmail } = load('backend/src/server/services/account-email.ts', { zod: require('zod') });
  const duplicate = index => ({ code: 'P2002', meta: { driverAdapterError: { cause: {
    kind: 'UniqueConstraintViolation', constraint: { index },
  } } } });
  assert.equal(isDuplicateAdminEmail(duplicate('admin_users_email_key')), true);
  assert.equal(isDuplicateAdminEmail(duplicate('admin_users_username_key')), false);
  assert.equal(isDuplicateAdminEmail({ code: 'P2002', meta: { target: ['email'] } }), true);
});

test('only a scoped voucher viewer can read a balance, never cached or inferred from a missing row', async () => {
  class ArchiveReviewRequired extends Error {}
  let allowed = false, denied = false, lookups = 0, balanceRight = false;
  const operator = { isGlobal: false, allowedRouterIds: ['west'] };
  const adapters = {
    'next/server': { NextResponse: reply },
    '@/server/middleware/api-auth': { requirePermission: async permission => {
      if (permission === 'vouchers.balance.view') return balanceRight
        ? { authorized: true, session: {} } : { authorized: false, response: { status: 403 } };
      assert.equal(permission, 'vouchers.view');
      return allowed ? { authorized: true, session: {} } : { authorized: false, response: { status: 401 } };
    } },
    '@/server/auth/resolve-operator-scope': { resolveSessionOperatorScope: async () => denied ? { isDenied: true } : operator },
    '@/server/auth/tenant-scope': { intersectRouterScope: s => ({ allowed: s === operator }) },
    '@/server/db/client': { prisma: {} }, '../send-whatsapp/route': {},
    '@/server/services/voucher-deletion': {}, '@/server/services/agent-notification.service': {},
    '@/server/services/radius/radacct-retention': { ArchiveReviewRequired },
    '@/server/services/radius/voucher-balance': { readVoucherBalance: async (_, scope, id) => {
      lookups++;
      assert.equal(scope, operator);
      if (id === 'other') return null;
      if (id === 'archive') throw new ArchiveReviewRequired('private data');
      if (id === 'broken') throw new Error('private data');
      return { remainingBytes: '9007199254740993' };
    } },
  };
  const route = load('backend/src/app/api/hotspot/voucher/[id]/route.ts', adapters);
  const get = id => route.GET({}, { params: Promise.resolve({ id }) });
  assert.equal((await get('card')).status, 401);
  allowed = true;
  assert.equal((await get('card')).status, 403);
  assert.equal(lookups, 0);
  balanceRight = true;
  denied = true;
  assert.equal((await get('card')).status, 403);
  denied = false;
  assert.equal((await get('a/b')).status, 400);
  assert.equal(lookups, 0);
  assert.equal((await get('other')).status, 404);
  const failed = await get('broken');
  assert.equal(failed.status, 503);
  assert.doesNotMatch(JSON.stringify(failed.body), /private data/);
  const ok = await get('card');
  assert.equal(ok.status, 200);
  assert.match(ok.headers['Cache-Control'], /no-store/);
  assert.equal(ok.body.balance.remainingBytes, '9007199254740993');
  assert.equal(lookups, 3);
  const incomplete = await get('archive');
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.headers['Cache-Control'], /no-store/);
  assert.doesNotMatch(JSON.stringify(incomplete.body), /private data/);
});

test('central stock deletion routes never enqueue or invoke RouterOS account cleanup', () => {
  for (const subpath of ['[id]', 'delete-multiple', 'bulk-delete', 'delete-expired', 'removal']) {
    const source = fs.readFileSync(path.join(root, 'backend/src/app/api/hotspot/voucher', subpath, 'route.ts'), 'utf8');
    if(subpath==='removal')assert.match(source,/await voucherRemoval\(/);
    else if(subpath==='[id]')assert.match(source,/status:409/);
    else assert.match(source,/export \{ POST \} from '..\/removal\/route'/);
    assert.doesNotMatch(source,/deleteVoucherSelection\(|deleteMany\(/);
    assert.doesNotMatch(source, /services\/mikrotik|remove\w*Voucher\w*From\w*Mikrotik/);
  }
});

test('the session endpoint rejects a recycled NAS id before sending a command and returns ACK separately', async () => {
  const router = { id: 'west', secret: 'fixture', nasname: '192.0.2.4', isActive: true, authMode: 'radius' };
  const row = { radacctid: 9007199254740993n, acctsessionid:'same', nasipaddress:router.nasname, username:'next' };
  let commands = 0;
  const { POST } = load('backend/src/app/api/sessions/disconnect/route.ts', {
    'next/server': { NextResponse: reply },
    'node-routeros': {},
    '@/server/db/client': { prisma: { router:{ findMany:async()=>[router] }, radacct:{ findMany:async()=>[row] } } },
    '@/server/services/radius/access-policy': { radiusTargetsForScope:async()=>new Map([[router.nasname,router]]) },
    '@/server/services/radius/coa.service': { isRadclientAvailable:async()=>true },
    '@/server/services/radius/verified-disconnect': { disconnectSelectedPppoe:async (id,session,send,owned)=>{
      commands++;
      assert.equal(id,'west');
      assert.equal(session,row);
      assert.equal(await owned(),true);
      return { success:true,disconnectAck:true,adminStopObserved:false };
    } },
    '@/server/services/activity-log.service': { logActivity:async()=>{} },
    '@/server/middleware/api-auth': { requireAnyPermission:async()=>({authorized:true,session:{}}) },
    '@/server/auth/resolve-operator-scope': { resolveSessionOperatorScope:async()=>({}) },
    '@/server/services/radius/target': { sessionOwner:async()=> 'pppoe' },
    '@/server/auth/tenant-scope': { intersectRouterScope:()=>({allowed:true,where:{id:'west'}}) },
    '@/server/services/mikrotik/display-sampler': {},
    '@/server/crypto/secret-vault': {},
  });
  const action = (rowIds, sessionIds=['same']) => POST({json: async()=>({routerId:'west',sessionIds,rowIds})});
  for (const invalid of [[],[null],[1],[''],['1','2'],null]) assert.equal((await action(invalid)).status,400);
  assert.equal((await action(['1','2'],['same','same'])).status,400);
  assert.equal((await action(undefined)).body.success,false);
  assert.equal((await action(['9007199254740992'])).body.success,false);
  assert.equal((await action([String(row.radacctid)],['SAME'])).body.success,false);
  assert.equal(commands,0);
  const result = (await action([String(row.radacctid)])).body;
  assert.equal(commands,1);
  assert.equal(result.results[0].disconnectAck,true);
  assert.equal(result.results[0].adminStopObserved,false);
});

test('selected PPPoE commands recheck owner, source and session and never substitute ACK for accounting', async () => {
  const row = { radacctid:9n, acctuniqueid:'ppp-9', username:'fixture', nasipaddress:'192.0.2.11',
    acctsessionid:'s9', framedipaddress:'192.0.2.12', acctstarttime:new Date(5000) };
  const router = { id:'r', isActive:true, authMode:'radius', coaPort:1700, secret:'fixture' };
  const user = { username: row.username, routerId:router.id, createdAt:new Date(1000) };
  let owner=user, current=true, directory=[router], closed=null, ack=true;
  const sent=[];
  const {disconnectSelectedPppoe} = load('backend/src/server/services/radius/verified-disconnect.ts', {
    'node:net': require('node:net'),
    '@/server/crypto/secret-vault':{ decryptSecret:v=>v },
    '@/server/db/client':{ prisma:{
      pppoeUser:{ findUnique:async()=>owner }, router:{ findMany:async()=>directory },
      radacct:{ findMany:async()=>[row],findFirst:async()=>closed },
    } },
  });
  const run=()=>disconnectSelectedPppoe(router.id,row,async packet=>{
    sent.push(packet.coaPort);
    return {success:ack};
  },async()=>current);
  for(owner of [null,{...user,username:'FIXTURE'},{...user,routerId:'changed'},{...user,createdAt:new Date(8000)}]) {
    assert.equal((await run()).success,false);
  }
  owner=user;
  current=false;
  assert.equal((await run()).success,false);
  current=true;
  directory=[router,{...router,id:'alias'}];
  assert.equal((await run()).success,false);
  assert.deepEqual(sent,[]);
  directory=[router];
  assert.deepEqual({...await run()},{success:true,disconnectAck:true,adminStopObserved:false});
  ack=false;
  assert.deepEqual({...await run()},{success:false,disconnectAck:false,adminStopObserved:false});
  ack=true;
  closed={...row,acctstoptime:new Date(7000),acctterminatecause:'Admin-Reset'};
  assert.deepEqual({...await run()},{success:true,disconnectAck:true,adminStopObserved:true});
  assert.deepEqual(sent,[1700,1700,1700]);
});

test('selected session exposes transport rejection, missing reply, pending Stop and a measured close independently', async () => {
  const row={radacctid:7n,acctsessionid:'s',acctuniqueid:'u',username:'client',nasipaddress:'192.0.2.1',framedipaddress:'',acctstarttime:new Date(10000)};
  const router={id:'r',isActive:true,authMode:'radius',secret:'test'};
  let stop=null;
  const {disconnectSelectedPppoe}=load('backend/src/server/services/radius/verified-disconnect.ts',{
    'node:net':require('node:net'),
    '@/server/crypto/secret-vault':{decryptSecret:v=>v},
    '@/server/db/client':{prisma:{
      pppoeUser:{findUnique:async()=>({username:'client',routerId:'r',createdAt:new Date(0)})},
      router:{findMany:async()=>[router]},
      radacct:{findMany:async()=>[row],findFirst:async({where})=>where.acctstoptime===null ? row : stop},
    }},
  });
  for(const [reply,transport,accounting,retry,cause] of [
    [{success:false,rejected:true},'rejected','unavailable','review'],
    [{success:false},'unavailable','unavailable','review'],
    [{success:true},'ack','open','check-accounting'],
    [{success:true},'ack','stop','none','User-Request'],
    [{success:true},'ack','administrative-stop','none','Admin-Reset'],
  ]){
    stop=cause?{...row,acctstoptime:new Date(12000),acctterminatecause:cause}:null;
    const evidence={transport:'not-submitted',accounting:'unavailable',retry:'review'};
    const result=await disconnectSelectedPppoe('r',row,async()=>{
      assert.equal(evidence.transport,'submitted');
      return reply;
    },async()=>true,evidence);
    assert.deepEqual(evidence,{transport,accounting,retry});
    assert.equal(result.adminStopObserved, cause==='Admin-Reset');
  }
});
