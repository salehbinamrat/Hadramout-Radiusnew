// Only run from scripts/central-failover.lab.sh in a disposable database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '33953');
assert.equal(url.pathname, '/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
process.env.NETWORK_MANAGER_ENABLED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:1';
process.env.NEXTAUTH_SECRET = randomUUID();
const { prisma: db } = require('../src/server/db/client.ts');
const { administer, directory } = require('../src/server/owners/directory.ts');
const { authority, newSession, scoped } = require('../src/server/owners/authority.ts');
const { summary } = require('../src/server/owners/summary.ts');
const { review, issue } = require('../src/server/owners/issuance.ts');
const { loginPolicy } = require('../src/server/services/radius/login-policy.ts');
const { authenticateStaff } = require('../src/server/auth/config.ts');
const { NextRequest } = require('next/server');
const { POST } = require('../src/app/api/network-manager/route.ts');
async function main() {
  const root = 'root',
    pass = randomUUID();
  const admin = (x) => administer(root, x);
  for (const [id, role] of [
    ['root', 'SUPER_ADMIN'],
    ['old', 'COLLECTOR'],
    ['money', 'FINANCE'],
  ]) {
    await db.adminUser.create({ data: { id, username: id, password: randomUUID(), name: 'مختبر', role } });
  }
  await assert.rejects(administer('old', { action: 'createOrg', name: 'رفض' }));
  const create = async () => (await admin({ action: 'createOrg', name: 'اسم متشابه' })).id;
  const a = await create(),
    b = await create();
  const ids = ['r1', 'r2', 'r3', 'r4', 'r5'];
  await db.router.createMany({
    data: ids.map((id, i) => ({
      id,
      shortname: id,
      name: 'محطة ' + id,
      nasname: '192.0.2.' + (i + 1),
      ipAddress: '192.0.2.' + (i + 1),
      authMode: 'radius',
      secret: randomUUID(),
    })),
  });
  const network = async (organizationId, name, routerIds) =>
    (await admin({ action: 'network', organizationId, name, routerIds, confirm: true })).id;
  const tarim = await network(a, 'تريم', ['r1', 'r2']);
  const mukalla = await network(a, 'المكلا', ['r3']);
  await network(b, 'تريم', ['r4']);
  await assert.rejects(network(a, 'تريم أخرى', ['r4', 'r5']));
  assert.equal(await db.radiusMember.count({ where: { routerId: 'r5' } }), 0);
  const rule = (operation, routers = [], networks = [], all = false) => ({ operation, routers, networks, all });
  const policy = {
    web: true,
    app: true,
    active: true,
    startsAt: '2020-01-01T00:00:00.000Z',
    endsAt: null,
    grants: [
      rule('presence', [], [tarim, mukalla]),
      rule('routers', ['r1', 'r2']),
      rule('finance.receipts', ['r3']),
      ...['vouchers.print', 'vouchers.reprint', 'vouchers.qr', 'vouchers.codes'].map((op) =>
        rule(op, ['r1', 'r2', 'r3']),
      ),
      rule('vouchers.independent', ['r1', 'r2', 'r3']),
      rule('vouchers.count', [], [], true),
      rule('vouchers.issue', ['r1', 'r2', 'r3']),
      rule('vouchers.multi', ['r1', 'r2', 'r3']),
      rule('vouchers.owner', ['r1', 'r2', 'r3']),
    ],
  };
  const data = { action: 'save', organizationId: a, policy, futureConfirmed: true };
  const person = { name: 'مشرف', username: 'manager', password: pass };
  await assert.rejects(admin({ ...data, person, policy: { ...policy, grants: [rule('routers', ['r4'])] } }));
  await assert.rejects(admin({ ...data, person, futureConfirmed: false }));
  assert.equal(await db.adminUser.count({ where: { role: 'NETWORK_ADMIN' } }), 0);
  for (const userId of ['old', 'root', 'money']) await assert.rejects(admin({ ...data, userId }));
  const member = await admin({ ...data, person });
  assert.equal((await authenticateStaff(person, true)).role, 'NETWORK_ADMIN');
  await assert.rejects(authenticateStaff(person, false));
  const call = async (action, data, token, channel = 'app') =>
    POST(
      new NextRequest('https://lab.invalid/api/network-manager', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-HR-Channel': channel,
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify({ action, data }),
      }),
    );
  const logged = await call('login', { username: person.username, password: pass });
  assert.equal(logged.status, 200);
  const { token } = await logged.json();
  const app = { token, channel: 'app' };
  const ctx = await authority(db, app);
  assert.deepEqual(scoped(ctx, 'finance.receipts').allowedRouterIds, ['r3']);
  assert.throws(() => scoped(ctx, 'finance.receipts', ['r1']));
  assert.throws(() => scoped(ctx, 'routers', ['r3']));
  await assert.rejects(authority(db, { token, channel: 'web' }));
  assert.equal((await call('read', { routerId: 'r4' }, token)).status, 403);
  assert.equal((await call('read', {}, token, 'web')).status, 403);
  console.log('PASS T01 T06 T09 T13 T64 role, stored membership, channel, restricted API and atomic rejection');
  const bMember = await admin({
    ...data,
    userId: member.userId,
    organizationId: b,
    policy: { ...policy, grants: [rule('presence', ['r4'])] },
  });
  const second = await db.$transaction((tx) => newSession(tx, member.userId, bMember.id, 'web'));
  const response = await summary(await authority(db, { token: second, channel: 'web' }), {});
  assert.deepEqual(Object.keys(response.values), ['presence']);
  assert.equal(response.info.routers.length, 1);
  assert.equal(response.info.routers[0].id, 'r4');
  const before = await summary(ctx, { month: '2026-01' });
  assert.equal(before.values.presence.waiting, 2);
  assert.equal(before.values.presence.hotspot.accounts, null);
  assert.equal(before.values['finance.receipts'].sites.length, 1);
  assert.equal(before.values['finance.receipts'].sites[0].network, 'المكلا');
  console.log('PASS T03 T07 T08 stats-only, one of two financial networks, same names');
  const at = new Date('2025-12-31T21:00:00Z');
  await db.pppoeUser.create({
    data: { id: 'test', name: 'private', username: 'u1', phone: 'hidden', password: randomUUID(), routerId: 'r1' },
  });
  async function invoice(id, amount, userId = 'test') {
    await db.invoice.create({ data: { id, invoiceNumber: id, userId, amount, dueDate: at } });
  }
  async function pay(invoiceId, amount, method = 'cash', paidAt = at) {
    await db.payment.create({ data: { id: invoiceId, invoiceId, method, amount, status: 'paid', paidAt } });
  }
  await invoice('a1', 1000);
  await invoice('a2', 500);
  await pay('a1', 1000);
  await db.pppoeUser.update({ where: { id: 'test' }, data: { routerId: 'r3' } });
  await pay('a2', 500);
  await invoice('a3', 500);
  await pay('a3', 500, 'wallet');
  await invoice('a4', 500);
  await pay('a4', 500, 'cash', new Date(+at - 1));
  await invoice('none', 100, null);
  await pay('none', 100);
  const receipt = await summary(ctx, { month: '2026-01' });
  assert.equal(receipt.values['finance.receipts'].amount, '500');
  assert.equal(
    (
      await db.managementOrigin.findUniqueOrThrow({
        where: { kind_recordId: { kind: 'invoice', recordId: 'a2' } },
      })
    ).routerId,
    'r1',
  );
  assert.equal(
    (
      await db.managementOrigin.findUniqueOrThrow({
        where: { kind_recordId: { kind: 'receipt', recordId: 'a2' } },
      })
    ).routerId,
    'r3',
  );
  assert.equal((await directory(root)).review.length, 2);
  console.log(
    'PASS T19 T21 T22 old invoice, separate collection, wallet exclusion, Aden boundary, unknown ownership',
  );
  await db.hotspotProfile.create({
    data: {
      id: 'plan',
      name: 'lab',
      sellingPrice: 10,
      costPrice: 4,
      speed: '2M/2M',
      validityValue: 1,
      validityUnit: 'DAYS',
    },
  });
  await admin({ action: 'bind', kind: 'profile', organizationId: a, resourceId: 'plan', confirm: true });
  const image = await require('sharp')({ create: { width: 320, height: 160, channels: 3, background: '#deefff' } })
    .png()
    .toBuffer();
  const items = ['username', 'usageScope', 'qr'].map((field, i) => ({
    field,
    id: field,
    x: i === 2 ? 60 : 1,
    y: i === 2 ? 1 : 2 + i * 9,
    width: i === 2 ? 16 : 56,
    height: i === 2 ? 16 : 8,
    fontPt: 9,
    color: '#112233',
    bold: true,
    align: 'center',
    text: '',
  }));
  const design = {
    size: { width: 80, height: 22 },
    mode: 'same',
    fit: 'cover',
    items,
    a4: { columns: 2, rows: 3, marginMm: 5, gapMm: 2 },
  };
  await db.voucherTemplate.create({
    data: {
      id: 'p',
      name: 'p',
      htmlTemplate: 'test',
      backgroundImage: 'data:image/png;base64,' + image.toString('base64'),
      visualConfig: design,
    },
  });
  await db.hotspotProfile.update({ where: { id: 'plan' }, data: { voucherTemplateId: 'p' } });
  const intent = { kind: 'networks', ids: [tarim, mukalla] };
  await assert.rejects(review(db, ctx, intent, 'plan', 1));
  await db.sessionObservation.createMany({
    data: ids.slice(0, 3).map((routerId) => ({ routerId, kind: 'acct-insert', readAt: new Date() })),
  });
  const q = await review(db, ctx, intent, 'plan', 1);
  const body = {
    total: 1,
    profileId: 'plan',
    digest: q.digest,
    intent,
    part: 1,
    batchCode: 'BATCH-' + randomUUID().replaceAll('-', '').slice(0, 24),
  };
  assert.equal((await issue(ctx, app, body)).issued, 1);
  assert.equal((await issue(ctx, app, body)).replayed, true);
  const outputReceipt = async (token, reprint) => call('pdf', { batchCode: body.batchCode, reprint }, token);
  await db.voucherTemplate.update({where:{id:'p'},data:{routerId:'r4'}});
  const foreignPdf = await outputReceipt(token,false);
  assert.equal(foreignPdf.status,403);
  assert.equal(foreignPdf.headers.has('content-disposition'),false);
  assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:body.batchCode}})).printCount,0);
  await db.voucherTemplate.update({where:{id:'p'},data:{routerId:null}});
  console.log('PASS T11 foreign template refused before first PDF or print claim');
  for (const reprint of [false, true]) {
    const reply = await outputReceipt(token, reprint);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get('content-type'), 'application/pdf');
    assert.equal(
      Buffer.from(await reply.arrayBuffer())
        .subarray(0, 4)
        .toString(),
      '%PDF',
    );
  }
  assert.equal((await db.voucherIssueBatch.findUnique({ where: { batchCode: body.batchCode } })).printCount, 2);
  const staff = async (username, grants) => {
    const entry = await admin({ ...data, person: { ...person, username }, policy: { ...policy, grants } });
    return db.$transaction((tx) => newSession(tx, entry.userId, entry.id, 'app'));
  };
  const printing = [
    'vouchers.batch_history',
    'vouchers.print',
    'vouchers.codes',
    'vouchers.qr',
    'vouchers.reprint',
  ];
  const printer = await staff(
    'printonly',
    printing.map((op) => rule(op, ['r1', 'r2', 'r3'])),
  );
  const narrow = await staff(
    'limitedprinter',
    printing.map((op) => rule(op, ['r1'])),
  );
  const issuer = await staff('issueonly', [rule('vouchers.issue', ['r1'])]);
  const history = async (user) => {
    const res = await call('batches', { page: 1 }, user);
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await call('options', {}, printer)).status, 403);
  assert.equal((await call('issue', body, printer)).status, 403);
  const listed = await history(printer);
  assert.equal(listed.batches.length, 1);
  assert.equal(listed.batches[0].batchCode, body.batchCode);
  assert.equal(listed.batches[0].printable, true);
  assert.equal((await outputReceipt(printer, true)).status, 200);
  const printedAfterDelegation = (
    await db.voucherIssueBatch.findUniqueOrThrow({ where: { batchCode: body.batchCode } })
  ).printCount;
  assert.equal(printedAfterDelegation, 3);
  // Revoke after PDFKit finishes the document and before the final claim.
  // Use the real transaction and a second committed write, no fake decisions.
  const race = await staff('revokedprinter',printing.map(op=>rule(op,['r1','r2','r3'])));
  const PDFDocument = require('pdfkit');
  const {fingerprint}=require('../src/server/owners/authority.ts');
  const originalEnd=PDFDocument.prototype.end;
  const originalTransaction=db.$transaction;
  let rendered=false;
  let interrupted=false;
  try {
    PDFDocument.prototype.end=function(...args){
      const result=originalEnd.apply(this,args);
      rendered=true;
      return result;
    };
    db.$transaction=async function(...args){
      if(rendered && !interrupted){
        interrupted=true;
        await db.managementSession.update({where:{digest:fingerprint(race)},data:{revokedAt:new Date()}});
      }
      return originalTransaction.apply(db,args);
    };
    const denied=await outputReceipt(race,true);
    assert.ok(rendered && interrupted);
    assert.equal(denied.status,403);
    assert.ok(!denied.headers.get('content-type')?.includes('pdf'));
  } finally {
    db.$transaction=originalTransaction;
    PDFDocument.prototype.end=originalEnd;
  }
  assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:body.batchCode}})).printCount,3);
  console.log('PASS R22 revoked after PDF render, final transaction refused PDF and print count unchanged');
  assert.equal((await history(narrow)).batches.length, 0);
  assert.equal((await outputReceipt(narrow, true)).status, 403);
  assert.equal((await call('batches', { page: 1 }, issuer)).status, 403);
  assert.equal((await outputReceipt(issuer, true)).status, 403);
  assert.equal((await call('options', {}, issuer)).status, 200);
  assert.ok(!JSON.stringify(listed).includes((await db.hotspotVoucher.findFirstOrThrow()).code));
  console.log('PASS R20 R21 independent history, print-only PDF, snapshot subset denied, issuer cannot print');
  console.log('PASS T39 delegated PDF and reprint from authenticated HTTP');
  const card = await db.hotspotVoucher.findFirstOrThrow();
  const operator = await staff(
    'stockop',
    [
      'vouchers.batch_history',
      'vouchers.view',
      'vouchers.freeze',
      'vouchers.resume',
      'vouchers.disconnect',
      'vouchers.delete',
      'vouchers.archive',
    ].map((op) => rule(op, ['r1', 'r2', 'r3'])),
  );
  const view = { batchCode: body.batchCode, page: 1 };
  assert.equal((await call('stock', view, printer)).status, 403);
  const inventory = await (await call('stock', view, operator)).json();
  assert.equal(inventory.cards.length, 1);
  assert.ok(!JSON.stringify(inventory).includes(card.code));
  const command = { card: card.id, revision: 0, action: 'pause', confirm: true, batchCode: body.batchCode };
  assert.equal((await call('transition', command, printer)).status, 403);
  assert.equal((await call('transition', { ...command, action: 'stop' }, operator)).status, 403);
  assert.equal((await call('transition', { ...command, action: 'delete' }, operator)).status, 403);
  assert.equal((await call('transition', command, operator)).status, 200);
  assert.ok((await db.hotspotVoucher.findUniqueOrThrow({ where: { id: card.id } })).pausedAt);
  assert.notEqual((await call('transition', command, operator)).status, 200);
  assert.equal((await call('transition', { ...command, action: 'resume', revision: 1 }, operator)).status, 200);
  assert.equal((await db.hotspotVoucher.findUniqueOrThrow({ where: { id: card.id } })).pausedAt, null);
  const disposable = { ...body, batchCode: 'BATCH-' + randomUUID().replaceAll('-', '').slice(0, 24) };
  assert.equal((await issue(ctx, app, disposable)).issued, 1);
  const unused = await db.hotspotVoucher.findFirstOrThrow({ where: { batchCode: disposable.batchCode } });
  assert.equal(
    (
      await call(
        'transition',
        { ...command, card: unused.id, batchCode: disposable.batchCode, action: 'delete' },
        operator,
      )
    ).status,
    200,
  );
  assert.equal(await db.hotspotVoucher.count({ where: { id: unused.id } }), 0);
  console.log(
    'PASS delegated masked inventory, freeze/resume, stale revision, printed protection and unused deletion',
  );
  const historyCard = { ...disposable, batchCode: 'BATCH-' + randomUUID().replaceAll('-', '').slice(0,24) };
  assert.equal((await issue(ctx,app,historyCard)).issued,1);
  const used = await db.hotspotVoucher.findFirstOrThrow({where:{batchCode:historyCard.batchCode}});
  const archive = { ...command, card:used.id, batchCode:historyCard.batchCode, action:'archive' };
  assert.equal((await call('transition',archive,operator)).status,403);
  const usedAt = new Date();
  await db.hotspotVoucher.update({where:{id:used.id},data:{firstLoginAt:usedAt,soldAt:usedAt,status:'EXPIRED'}});
  const prior = await db.hotspotVoucher.findUniqueOrThrow({where:{id:used.id}});
  assert.equal((await call('transition',{...archive,action:'delete'},operator)).status,403);
  assert.equal((await call('transition',archive,printer)).status,403);
  assert.equal((await call('transition',archive,operator)).status,200);
  assert.equal((await call('transition',archive,operator)).status,403);
  const archived = await (await call('stock',{page:1,batchCode:archive.batchCode},operator)).json();
  assert.equal(archived.cards[0].state,'ARCHIVED');
  assert.deepEqual(archived.cards[0].actions,[]);
  assert.deepEqual(await db.hotspotVoucher.findUniqueOrThrow({where:{id:used.id}}), prior);
  console.log('PASS T38 printed and used protected, unused deleted, expired stock archived once with original row intact');
  for (let i = 1; i <= 4; i++)
    assert.equal((await loginPolicy(db, card.code, '192.0.2.' + i)).kind, i === 4 ? 'deny' : 'voucher');
  await assert.rejects(review(db, ctx, { kind: 'system', ids: [] }, 'plan', 1));
  for (const kind of ['networks', 'routers']) {
    const destinations = kind === 'networks' ? [tarim, mukalla] : ['r1', 'r2', 'r3'];
    const request = { kind, profileId: 'plan', lines: destinations.map((id, i) => ({ id, total: i + 1 })) };
    const preview = await call('previewSplit', request, token);
    assert.equal(preview.status, 200);
    const { total, digest } = await preview.json();
    const batchCode = 'BATCH-' + randomUUID().replaceAll('-', '').slice(0, 24);
    const payload = { ...request, digest, batchCode };
    const before = await db.hotspotVoucher.count();
    const bad = await call('issueSplit', { ...payload, lines: [...payload.lines, { id: 'r4', total: 1 }] }, token);
    assert.equal(bad.status, 403);
    assert.equal(await db.hotspotVoucher.count(), before);
    const output = await call('issueSplit', payload, token);
    assert.equal(output.status, 200);
    const { batches } = await output.json();
    assert.equal(batches.length, destinations.length);
    const replay = await (await call('issueSplit', payload, token)).json();
    assert.ok(replay.batches.every((b) => b.replayed));
    assert.equal(await db.hotspotVoucher.count(), before + total);
    const codes = new Set();
    for (const [i, batch] of batches.entries()) {
      const cards = await db.hotspotVoucher.findMany({ where: { batchCode: batch.batchCode } });
      assert.equal(cards.length, i + 1);
      for (const c of cards) {
        codes.add(c.code);
        for (let k = 1; k <= 4; k++) {
          const permit = kind === 'networks' ? (i === 0 ? k <= 2 : k === 3) : k === i + 1;
          assert.equal((await loginPolicy(db, c.code, '192.0.2.' + k)).kind, permit ? 'voucher' : 'deny');
        }
      }
    }
    assert.equal(codes.size, total);
    const limited = (list) => printing.map(op => ({
      ...rule(op, ['r1', 'r2', 'r3']),
      ...(op === 'vouchers.batch_history' ? { batches: list } : {}),
    }));
    await assert.rejects(staff('emptylist', limited([])));
    await assert.rejects(staff('unknownlist', limited(['BATCH-'+'0'.repeat(24)])));
    const restricted = await staff('batch-'+kind, limited([batches[0].batchCode]));
    assert.deepEqual((await history(restricted)).batches.map(b => b.batchCode), [batches[0].batchCode]);
    assert.equal((await outputReceipt(restricted, true)).status,403);
    assert.equal((await call('issue',body,restricted)).status,403);
    const print = (batch, who, reprint=false) => call('pdf',{batchCode:batch.batchCode,reprint},who);
    assert.equal((await print(batches[1],restricted)).status,403);
    for (const [index,b] of batches.entries()) {
      const reply = await print(b, index===0 ? restricted : printer);
      assert.equal(reply.status,200);
      assert.equal(Buffer.from(await reply.arrayBuffer()).subarray(0,4).toString(),'%PDF');
      const saved = await db.voucherUsageScope.findUniqueOrThrow({where:{batchCode:b.batchCode}});
      assert.equal(saved.label,b.label);
      assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:b.batchCode}})).printCount,1);
    }
    assert.equal((await print(batches[0],restricted,true)).status,200);
    console.log('PASS R20',kind,'authorized single batch, history, PDF and reprint, denied other batches and issue');
    console.log('PASS T29 independent', kind, 'atomic mixed denial, replay, distinct cards', total);
  }
  await admin({ action: 'assign', organizationId: a, networkId: tarim, routerIds: ['r5'], confirm: true });
  const after = await authority(db, app);
  assert.ok(after.rights.get('presence').includes('r5'));
  assert.ok(!after.rights.get('routers').includes('r5'));
  assert.equal((await loginPolicy(db, card.code, '192.0.2.5')).kind, 'deny');
  console.log('PASS T17 T26 T28 persisted operator-issued shared voucher, no future expansion or foreign grant');
  const changed = {
    ...data,
    userId: member.userId,
    version: member.version,
    policy: { ...policy, web: false, grants: [rule('finance.receipts', ['r1', 'r2', 'r3'])] },
  };
  await admin(changed);
  await assert.rejects(admin(changed));
  await assert.rejects(authority(db, app));
  await assert.rejects(issue(ctx, app, body));
  // The additional archive fixture survives revocation and must remain protected.
  assert.equal(await db.hotspotVoucher.count({where:{id:{not:used.id}}}), 10);
  assert.equal(await db.hotspotVoucher.count({where:{id:used.id,status:'EXPIRED'}}), 1);
  await assert.rejects(db.$transaction((tx) => newSession(tx, member.userId, member.id, 'web')));
  const renewed = {
    token: await db.$transaction((tx) => newSession(tx, member.userId, member.id, 'app')),
    channel: 'app',
  };
  assert.equal((await outputReceipt(renewed.token, true)).status, 403);
  assert.equal((await outputReceipt(token, true)).status, 403);
  assert.equal(
    (await db.voucherIssueBatch.findUnique({ where: { batchCode: body.batchCode } })).printCount,
    printedAfterDelegation,
  );
  console.log('PASS T15 prior and renewed finance-only sessions cannot reprint after revocation');
  const totals = (await summary(await authority(db, renewed), { month: '2026-01' })).values['finance.receipts'];
  assert.equal(totals.amount, '1500');
  assert.equal(totals.sites.find((s) => s.id === 'r1').amount, '1000');
  assert.equal(totals.sites.find((s) => s.id === 'r3').amount, '500');
  assert.equal((await call('read', {}, token)).status, 403);
  const switched = await call('switch', bMember.id, renewed.token);
  assert.equal(switched.status, 200);
  await assert.rejects(authority(db, renewed));
  const next = (await switched.json()).token;
  assert.equal((await call('logout', {}, next)).status, 200);
  assert.equal((await call('read', {}, next)).status, 403);
  // A separate membership exercises per-operation data isolation through the HTTP facade.
  const fixed = ['r1', 'r2', 'r5'];
  let delegate;
  async function replace(grants, extra = {}) {
    delegate = await admin({
      ...data,
      ...(delegate
        ? { userId: delegate.userId, version: delegate.version }
        : { person: { ...person, username: 'operator' } }),
      policy: { ...policy, grants, ...extra },
    });
  }
  const start = (channel) => db.$transaction((tx) => newSession(tx, delegate.userId, delegate.id, channel));
  const read = async (key, filter = {}) => {
    const res = await call('read', { month: '2026-01', ...filter }, key);
    assert.equal(res.status, 200);
    return res.json();
  };
  let previous;
  for (const n of [3, 2, 1]) {
    const sites = fixed.slice(0, n);
    await replace([rule('routers', sites)]);
    if (previous) assert.equal((await call('read', {}, previous)).status, 403);
    previous = await start('app');
    const { info, values } = await read(previous);
    assert.deepEqual(info.routers.map((r) => r.id).sort(), sites);
    assert.equal(values.routers.length, n);
    for (const routerId of fixed) {
      const res = await call('read', { routerId }, previous);
      assert.equal(res.status, sites.includes(routerId) ? 200 : 403);
    }
  }
  console.log('PASS T02 fixed single network 3 -> 2 -> 1, previous tokens and removed routers denied');
  for (const app of [true, false]) {
    for (const web of [true, false]) {
      await replace([rule('routers', fixed)], { app, web });
      for (const channel of ['app', 'web']) {
        if (!{ app, web }[channel]) await assert.rejects(start(channel));
        else assert.equal((await authority(db, { token: await start(channel), channel })).channel, channel);
      }
    }
  }
  await replace([rule('routers', fixed)]);
  const failsClosed = await start('app');
  const loadDirectory = db.radiusNetwork.findMany;
  try {
    db.radiusNetwork.findMany = async () => { throw Error('simulated unavailable permissions store'); };
    const failed = await call('read', {}, failsClosed);
    assert.equal(failed.status,503);
    assert.deepEqual(Object.keys(await failed.json()),['error']);
  } finally { db.radiusNetwork.findMany = loadDirectory; }
  assert.equal((await read(failsClosed)).info.routers.length,3);
  console.log('PASS T09 permission load failed closed, HTTP 503, no inventory or fallback grants');
  await replace([rule('routers', fixed)], {
    endsAt: '2021-01-01T00:00:00.000Z',
  });
  await assert.rejects(start('app'));
  await replace([rule('routers', fixed)], { active: false });
  await assert.rejects(start('web'));
  await replace([]);
  const emptyKey = await start('app');
  assert.deepEqual((await read(emptyKey)).values, {});
  assert.equal((await call('read', { routerId: 'r1' }, emptyKey)).status, 403);
  await db.adminUser.update({
    where: { id: delegate.userId },
    data: { isActive: false },
  });
  assert.equal((await call('read', {}, emptyKey)).status, 403);
  await assert.rejects(start('app'));
  console.log('PASS T09 T67 inactive, expired, empty and disabled, four channel combinations enforced');
  const keys = [];
  for (const [username, op] of [
    ['observer', 'subscribers.count'],
    ['cards', 'vouchers.count'],
    ['service', 'routers'],
    ['accounts', 'finance.receipts'],
  ]) {
    const who = await admin({
      ...data,
      person: { ...person, username },
      policy: { ...policy, grants: [rule(op, [], [], true)] },
    });
    const key = await db.$transaction((tx) => newSession(tx, who.userId, who.id, 'app'));
    const { values, info } = await read(key);
    assert.deepEqual(Object.keys(values), [op]);
    assert.ok(!info.routers.some((r) => r.id === 'r4'));
    keys.push({ key, values, info });
  }
  await db.pppoeUser.create({
    data: {
      id: 'other',
      name: 'other',
      username: 'other',
      phone: 'hidden2',
      password: randomUUID(),
      routerId: 'r4',
    },
  });
  await invoice('other-payment', 750, 'other');
  await pay('other-payment', 750);
  await db.router.update({ where: { id: 'r4' }, data: { isActive: false } });
  await db.router.create({
    data: {
      id: 'r6',
      shortname: 'r6',
      name: 'محطة جديدة',
      nasname: '192.0.2.6',
      ipAddress: '192.0.2.6',
      authMode: 'radius',
      secret: randomUUID(),
    },
  });
  await network(b, 'محطة جديدة', ['r6']);
  for (const row of keys) {
    const after = await read(row.key);
    assert.deepEqual(after.values, row.values);
    assert.deepEqual(after.info, row.info);
  }
  console.log('PASS T05 T12 four distinct accounts unchanged by foreign subscriber, receipt and router status');
  // New service after a move, distinct from the late settlement case above.
  const month = new Date('2026-01-31T21:00:00Z');
  await db.pppoeUser.update({
    where: { id: 'test' },
    data: { routerId: 'r1' },
  });
  await invoice('first-service', 1000);
  await pay('first-service', 1000, 'cash', new Date(+month - 1));
  await db.pppoeUser.update({
    where: { id: 'test' },
    data: { routerId: 'r3' },
  });
  await invoice('new-service', 500);
  await pay('new-service', 500, 'cash', month);
  const accountant = keys[3].key;
  const report = async (month, routerId) =>
    (await read(accountant, { month, routerId })).values['finance.receipts'].amount;
  assert.equal(await report('2026-01', 'r1'), '2000');
  assert.equal(await report('2026-02', 'r1'), '0');
  assert.equal(await report('2026-02', 'r3'), '500');
  assert.equal(await report('2026-02'), '500');
  assert.equal(await report('2026-01'), '2500');
  assert.equal(await report('2025-12'), '500');
  console.log('PASS T18 T21 new service after transfer, receipt deltas 1000 and 500, month and year in Aden');
  // Equal internal addresses belong to distinct, explicitly bound paths.
  for (const [org,r] of [[a,'r1'],[b,'r4']]) {
    const id = 'node-'+r;
    await db.antennaNode.create({data:{id,routerId:r,areaId:'area-'+r,name:id,
      address:'192.168.236.2',fingerprint:randomUUID(),config:{},vault:'',request:'probe'}});
    await admin({action:'bind',organizationId:org,kind:'antenna',routerId:r,resourceId:id,confirm:true});
    await db.starlinkTerminal.create({data:{id:'dish-'+r,name:'dish-'+r,site:'test',routerId:r,wanPort:'WAN1',endpointKey:'isolated-'+r}});
    await admin({action:'bind',organizationId:org,kind:'terminal',routerId:r,resourceId:'dish-'+r,confirm:true});
  }
  const rights = ['antennas.view','starlink.view'];
  const actions = [...rights,'antennas.remove','starlink.remove'];
  const watcher = await staff('watchonly',rights.map(k=>rule(k,['r1'])));
  const dev = await staff('dev',actions.map(k=>rule(k,['r1'])));
  const neighbor = await admin({...data,organizationId:b,person:{...person,username:'neighbor'},
    policy:{...policy,grants:[...actions,'finance.receipts'].map(k=>rule(k,['r4']))}});
  const nt = await db.$transaction(tx=>newSession(tx,neighbor.userId,neighbor.id,'app'));
  const beforeB = (await read(nt)).values;
  const beforeA = (await read(dev)).values;
  const departing = await staff('departing',rights.map(k=>rule(k,['r1'])));
  const outgoing = (await authority(db,{token:departing,channel:'app'})).member;
  const bindingKey = {kind_resourceId:{kind:'terminal',resourceId:'dish-r1'}};
  const terminalOrigin = await db.managementResource.findUniqueOrThrow({where:bindingKey});
  const pendingProbe = await db.antennaNode.findUniqueOrThrow({where:{id:'node-r1'}});
  assert.equal(pendingProbe.request,'probe');
  const fetchNodes=db.antennaNode.findMany;
  // Permission is revoked after the queued probe's inventory was loaded, while
  // the old HTTP handler is still awaiting the result from the device store.
  try{
    db.antennaNode.findMany=async args=>{
      const rows=await fetchNodes(args);
      await admin({...data,userId:outgoing.userId,version:outgoing.version,
        policy:{...policy,grants:[rule('presence',['r1'])]}});
      return rows;
    };
    const refused=await call('read',{},departing);
    assert.equal(refused.status,403);
    assert.deepEqual(Object.keys(await refused.json()),['error']);
  }finally{db.antennaNode.findMany=fetchNodes}
  const assigned=await staff('incoming',rights.map(k=>rule(k,['r1'])));
  assert.deepEqual((await read(assigned)).values['starlink.view'],[{name:'dish-r1'}]);
  assert.deepEqual(await db.managementResource.findUniqueOrThrow({where:bindingKey}),terminalOrigin);
  assert.equal((await call('read',{},departing)).status,403);
  console.log('PASS R26 T58 pending local probe, revocation before response, new delegate reads dish, same ownership proof');
  const stolen={action:'bind',organizationId:a,kind:'terminal',routerId:'r1',resourceId:'dish-r4',confirm:true};
  await assert.rejects(admin(stolen));
  const switchOwner={action:'assign',organizationId:a,networkId:tarim,routerIds:['r4'],confirm:true};
  await assert.rejects(admin(switchOwner));
  assert.equal((await call('assign',switchOwner,dev)).status,400);
  assert.deepEqual((await read(nt)).values,beforeB);
  console.log('PASS T14 unauthorized reassignment and duplicate ownership denied, foreign directory unchanged');
  const observer = (await read(watcher)).values;
  assert.equal(JSON.stringify(observer).includes('removal'),false);
  assert.equal(JSON.stringify(observer).includes('fingerprint'),false);
  for(const op of rights) {
    assert.equal(beforeA[op].length,1);
    assert.equal(beforeB[op].length,1);
    assert.ok(beforeA[op][0].name.endsWith('r1') && beforeB[op][0].name.endsWith('r4'));
    const entry=beforeA[op][0].removal;
    const remove=(key,ref)=>call('removeDevice',{...ref,confirm:true},key);
    assert.equal((await remove(watcher,entry)).status,403);
    assert.equal((await remove(dev,beforeB[op][0].removal)).status,403);
    assert.equal((await remove(dev,{...entry,revision:entry.revision+1})).status,403);
    assert.equal((await remove(dev,entry)).status,200);
    assert.equal((await remove(dev,entry)).status,403);
    assert.deepEqual((await read(dev)).values[op],[]);
  }
  assert.deepEqual((await read(nt)).values,beforeB);
  const oldNode = await db.antennaNode.findUniqueOrThrow({where:{id:'node-r1'}});
  assert.equal(oldNode.state,'ARCHIVED');
  assert.equal(oldNode.request,null);
  const dish = await db.starlinkTerminal.findUniqueOrThrow({where:{id:'dish-r1'}});
  assert.equal(dish.endpointKey,null); assert.equal(dish.routerId,null); assert.equal(dish.linkVersion,2);
  assert.equal(await db.managementEvent.count({where:{action:{in:['ANTENNA_ARCHIVE','TERMINAL_DETACH']}}}),2);
  console.log('PASS T04 T60 T61 similar names and identical IP, restricted local detach, audit retained, no change to neighboring devices');
  const joined = await staff('bothsites',[rule('routers',[],[],true),rule('finance.receipts',[],[],true)]);
  const checkSites = async (n,m) => {
    for (const [networkId,count,amount] of [[tarim,n,'2000'],[mukalla,m,'500'],[undefined,n+m,'2500']]) {
      const result = await read(joined,{networkId});
      assert.equal(result.values.routers.length,count);
      assert.equal(result.values['finance.receipts'].amount,amount);
    }
  };
  await checkSites(3,1);
  const extra=['r7','r8','r9'];
  await db.router.createMany({data:extra.map((id,index)=>({id,name:id,shortname:id,ipAddress:'192.0.2.'+(index+7),
    nasname:'192.0.2.'+(index+7),authMode:'radius',secret:randomUUID()}))});
  await admin({action:'assign',organizationId:a,networkId:mukalla,routerIds:extra,confirm:true});
  await checkSites(3,4);
  console.log('PASS T03 Tarim / Mukalla counts 3:1 then 3:4, financial origin 2000/500, aggregate 2500');
  // An accepted login alone is not evidence of working accounting.
  const receive='notifications.receive';
  const alertRules=[rule(receive,['r7','r8']),rule('notifications.view',['r7'])];
  const alerts=await staff('alerts',alertRules);
  const recipient=(await authority(db,{token:alerts,channel:'app'})).member;
  const other=await admin({...data,organizationId:b,userId:recipient.userId,policy:{
    ...policy,grants:[rule(receive,['r4']),rule('notifications.view',['r4'])]}});
  const inbox=async key=>(await read(key)).values[receive];
  const observed=Date.now();
  const attemptRow=(id,seconds)=>({id:randomUUID().replaceAll('-',''),routerId:id,sourceIp:'192.0.2.'+id.slice(1),
    outcome:'ACCEPT',createdAt:new Date(observed-seconds*1000),voucherId:card.id});
  await db.radiusAttempt.createMany({data:[attemptRow('r7',40),attemptRow('r8',30)]});
  assert.deepEqual(await inbox(alerts),[]);
  await db.radiusAttempt.createMany({data:[attemptRow('r7',1000),attemptRow('r7',1100),attemptRow('r8',1200)]});
  const notices=await inbox(alerts);
  assert.equal(notices.length,2);
  assert.deepEqual(await inbox(alerts),notices);
  assert.ok(notices.every(n=>!n.detail && n.title.includes('محاسبة')));
  const alert=notices.find(n=>n.canOpen).key;
  const details=(await read(alerts,{alert})).values[receive].find(n=>n.detail).detail;
  assert.equal(details.router,'r7');
  assert.equal(details.lastAccounting,null);
  assert.equal((await call('read',{alert:notices.find(n=>!n.canOpen).key},alerts)).status,403);
  assert.equal((await call('read',{alert},watcher)).status,403);
  await db.sessionObservation.create({data:{routerId:'r8',kind:'acct-stop',readAt:new Date()}});
  assert.equal((await inbox(alerts)).length,1);
  console.log('PASS R31 accept without accounting after grace, one alert per source, no inferred usage, recovery cleared, details separately authorized');
  // Swap membership when the SQL result is ready, before delivery.
  const raw=db.$queryRaw;
  let movedToken;
  try {
    db.$queryRaw=async (...args)=>{
      const rows=await raw.apply(db,args);
      if(args[0].join?.('').includes('AS first, MAX(t.created_at)')){
        const switched=await call('switch',other.id,alerts);
        assert.equal(switched.status,200);
        movedToken=(await switched.json()).token;
      }
      return rows;
    };
    const stale=await call('read',{alert},alerts);
    assert.equal(stale.status,403);
    assert.deepEqual(Object.keys(await stale.json()),['error']);
  }finally{db.$queryRaw=raw}
  assert.ok(movedToken);
  assert.equal((await call('read',{alert},movedToken)).status,403);
  assert.equal((await call('read',{alert},alerts)).status,403);
  const another=await db.$transaction(tx=>newSession(tx,recipient.userId,recipient.id,'app'));
  const pending=(await inbox(another))[0].key;
  await admin({...data,userId:recipient.userId,version:recipient.version,policy:{...policy,grants:[rule(receive,['r7'])]}});
  assert.equal((await call('read',{alert:pending},another)).status,403);
  console.log('PASS T10 T69 membership changed mid-delivery, previous and foreign alert links denied, details revoked');
  const timings=[];
  const begin=performance.now();
  await Promise.all(Array.from({length:4},async (_,index)=>{
    for(let j=0;j<25;j++){
      const first=(index+j)%2===0;
      const ts=performance.now();
      const {values}=await read(first?accountant:nt);
      assert.equal(values['finance.receipts'].amount,first?'2500':beforeB['finance.receipts'].amount);
      assert.equal(values['finance.receipts'].sites.length,first?7:1);
      timings.push(performance.now()-ts);
    }
  }));
  timings.sort((a,b)=>a-b);
  console.log('MEASURE 2 tenants 4 readers 100 reads duration ms',Math.round(performance.now()-begin),
    'p50/p95/p99 ms',...[49,94,98].map(i=>timings[i].toFixed(2)));
  process.env.NETWORK_MANAGER_ENABLED = 'false';
  await assert.rejects(authority(db, { token: second, channel: 'web' }));
  assert.equal((await loginPolicy(db, card.code, '192.0.2.1')).kind, 'voucher');
  console.log(
    'PASS T10 T15 T18 T41 T67 T77 stale access denied, 1000 + 500 = 1500, subscriber policy independent',
  );
}
main()
  .catch((e) => {
    console.error(
      e.name,
      e.message?.split('\n').slice(-1)[0]?.slice(0, 140),
      e.stack
        ?.split('\n')
        .filter((l) => l.includes('p0-owners'))
        .slice(0, 3),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    require('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore();
    await db.$disconnect();
  });
