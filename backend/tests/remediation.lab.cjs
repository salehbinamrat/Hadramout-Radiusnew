// Run exclusively in a fresh loopback phase_radsql instance from central-failover.lab.sh.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.host, '127.0.0.1:33953');
assert.equal(url.pathname, '/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
process.env.NETWORK_MANAGER_ENABLED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:1';
const { prisma: db } = require('../src/server/db/client.ts');
const { administer } = require('../src/server/owners/directory.ts');
const { authority, newSession } = require('../src/server/owners/authority.ts');
const { review, issue } = require('../src/server/owners/issuance.ts');
const { previewScope } = require('../src/server/services/voucher-scope.ts');
const { generateVouchers } = require('../src/server/services/hotspot.service.ts');
const { buildOperatorScope } = require('../src/server/auth/tenant-scope.ts');
const { loginPolicy } = require('../src/server/services/radius/login-policy.ts');
const { reconcileStaleSessions } = require('../src/server/services/radius/pppoe-session-sync.ts');
const { attempt, reserveAdmission } = require('../src/server/services/radius/attempts.ts');
const { readDashboardFinancials } = require('../src/server/finance/dashboard-financials.ts');
const { parseAdenMonthRange } = require('../src/server/finance/aden-period.ts');
const { receipts } = require('../src/server/owners/summary.ts');
const ip = (i) => '192.0.2.' + i;
const batch = () => 'BATCH-' + randomUUID().replaceAll('-', '').slice(0, 24);
const admin = (x) => administer('root', x);
async function main() {
  const routers = ['r1', 'r2', 'r3'];
  const superuser = await db.adminUser.create({
    data: { id: 'root', username: 'root', name: 'Lab', password: randomUUID(), role: 'SUPER_ADMIN' },
  });
  const sa = buildOperatorScope(superuser);
  const session = { user: { id: 'root', role: 'SUPER_ADMIN', username: 'root' } };
  const org = (await admin({ action: 'createOrg', name: 'المالك' })).id;
  const sites = routers.map((id, i) => ({
    id,
    name: id,
    shortname: id,
    ipAddress: ip(i + 1),
    nasname: ip(i + 1),
    secret: randomUUID(),
    authMode: 'radius',
  }));
  await db.router.createMany({ data: sites });
  await db.radiusNetwork.create({
    data: {
      id: 'legacy',
      name: 'تريم',
      ownerId: 'root',
      createdBy: 'root',
      members: { create: { routerId: 'r1', assignedBy: 'root' } },
    },
  });
  await db.hotspotProfile.create({
    data: {
      id: 'plan',
      name: 'Lab',
      sellingPrice: 10,
      costPrice: 4,
      speed: '2M/2M',
      validityValue: 1,
      validityUnit: 'DAYS',
      sharedUsers: 1,
    },
  });
  const seen = (routerId) =>
    db.sessionObservation.create({ data: { routerId, kind: 'acct-stop', readAt: new Date() } });
  await seen('r1');
  await seen('r2');
  async function generate(intent) {
    const q = await previewScope(db, sa, intent);
    const batchCode = batch();
    await generateVouchers(
      {
        profileId: 'plan',
        batchCode,
        quantity: 1,
        codeLength: 10,
        voucherType: 'same',
        scopeIntent: intent,
        scopeDigest: q.digest,
        routerId: q.primaryRouter || undefined,
        extraRouterIds: q.extra,
        allRadius: intent.kind === 'system',
      },
      session,
    );
    return db.hotspotVoucher.findFirstOrThrow({ where: { batchCode } });
  }
  const old = await generate({ kind: 'owner', ownerId: 'root', ids: [] });
  const check = async (card, i) => (await loginPolicy(db, card.code, ip(i))).kind;
  assert.equal(await check(old, 1), 'voucher');
  await db.hotspotVoucher.update({ where: { id: old.id }, data: { soldAt: new Date(), status: 'SOLD' } });
  await admin({
    action: 'adopt',
    organizationId: org,
    networkId: 'legacy',
    legacyOwnerId: 'root',
    reason: 'توثيق ملكية المختبر',
    confirm: true,
  });
  await admin({ action: 'network', organizationId: org, name: 'المكلا', routerIds: ['r2', 'r3'], confirm: true });
  await admin({ action: 'bind', kind: 'profile', organizationId: org, resourceId: 'plan', confirm: true });
  const policy = {
    web: true,
    app: true,
    active: true,
    startsAt: '2020-01-01T00:00:00.000Z',
    endsAt: null,
    grants: ['finance.receipts', 'reports.csv', 'vouchers.issue', 'vouchers.multi', 'vouchers.owner'].map((operation) => ({
      operation,
      routers,
      networks: [],
      all: false,
    })),
  };
  const member = await admin({
    action: 'save',
    organizationId: org,
    person: { name: 'مشرف', username: 'manager', password: randomUUID() },
    policy,
    futureConfirmed: true,
  });
  const app = {
    channel: 'app',
    token: await db.$transaction((tx) => newSession(tx, member.userId, member.id, 'app')),
  };
  const ctx = await authority(db, app);
  const intent = { kind: 'owner', ids: [] };
  const pre = await previewScope(db, sa, { ...intent, ownerId: org });
  const delegated = await review(db, ctx, intent, 'plan', 1).catch(() => null);
  console.log('R05 R06 targets with pending router', pre.snapshot.length, delegated?.snapshot.length ?? 'denied');
  const pinned=await generate({...intent,ownerId:org});
  assert.equal(await check(pinned,3),'deny');
  await seen('r3');
  assert.equal(await check(pinned,3),'deny');
  assert.equal(await check(pinned,2),'voucher');
  assert.notEqual((await review(db,ctx,intent,'plan',1)).digest,delegated.digest);
  console.log('R07 late link did not extend an issued scope and invalidated pending preview');
  const q = await review(db, ctx, intent, 'plan', 1);
  const body = { total: 1, profileId: 'plan', digest: q.digest, intent, part: 1, batchCode: batch() };
  await issue(ctx, app, body);
  const result = await issue(ctx, app, body);
  assert.equal(result.replayed, true);
  assert.equal(await db.hotspotVoucher.count({ where: { batchCode: body.batchCode } }), 1);
  const fresh = await db.hotspotVoucher.findFirstOrThrow({ where: { batchCode: body.batchCode } });
  const decisions = await Promise.all([check(fresh, 1), check(old, 1), check(fresh, 2), check(old, 2)]);
  console.log('R01 R02 R03 new/adopted, sold/adopted, new/native, sold/native', decisions);
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM radius_adoptions WHERE networkId='legacy'`;
      assert.equal((await loginPolicy(tx, fresh.code, ip(1))).kind, 'deny');
      await assert.rejects(previewScope(tx, sa, { kind: 'routers', ids: ['r1'], ownerId: org }));
      throw Error('rollback isolated missing proof');
    }),
    /rollback isolated missing proof/,
  );
  assert.equal(await check(fresh, 1), 'voucher');
  console.log('R04 ambiguous ownership denied by preview and login');
  const period = parseAdenMonthRange('2026-01');
  await db.pppoeUser.create({
    data: { id: 'u', name: 'lab', username: 'lab', phone: 'hidden', password: randomUUID(), routerId: 'r1' },
  });
  for (const [id, amount] of [
    ['r1', 1000],
    ['r2', 500],
  ]) {
    await db.pppoeUser.update({ where: { id: 'u' }, data: { routerId: id } });
    await db.invoice.create({ data: { id, invoiceNumber: id, userId: 'u', amount, dueDate: period.startUtc } });
    await db.payment.create({
      data: { id, invoiceId: id, method: 'cash', amount, status: 'paid', paidAt: period.startUtc },
    });
  }
  const dashboard = () => readDashboardFinancials(db, sa, null, sites, period, period.endExclusiveUtc);
  const bySite = Object.fromEntries((await dashboard()).sites.map((r) => [r.routerId, r.collected]));
  const manager = Object.fromEntries(
    (await receipts(ctx, routers, '2026-01')).sites.map((r) => [r.id, Number(r.amount)]),
  );
  console.log('R17 admin / manager', bySite, manager);
  const system = await generate({ kind: 'system', ids: [], confirmSystem: true });
  const { readLaporan } = require('../src/server/finance/laporan.ts');
  const { POST } = require('../src/app/api/network-manager/route.ts');
  const { NextRequest } = require('next/server');
  const request = (action, token, routerId) => POST(new NextRequest('https://lab.invalid/api/network-manager',{
    method:'POST',headers:{'content-type':'application/json','X-HR-Channel':'app',authorization:'Bearer '+token},
    body:JSON.stringify({action,data:{month:'2026-01',routerId}}),
  }));
  for(const [routerId,want] of [['r1',1000],['r2',500],['r3',0],[undefined,1500]]) {
    const query = new URLSearchParams({dateFrom:'2026-01-01',dateTo:'2026-01-31',type:'payment',routerId:routerId??'all'});
    const ledger = await readLaporan(db,sa,query);
    assert.equal(ledger.summary.collectedAmount,want);
    if (ledger.rows.length) {
      const { reportSummaryFields } = require('../../frontend/src/app/admin/laporan/report-pages');
      const { saveReportExcel, saveReportPdf } = require('../../frontend/src/lib/report-export');
      const { getDocumentProxy } = await import('unpdf');
      const fs = require('node:fs');
      const XLSX = require('xlsx');
      (await import('xlsx')).set_fs(fs);
      const file = require('node:path').join(process.env.LAB_TMPDIR, 'origin-' + (routerId ?? 'all'));
      const summary = reportSummaryFields('payment',ledger.summary);
      const label = 'المقبوض الخارجي (ر.ي)';
      const signal = new AbortController().signal;
      await saveReportExcel(ledger.rows,summary,file,signal);
      const book = XLSX.readFile(file+'.xlsx');
      const fields = Object.fromEntries(XLSX.utils.sheet_to_json(book.Sheets['نطاق التقرير'], { header:1 }));
      assert.equal(fields[label], want);
      const items = XLSX.utils.sheet_to_json(book.Sheets['البيانات']);
      assert.equal(items.reduce((n,r) => n + r['المقبوض الخارجي'], 0), want);
      const headers = Object.keys(ledger.rows[0]);
      const rows = ledger.rows.map(row => headers.map(h => row[h]));
      const originalFetch = global.fetch;
      try {
        global.fetch = async url => {
          assert.equal(url,'/fonts/Cairo-Regular.ttf');
          return new Response(fs.readFileSync(require.resolve('../../frontend/public/fonts/Cairo-Regular.ttf')));
        };
        await saveReportPdf({title:'التسويات',summary,headers,rows},file,signal);
      } finally { global.fetch = originalFetch; }
      const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(file+'.pdf')));
      try {
        assert.ok((await pdf.getMetadata()).info.Subject.split('   |   ').includes(label+' '+want));
      } finally { await pdf.loadingTask.destroy(); }
      console.log('PASS R17 payment rows and XLSX sum, PDF metadata',want);
    }
    const response = await request('read',app.token,routerId);
    assert.equal(response.status,200);
    assert.equal((await response.json()).values['finance.receipts'].amount,String(want));
    const csv = await request('export',app.token,routerId);
    assert.equal(csv.status,200);
    const lines=(await csv.text()).split('\r\n').slice(1);
    assert.equal(lines.length,routerId?1:3);
    assert.equal(lines.reduce((n,line)=>n+Number(line.split(',').at(-2)),0),want);
  }
  console.log('PASS R17 T18 same two receipts, dashboard totals, payment report, scoped HTTP and CSV per site 1000/500/0 and total 1500');
  const revoked = await db.$transaction(tx=>newSession(tx,member.userId,member.id,'app'));
  const {fingerprint} = require('../src/server/owners/authority.ts');
  const original = db.$transaction;
  let inside = false;
  try {
    db.$transaction = async function(...args){
      if(!inside) {
        inside = true;
        await db.managementSession.update({where:{digest:fingerprint(revoked)},data:{revokedAt:new Date()}});
      }
      return original.apply(db,args);
    };
    const unavailable = await request('export',revoked);
    assert.equal(unavailable.status,403);
    assert.equal(unavailable.headers.has('content-disposition'),false);
    assert.ok(inside);
  } finally { db.$transaction = original; }
  assert.equal(await db.managementEvent.count({where:{action:'RECEIPTS_CSV'}}),4);
  const cancelled=await db.managementEvent.findMany({where:{action:'OPERATION_INTERRUPTED'}});
  assert.equal(cancelled.filter(e=>e.evidence.action==='export').length,1);
  console.log('PASS T16 CSV permission revoked after generation, no file or successful receipt audit returned');
  const local = await generate({ kind: 'routers', ids: ['r2'] });
  const age = new Date(Date.now() - 7200000);
  const make = async (card, n, key) => {
    await db.hotspotVoucher.update({ where: { id: card.id }, data: { createdAt: new Date(+age - 9000) } });
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET timestamp=UNIX_TIMESTAMP()-7200`;
      try {
        await tx.radacct.create({
          data: {
            username: card.code,
            nasipaddress: ip(n),
            acctsessionid: key,
            acctuniqueid: key,
            acctstarttime: age,
            acctupdatetime: age,
            acctsessiontime: 150,
            acctinputoctets: 150n,
            acctoutputoctets: 0n,
            calledstationid: '',
            callingstationid: '',
            acctterminatecause: '',
            framedipaddress: '',
          },
        });
      } finally {
        await tx.$executeRaw`SET timestamp=DEFAULT`;
      }
    });
  };
  await make(local, 2, 'local');
  await make(system, 2, 'global');
  const down = new Date(+age + 3600000);
  await db.sessionObservation.create({ data: { routerId: 'r2', kind: 'link-down', readAt: down } });
  const recover = await db.sessionObservation.findUniqueOrThrow({
    where: { routerId_kind: { routerId: 'r2', kind: 'acct-stop' } },
  });
  assert.ok(recover.readAt > down);
  const reserve = () =>
    reserveAdmission(db, attempt('r2', ip(2), ip(2), Date.now()), { id: local.id, routerId: 'r2' }, local.code);
  assert.equal(await reserve(), 'STALE_SESSION');
  const { reviewQueue } = require('../src/server/services/radius/review-queue.ts');
  const boundary = { routerId_kind: { routerId: 'r2', kind: 'link-down' } };
  await db.sessionObservation.update({ where: boundary, data: { readAt: new Date() } });
  let early = 0;
  const blocked = await reconcileStaleSessions(
    db,
    async () => [],
    async () => {
      early++;
      return [];
    },
    15,
    { routerIds: ['r2'] },
  );
  assert.equal(blocked.closed, 0);
  assert.equal(early, 0);
  assert.ok((await reviewQueue(db, 0n)).rows.every((r) => !r.reviewable));
  await db.sessionObservation.update({ where: boundary, data: { readAt: down } });
  const queue = await reviewQueue(db, 0n);
  assert.equal(queue.rows.length, 2);
  assert.ok(queue.rows.every((r) => r.held && r.reviewable && r.input === '150'));
  assert.equal(JSON.stringify(queue).includes(local.code), false);
  console.log('R11 two unconfirmed holds, accounting preserved, no credentials in queue');
  // The worker connection is dropped after SQL writes but before commit.
  // Target only its own server connection on the disposable database.
  let dropped = false;
  const wrap = intercept => new Proxy(db, {
    get(target,key) {
      if(key!=='$transaction') return target[key];
      return (work,options) => target.$transaction(async tx => {
        const count=await work(tx);
        await intercept(tx,count);
        return count;
      },options);
    }
  });
  const lost = wrap(async (tx,count) => {
    assert.equal(count,2);
    const [{id}] = await tx.$queryRaw`SELECT CONNECTION_ID() AS id`;
    assert.match(String(id),/^\d+$/);
    await db.$executeRawUnsafe('KILL CONNECTION '+String(id));
    dropped = true;
    await tx.$queryRaw`SELECT 1`;
  });
  const failed = await reconcileStaleSessions(lost, async()=>[], async()=>[], 15, {routerIds:['r2']});
  assert.ok(dropped && failed.failed);
  assert.equal(await db.radacct.count({where:{acctuniqueid:{in:['local','global']},acctstoptime:null}}),2);
  assert.equal(await db.activityLog.count({where:{action:'SESSION_RECONCILED'}}),0);
  assert.equal(await reserve(),'STALE_SESSION');
  console.log('PASS A11 worker connection interrupted before commit, both holds preserved, 0 partial audits');
  let reads = 0;
  let during;
  const interleaved = wrap(async (tx,count) => {
    assert.equal(count,2);
    // The first voucher row is locked by the SERIALIZABLE page. Start two
    // independent transactions before allowing it to commit.
    during = Promise.all([reserve(),reserve()]);
    let waiting=false;
    for(let retry=0;retry<30&&!waiting;retry++) {
      const [{n}]=await tx.$queryRaw`SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST
        WHERE ID<>CONNECTION_ID() AND INFO LIKE '%FROM hotspot_vouchers v%' AND INFO LIKE '%FOR UPDATE%'`;
      waiting=Number(n)>=2;
      if(!waiting) await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(waiting,'expected both admission requests in flight');
  });
  const verify = () =>
    reconcileStaleSessions(
      interleaved,
      async () => [],
      async () => {
        reads++;
        return [];
      },
      15,
      { routerIds: ['r2'] },
    );
  const report = await verify();
  assert.equal(report.closed,2);
  const after = await during;
  console.log('R08 R10 R12 R14 reads / closed / admission', reads, report.closed, after);
  const series = [];
  for (let i = 0; i < 110; i++) {
    const begin = performance.now();
    const snap = await dashboard();
    assert.equal(snap.totals.collected, 1500);
    if (i >= 10) series.push(performance.now() - begin);
  }
  series.sort((a, b) => a - b);
  console.log(
    'admin receipts 10 warmups, 100 queries p50/p95/p99 ms',
    [49, 94, 98].map((i) => series[i].toFixed(3)),
  );
  assert.deepEqual(decisions, ['voucher', 'voucher', 'voucher', 'deny']);
  assert.deepEqual(bySite, manager);
  assert.equal(pre.snapshot.length, 2);
  assert.equal(delegated.snapshot.length, 2);
  assert.equal(report.closed, 2);
  assert.equal(reads, 2);
  const { readNasReceipts } = require('../src/server/services/session-freshness.ts');
  const { windowFor, recordInterval } = require('../src/server/services/radius/intervals.ts');
  await make(old, 1, 'idle');
  const get = (key) => db.radacct.findUniqueOrThrow({ where: { acctuniqueid: key } });
  const active = await db.radacct.update({ where: { acctuniqueid: 'idle' }, data: { acctsessiontime: 151 } });
  assert.equal(active.acctinputoctets, 150n);
  assert.ok(+active.receivedAt > +age);
  for (const seconds of [60, 120, 300, 600]) {
    await recordInterval(db, 'root', {
      routerId: 'r1',
      service: 'hotspot',
      seconds,
      missed: 3,
      margin: 0,
      confirmed: true,
    });
    assert.equal((await windowFor(db, 'r1', 'hotspot')).windowSeconds, seconds * 3);
    for (const diff of [-1, 0, 86400000]) {
      const clock = new Date(+active.receivedAt + 3000 * seconds + diff);
      assert.equal((await readNasReceipts(db, [ip(1)], clock)).get(ip(1)).recent, Number(diff < 0));
    }
  }
  assert.equal((await get('idle')).acctinputoctets, 150n);
  console.log('R15 R16 idle time progress, four measured interval boundaries passed');
  await make(old, 1, 'previous-identity');
  await db.sessionObservation.create({
    data: { routerId: 'r1', kind: 'epoch', readAt: new Date(Date.now() + 10) },
  });
  assert.equal((await windowFor(db, 'r1', 'hotspot')).verified, false);
  let replacements = 0;
  const replaced = await reconcileStaleSessions(
    db,
    async () => [],
    async () => {
      replacements++;
      return [];
    },
    15,
    { routerIds: ['r1'] },
  );
  assert.equal(replaced.closed, 0);
  assert.equal(replacements, 0);
  assert.equal((await get('previous-identity')).acctstoptime, null);
  console.log('R09 changed identity kept earlier evidence for review');
  await db.invoice.create({
    data: { id: 'legacy-unowned', invoiceNumber: 'legacy-unowned', amount: 27, dueDate: period.startUtc },
  });
  await db.payment.create({
    data: { id: 'legacy-unowned', invoiceId: 'legacy-unowned', method: 'cash', amount: 27, status: 'paid' },
  });
  for (const kind of ['invoice', 'receipt']) {
    const args = { action: 'unassigned', kind, page: 1 };
    await assert.rejects(administer(member.userId, args));
    const review = await admin(args);
    assert.equal(review.records, 1);
    assert.equal(review.total, '27');
    assert.equal(review.rows[0].id, 'legacy-unowned');
  }
  console.log('R28 legacy invoice and cash without organization visible to root only');
  assert.deepEqual(after.sort(), ['OK', 'SIMULTANEOUS_LIMIT']);
  await testWorkerLoss(age);
  await require('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore();
}

// Use a separate process and a real MariaDB connection. Lose the worker
// after one page commits and while the next page is still in flight.
const replay = (client) => reconcileStaleSessions(client, async () => [], async () => [], 15, { routerIds: ['r2'] });
async function stopInSecondPage() {
  let pages = 0;
  const worker = new Proxy(db, {
    get(target, key) {
      if (key !== '$transaction') return target[key];
      return (work, options) => target.$transaction(async (tx) => {
        const count = await work(tx);
        pages++;
        if (pages === 2 && count === 1) process.exit(75);
        return count;
      }, options);
    },
  });
  await replay(worker);
  assert.fail('Expected the worker to exit in an uncommitted transaction');
}

async function testWorkerLoss(age) {
  const cards = Array.from({ length: 501 }, (_, i) => ({
    code: randomUUID().replaceAll('-', '').slice(0, 16),
    id: 'worker-' + i, profileId: 'plan', routerId: 'r2', createdAt: new Date(+age - 10000),
  }));
  await db.hotspotVoucher.createMany({ data: cards });
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET timestamp=UNIX_TIMESTAMP()-7200`;
    try {
      await tx.radacct.createMany({ data: cards.map(({code, id}) => ({
        username: code, nasipaddress: ip(2), acctsessionid: id, acctuniqueid: id,
        acctstarttime: age, acctupdatetime: age, acctsessiontime: 150,
        acctinputoctets: 150n, acctoutputoctets: 100n, calledstationid: '',
        callingstationid: '', acctterminatecause: '', framedipaddress: '',
      })) });
    } finally {
      await tx.$executeRaw`SET timestamp=DEFAULT`;
    }
  }, { timeout: 30000 });
  const where = { acctuniqueid: { startsWith: 'worker-' } };
  const check = async (expected) => {
    const rows = await db.radacct.findMany({ where, select: {
      radacctid:true, acctstoptime:true, acctinputoctets:true, acctoutputoctets:true, acctsessiontime:true,
    }});
    assert.equal(rows.length, 501);
    assert.equal(rows.filter((r) => r.acctstoptime).length, expected);
    assert.ok(rows.every((r) => r.acctinputoctets === 150n && r.acctoutputoctets === 100n && Number(r.acctsessiontime) === 150));
    const ids = new Set(rows.map((r) => String(r.radacctid)));
    const logs = await db.activityLog.findMany({ where: { action:'SESSION_RECONCILED' }, select: { metadata:true } });
    const settled = logs.flatMap((log) => JSON.parse(log.metadata).ids).filter((id) => ids.has(id));
    assert.equal(settled.length, expected);
    assert.equal(new Set(settled).size, expected);
  };
  const child = require('node:child_process').spawnSync(process.execPath, [...process.execArgv, __filename, '--drop-worker'], {timeout:60000});
  assert.equal(child.status, 75, 'worker never reached the second transaction');
  await check(500);
  assert.equal((await replay(db)).closed, 1);
  assert.equal((await replay(db)).closed, 0);
  await check(501);
  console.log('PASS R30 worker loss mid-transaction, 500 committed, 1 resumed, 0 repeated, unique audit and unchanged counters');
}
(process.argv.includes('--drop-worker') ? stopInSecondPage() : main())
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
