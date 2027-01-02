// Only run from scripts/central-failover.lab.sh in a disposable database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '33953');
assert.equal(url.pathname, '/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
const fs = require('node:fs');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(process.env.LAB_TMPDIR || require('node:os').tmpdir(),'private-'));
process.env.UPLOAD_DIR = tmp;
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
  {
    const {password}=await db.adminUser.findUniqueOrThrow({where:{id:member.userId},select:{password:true}});
    await db.adminUser.update({where:{id:'old'},data:{password}});
    for(const channel of ['web','app']){
      const refused=await call('login',{username:'old',password:pass},null,channel);
      assert.equal(refused.status,401);
      assert.equal((await refused.json()).token,undefined);
    }
    assert.equal((await db.adminUser.findUniqueOrThrow({where:{id:'old'}})).role,'COLLECTOR');
    assert.equal(await db.managementMembership.count({where:{userId:'old'}}),0);
    console.log('PASS F10 existing collector using valid fixture credentials denied manager membership and login via web and app');
  }
  const ctx = await authority(db, app);
  {
    // A synthetic administrative session with the current role cannot grant
    // entry through legacy generic handlers even if the account is active.
    const {verifyAuth}=require('../src/server/auth/config.ts');
    const {encode}=require('next-auth/jwt');
    const attachment = ['pppoe-customers','id-cards',randomUUID()+'.jpg'];
    const marker = randomUUID();
    fs.mkdirSync(path.join(tmp,...attachment.slice(0,-1)),{recursive:true});
    fs.writeFileSync(path.join(tmp,...attachment),marker);
    await db.pppoeUser.create({data:{id:marker,name:marker,username:marker,phone:'',password:randomUUID(),
      routerId:'r4',idCardPhoto:'/uploads/'+attachment.join('/')}});
    // NextAuth gets its request context from Next's header store in production.
    // Supply just the store here. Decode the real JWT and run each real GET.
    const slot = require.resolve('next/headers');
    require(slot);
    const originalHeaders = require.cache[slot].exports;
    try {
      for (const [id,role,permitted] of [[root,'SUPER_ADMIN',true],[member.userId,'NETWORK_ADMIN',false]]) {
        const cookie=await encode({secret:process.env.NEXTAUTH_SECRET,maxAge:60,token:{id,sub:id,role,username:id}});
        const request=new NextRequest('https://lab.invalid/api/admin/search?q='+marker,{
          headers:{cookie:'next-auth.session-token='+cookie+'; __Secure-next-auth.session-token='+cookie}});
        require.cache[slot].exports = {...originalHeaders,headers:async()=>request.headers,cookies:async()=>request.cookies};
        assert.equal(!!(await verifyAuth(request)),permitted);
        const routes = [
          ['admin/search',require('../src/app/api/admin/search/route.ts')],
          ['settings/map',require('../src/app/api/settings/map/route.ts')],
          ['customers/with-location',require('../src/app/api/customers/with-location/route.ts')],
          ['network/nodes',require('../src/app/api/network/nodes/route.ts')],
          ['network/connections',require('../src/app/api/network/connections/route.ts')],
          ['admin/payment-proofs',require('../src/app/api/admin/payment-proofs/route.ts')],
        ];
        if (!permitted) routes.push(
          ['backup/download/'+marker,require('../src/app/api/backup/download/[id]/route.ts')],
          ['invoices/export',require('../src/app/api/invoices/export/route.ts')],
          ['sessions/export',require('../src/app/api/sessions/export/route.ts')],
          ['hotspot/voucher/export',require('../src/app/api/hotspot/voucher/export/route.ts')],
        );
        for(const [route,handler] of routes) {
          const req=new NextRequest('https://lab.invalid/api/'+route+'?routerId=r4&q='+marker,{headers:request.headers});
          const response=await handler.GET(req,{params:Promise.resolve({id:marker})});
          assert.equal(response.status,permitted?200:403,route+' '+response.status);
          if(!permitted) assert.equal((await response.text()).includes(marker),false);
        }
        const read = require('../src/app/api/uploads/[...path]/route.ts').GET;
        const doc = await read(new NextRequest('https://lab.invalid/api/uploads/'+attachment.join('/'),
          {headers:request.headers}), {params:Promise.resolve({path:attachment})});
        assert.equal(doc.status,permitted?200:404);
        assert.equal(await doc.text(),permitted?marker:'');
        assert.match(doc.headers.get('Cache-Control'),/no-store/);
      }
    } finally {
      require.cache[slot].exports = originalHeaders;
      await db.pppoeUser.delete({where:{id:marker}});
      fs.rmSync(tmp,{recursive:true,force:true});
    }
    console.log('PASS T11 signed NextAuth cookie, scoped delegation refused search, map settings, locations, nodes, connections, proofs, backup, three exports and private file');
    console.log('PASS T11 separate staff JWT boundary, live root allowed, active delegated account denied');
  }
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
  const checkHistory = async () => {
    const res = await call('batches', { page: 1 }, printer);
    assert.equal(res.status, 200);
    return (await res.json()).batches.find(b=>b.batchCode===body.batchCode);
  };
  const wrongTemplate=await checkHistory();
  assert.equal(wrongTemplate.printable,false);
  assert.ok(wrongTemplate.reason);
  const foreignPdf = await outputReceipt(token,false);
  assert.equal(foreignPdf.status,403);
  assert.equal(foreignPdf.headers.has('content-disposition'),false);
  assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:body.batchCode}})).printCount,0);
  await db.voucherTemplate.update({where:{id:'p'},data:{routerId:null}});
  const previousPdf=process.env.VOUCHER_PDF_ENABLED;
  try{
    process.env.VOUCHER_PDF_ENABLED='false';
    const disabled=await checkHistory();
    assert.equal(disabled.printable,false);
    assert.match(disabled.reason,/PDF/);
  }finally{
    if(previousPdf===undefined)delete process.env.VOUCHER_PDF_ENABLED;
    else process.env.VOUCHER_PDF_ENABLED=previousPdf;
  }
  assert.equal((await checkHistory()).printable,true);
  console.log('PASS HRN-13 disabled PDF or foreign template not offered in delegated history; restored on correct scope');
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
  const target = {scope:'selected',filters:{batchCode:disposable.batchCode},ids:[unused.id]};
  assert.equal((await call('transition',{ ...command,card:unused.id,batchCode:disposable.batchCode,action:'delete'},operator)).status,403);
  const preview = await (await call('removal',{...target,action:'preview'},operator)).json();
  assert.equal(preview.hard,1);
  const approved = {...target,action:'confirm',token:preview.token};
  assert.equal((await call('removal',approved,operator)).status,200);
  assert.notEqual((await call('removal',approved,operator)).status,200);
  assert.equal(await db.hotspotVoucher.count({ where: { id: unused.id } }), 0);
  console.log(
    'PASS delegated masked inventory, freeze/resume, stale revision, printed protection and unused deletion',
  );
  const shared = {...disposable,batchCode:'BATCH-'+randomUUID().replaceAll('-','').slice(0,24)};
  assert.equal((await issue(ctx,app,shared)).issued,1);
  const joint=await db.hotspotVoucher.findFirstOrThrow({where:{batchCode:shared.batchCode}});
  await db.hotspotVoucher.update({where:{id:joint.id},data:{soldAt:new Date(),status:'SOLD'}});
  const retireRights=['vouchers.batch_history','vouchers.view','vouchers.retire'];
  const one=await staff('tarimonly',retireRights.map(op=>rule(op,['r1','r2'])));
  const both=await staff('retireboth',retireRights.map(op=>rule(op,['r1','r2','r3'])));
  const victim={scope:'selected',ids:[joint.id],filters:{batchCode:shared.batchCode}};
  const plan={...victim,action:'preview'};
  for(const user of [one,operator,printer])assert.equal((await call('removal',plan,user)).status,403);
  await db.hotspotVoucher.update({where:{id:joint.id},data:{status:'ACTIVE'}});
  assert.equal((await call('removal',plan,both)).status,403);
  await db.hotspotVoucher.update({where:{id:joint.id},data:{status:'SOLD'}});
  const retiredPlan=await (await call('removal',plan,both)).json();
  assert.equal(retiredPlan.retired,1);
  const commit={...victim,action:'confirm',token:retiredPlan.token};
  await db.managementSession.update({where:{digest:fingerprint(both)},data:{revokedAt:new Date()}});
  assert.equal((await call('removal',commit,both)).status,403);
  const live=await staff('retirelive',retireRights.map(op=>rule(op,['r1','r2','r3'])));
  assert.notEqual((await call('removal',commit,live)).status,200);
  const currentPlan=await (await call('removal',plan,live)).json();
  assert.equal((await call('removal',{...commit,token:currentPlan.token},live)).status,200);
  const gone=await (await call('stock',{batchCode:shared.batchCode,page:1},live)).json();
  assert.equal(gone.cards.length,0);
  assert.equal((await loginPolicy(db,joint.code,'192.0.2.1')).kind,'deny');
  console.log('PASS removal 15–17 both networks required, no implicit grants or cross-session preview, withdrawal enforced');
  const scopeFixtures=[];
  {
    const two={...disposable,total:2,digest:(await review(db,ctx,intent,'plan',2)).digest,
      batchCode:'BATCH-'+randomUUID().replaceAll('-','').slice(0,24)};
    assert.equal((await issue(ctx,app,two)).issued,2);
    const pair=await db.hotspotVoucher.findMany({where:{batchCode:two.batchCode}});
    scopeFixtures.push(...pair.map(x=>x.id));
    const request={scope:'selected',filters:{batchCode:two.batchCode},action:'preview',ids:pair.map(x=>x.id)};
    for(const who of [operator,live]) assert.equal((await call('removal',request,who)).status,403);
    const adminFor=async (name,op)=>staff(name,['vouchers.view','vouchers.batch_history',op].map(x=>rule(x,['r1','r2','r3'])));
    const deleteOnly=await adminFor('deleteonly','vouchers.delete');
    const oneCard={...request,ids:[pair[0].id]};
    assert.equal((await call('removal',oneCard,deleteOnly)).status,200);
    await db.hotspotVoucher.update({where:{id:pair[0].id},data:{status:'ACTIVE'}});
    assert.equal((await call('removal',oneCard,deleteOnly)).status,403);
    assert.equal((await call('removal',{...oneCard,mode:'RETIRE_ONLY'},deleteOnly)).status,403);
    assert.equal((await call('transition',{...command,card:pair[0].id,batchCode:two.batchCode,action:'retry'},deleteOnly)).status,403);
    await db.hotspotVoucher.update({where:{id:pair[0].id},data:{status:'WAITING'}});
    console.log('PASS C10 delete-only operator allowed eligible individual preview, no active removal or disconnect');
    const many=await adminFor('bulkstaff','vouchers.delete.bulk');
    assert.equal((await call('removal',request,many)).status,200);
    const single={...request,mode:'RETIRE_ONLY',ids:[pair[0].id]};
    assert.equal((await call('removal',single,operator)).status,403);
    assert.equal((await call('removal',single,many)).status,403);
    const quote=await (await call('removal',single,live)).json();
    assert.equal(quote.hard,0);assert.equal(quote.retired,1);
    const write={...single,token:quote.token,action:'confirm'};
    assert.notEqual((await call('removal',{...write,mode:'AUTO'},live)).status,200);
    assert.equal((await call('removal',write,live)).status,200);
    const recovered=await (await call('removal',{...write,action:'result'},live)).json();
    assert.equal(recovered.recovered,true);assert.equal(recovered.retired,1);
    assert.ok((await db.hotspotVoucher.findUniqueOrThrow({where:{id:pair[0].id}})).retiredAt);
    const history=await (await call('batches',{page:1},printer)).json();
    const ledgerUser=await adminFor('auditonly','vouchers.removal.history');
    const ledgerQuery={batchCode:two.batchCode,page:1};
    const hidden=await (await call('stock',ledgerQuery,live)).json();
    assert.equal(hidden.history,undefined);
    const auditStock=await (await call('stock',ledgerQuery,ledgerUser)).json();
    assert.equal(auditStock.history.length,1);
    assert.equal(auditStock.history[0].evidence.retired,1);
    assert.ok(!JSON.stringify(auditStock.history).includes(pair[0].code));
    const narrowAudit=await staff('audittarim',['vouchers.view','vouchers.batch_history','vouchers.removal.history']
      .map(op=>rule(op,['r1','r2'])));
    assert.equal((await call('stock',ledgerQuery,narrowAudit)).status,403);
    assert.notEqual((await call('stock',ledgerQuery,second,'web')).status,200);
    console.log('PASS C25 no implicit history, explicit masked audit, shared destination and foreign membership refused');
    const incomplete=history.batches.find(x=>x.batchCode===two.batchCode);
    assert.equal(incomplete.remaining,1);assert.equal(incomplete.removed,1);
    assert.equal(incomplete.printable,false);assert.ok(incomplete.reason);
    const old=await adminFor('expiredstaff','vouchers.retire.expired');
    await db.hotspotVoucher.update({where:{id:pair[1].id},data:{status:'EXPIRED'}});
    const expired={action:'preview',scope:'expired',mode:'RETIRE_ONLY',filters:request.filters};
    assert.equal((await call('removal',expired,live)).status,403);
    assert.equal((await call('removal',expired,old)).status,200);
    const batchUser=await adminFor('batchstaff','vouchers.retire.batch');
    assert.equal((await call('removal',{...expired,scope:'batch'},batchUser)).status,200);
    assert.equal((await call('balance',{card:pair[1].id,batchCode:two.batchCode},live)).status,403);
    const reader=await adminFor('balanceop','vouchers.balance.view');
    const read=await call('balance',{card:pair[1].id,batchCode:two.batchCode},reader);
    assert.equal(read.status,200);assert.ok(!JSON.stringify(await read.json()).includes(pair[1].code));
    const applyPlan = async (user, input, hard, retired) => {
      const previewResponse = await call('removal',input,user);
      assert.equal(previewResponse.status,200);
      const result = await previewResponse.json();
      assert.equal(result.hard,hard);
      assert.equal(result.retired,retired);
      const confirmed = await call('removal',{...input,action:'confirm',token:result.token},user);
      assert.equal(confirmed.status,200);
      const receipt=await confirmed.json();
      assert.equal(receipt.hard,hard);
      assert.equal(receipt.retired,retired);
    };
    await applyPlan(old,expired,0,1);
    assert.ok((await db.hotspotVoucher.findUniqueOrThrow({where:{id:pair[1].id}})).retiredAt);
    for(const scope of ['selected','batch']) {
      const batchCode = 'BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
      assert.equal((await issue(ctx,app,{...two,batchCode})).issued,2);
      const ids=(await db.hotspotVoucher.findMany({where:{batchCode}})).map(row=>row.id);
      assert.equal(ids.length,2);
      if(scope==='selected'){
        const disconnectOnly=await adminFor('disconnectonly','vouchers.disconnect');
        assert.equal((await call('removal',{...single,ids:[ids[0]],filters:{batchCode}},disconnectOnly)).status,403);
        await applyPlan(many,{...request,ids,filters:{batchCode}},2,0);
        assert.equal(await db.hotspotVoucher.count({where:{batchCode}}),0);
      }else{
        await applyPlan(batchUser,{...expired,scope,filters:{batchCode}},0,2);
        assert.equal(await db.hotspotVoucher.count({where:{batchCode,retiredAt:{not:null}}}),2);
        scopeFixtures.push(...ids);
      }
    }
    console.log('PASS C07 C08 C09 C11 separate grants confirmed bulk delete, expired and whole batch retire, disconnect alone denied');
    console.log('PASS C04-C09 C27 A46 single/bulk/batch/expired, retained unused card, masked balance and lost-response receipt');
  }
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
  const assignedIds=[];
  // A single batch crosses the distributor boundary, never the owner boundary.
  {
    const {transferStock}=require('../src/server/services/voucher-transfer.ts');
    for (const r of ['r1','r4']) await db.agent.create({data:{
      id:'agent-'+r,name:'الموزع',phone:'lab-'+r,routerId:r,canSell:true,balance:1000,
    }});
    const restricted = await staff('combo',[...printing.map(op=>rule(op,['r1'])),
      rule('finance.receipts',['r3']),rule('presence',['r1','r2'])]);
    const stranger=await admin({...data,organizationId:b,person:{...person,username:'outsiderprinter'},
      policy:{...policy,grants:[...printing,'vouchers.issue'].map(k=>rule(k,['r4']))}});
    const outside=await db.$transaction(tx=>newSession(tx,stranger.userId,stranger.id,'app'));
    const intent={kind:'routers',ids:['r1']};
    const draft=await review(db,ctx,intent,'plan',1);
    const batchCode='BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
    const request={...body,batchCode,intent,digest:draft.digest};
    assert.equal((await call('issue',request,outside)).status,403);
    assert.equal(await db.hotspotVoucher.count({where:{batchCode}}),0);
    assert.equal((await issue(ctx,app,request)).issued,1);
    const card=await db.hotspotVoucher.findFirstOrThrow({where:{batchCode}});
    assignedIds.push(card.id);
    const visible=async who=>(await history(who)).batches.find(b=>b.batchCode===batchCode);
    assert.equal((await visible(restricted)).printable,true);
    assert.equal(await visible(outside),undefined);
    const pdf=who=>call('pdf',{batchCode,reprint:false},who);
    assert.equal((await pdf(outside)).status,403);
    const assign=(r,preview=true,digest)=>transferStock([card.id],{agentId:'agent-'+r},{routerId:'r1'},root,preview,digest);
    await assert.rejects(assign('r4'));
    const offer=await assign('r1');
    await assign('r1',false,offer.snapshot);
    assert.equal((await db.hotspotVoucher.findUniqueOrThrow({where:{id:card.id}})).agentId,'agent-r1');
    for(const who of [outside,restricted,printer]){
      const denied=await pdf(who);
      assert.equal(denied.status,403);
      assert.equal(denied.headers.has('content-disposition'),false);
      assert.ok(!(await denied.text()).includes(card.code));
      assert.equal(await visible(who),undefined,'assigned batch still advertised');
    }
    assert.equal((await loginPolicy(db,card.code,'192.0.2.1')).kind,'voucher');
    assert.equal((await loginPolicy(db,card.code,'192.0.2.4')).kind,'deny');
    assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}})).printCount,0);
    assert.equal((await call('stock',{batchCode,page:1},operator)).status,403);
    console.log('PASS V03 composite delegation, two owners, rejected foreign issuance and assignment, delegated batch hidden after distributor allocation, no PDF or code');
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
  assert.equal(scopeFixtures.length,4);
  assert.equal(await db.hotspotVoucher.count({where:{id:{in:scopeFixtures},retiredAt:{not:null}}}),4);
  // The additional archive fixture survives revocation and must remain protected.
  assert.equal(await db.hotspotVoucher.count({where:{id:joint.id,retiredAt:{not:null},status:'SOLD'}}),1);
  assert.equal(await db.hotspotVoucher.count({where:{id:{notIn:[used.id,joint.id,...assignedIds,...scopeFixtures]}}}),10);
  assert.equal(await db.hotspotVoucher.count({where:{id:{in:assignedIds},agentId:'agent-r1'}}),1);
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
  const financeOnly = await read(accountant);
  assert.deepEqual(Object.keys(financeOnly.values),['finance.receipts']);
  assert.deepEqual(Object.keys(beforeA).sort(),rights.slice().sort());
  assert.equal((await call('export',{month:'2026-01'},dev)).status,403);
  assert.equal((await call('export',{month:'2026-01'},watcher)).status,403);
  const departing = await staff('departing',rights.map(k=>rule(k,['r1'])));
  const outgoing = (await authority(db,{token:departing,channel:'app'})).member;
  const bindingKey = {kind_resourceId:{kind:'terminal',resourceId:'dish-r1'}};
  {
    const withdrawing=await staff('device-withdrawn',actions.map(k=>rule(k,['r1'])));
    const ref=beforeA['starlink.view'][0].removal;
    const original=db.$transaction;
    let intercepted=false;
    try {
      db.$transaction=async function(...args){
        if(!intercepted) {
          intercepted=true;
          await db.managementSession.update({where:{digest:fingerprint(withdrawing)},data:{revokedAt:new Date()}});
        }
        return original.apply(db,args);
      };
      assert.equal((await call('removeDevice',{...ref,confirm:true},withdrawing)).status,403);
    }finally{db.$transaction=original}
    assert.equal(intercepted,true);
    assert.equal((await db.starlinkTerminal.findUniqueOrThrow({where:{id:ref.id}})).linkVersion,ref.revision);
    const events=await db.managementEvent.findMany({where:{action:'OPERATION_INTERRUPTED'}});
    assert.deepEqual(events.map(e=>e.evidence.action).sort(),['pdf','removeDevice']);
    console.log('PASS T16 PDF and local device command revoked in flight, no download, no device write, interrupted events retained');
  }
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
  const maintainer=await staff('labInventory',[...actions,'starlink.monitor','starlink.update','starlink.create','antennas.monitor',
    'antennas.update'].map(k=>rule(k,['r1'])));
  const addDish={kind:'registerTerminal',name:'local',site:'lab',routerId:'r1',wanPort:'WAN2',confirm:true};
  assert.equal((await call('editDevice',addDish,watcher)).status,403);
  assert.equal((await call('editDevice',{...addDish,routerId:'r4'},maintainer)).status,403);
  assert.equal((await call('editDevice',addDish,maintainer)).status,200);
  assert.equal((await call('editDevice',addDish,maintainer)).status,403);
  const monitored=(await read(maintainer)).values;
  const localDish=monitored['starlink.view'].find(t=>t.name==='local');
  assert.equal(localDish.reading,null);
  assert.equal(monitored['antennas.view'][0].reading,null);
  assert.equal((await read(watcher)).values['antennas.view'][0].reading,undefined);
  const edit={...localDish.edit,name:'local-two',confirm:true};
  assert.equal((await call('editDevice',edit,watcher)).status,403);
  assert.equal((await call('editDevice',edit,maintainer)).status,200);
  assert.equal((await call('editDevice',edit,maintainer)).status,403);
  const updated=(await read(maintainer)).values['starlink.view'].find(t=>t.name==='local-two');
  assert.equal((await call('removeDevice',{...updated.removal,confirm:true},maintainer)).status,200);
  assert.equal((await db.starlinkTerminal.findUniqueOrThrow({where:{id:edit.id}})).routerId,null);
  console.log('PASS F25 F27 F28 local register, duplicate and stale edits denied, monitor isolated, detach without provider');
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
    assert.equal((await remove(accountant,entry)).status,403);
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
  const removals=await db.managementEvent.findMany({where:{action:{in:['ANTENNA_ARCHIVE','TERMINAL_DETACH']}},
    select:{resource:true,action:true}});
  assert.equal(removals.length,3);
  assert.deepEqual(removals.filter(x=>x.action==='TERMINAL_DETACH').map(x=>x.resource).sort(),[edit.id,'dish-r1'].sort());
  assert.deepEqual(removals.filter(x=>x.action==='ANTENNA_ARCHIVE').map(x=>x.resource),['node-r1']);
  {
    const registrar=await staff('enrollradio',['antennas.view','antennas.create','antennas.monitor'].map(k=>rule(k,['r1'])));
    const hidden=randomUUID();
    const node=await db.antennaNode.create({data:{id:'radio-approved',routerId:'r1',areaId:'area-r1',
      name:'approved',address:'192.168.236.4',fingerprint:randomUUID(),vault:hidden,
      config:{},latest:{collectedAt:Date.now(),ssh:false,issue:'UNSUPPORTED',raw:hidden,signal:0}}});
    const binding={action:'bind',kind:'antenna',resourceId:node.id,routerId:'r1',organizationId:a,confirm:true};
    const offer={...binding,enrollment:'offer'};
    const cancel={...binding,enrollment:'cancel'};
    await assert.rejects(admin({...offer,routerId:'r4'}));
    await admin(offer);
    const invitation=async()=> {
      const view=(await read(registrar)).values;
      assert.equal(view['antennas.view'].length,0);
      assert.equal(view['antennas.create'].length,1);
      assert.ok(!JSON.stringify(view).includes(hidden));
      return {...view['antennas.create'][0].request,confirm:true};
    };
    assert.equal((await read(watcher)).values['antennas.create'],undefined);
    const first=await invitation();
    assert.equal((await call('editDevice',first,watcher)).status,403);
    assert.equal((await call('editDevice',first,nt)).status,403);
    await admin(cancel);
    assert.equal((await call('editDevice',first,registrar)).status,403);
    await admin(offer);
    await db.antennaNode.update({where:{id:node.id},data:{revision:{increment:1}}});
    assert.equal((await read(registrar)).values['antennas.create'].length,0);
    await admin(cancel);
    await admin(offer);
    const request=await invitation();
    assert.equal((await call('editDevice',{...request,address:node.address},registrar)).status,400);
    assert.equal((await call('editDevice',request,registrar)).status,200);
    assert.equal((await call('editDevice',request,registrar)).status,403);
    await assert.rejects(admin(cancel));
    const accepted=(await read(registrar)).values;
    assert.equal(accepted['antennas.create'].length,0);
    assert.equal(accepted['antennas.view'].length,1);
    assert.equal(accepted['antennas.view'][0].reading,null);
    assert.equal(accepted['antennas.view'][0].removal,undefined);
    const events=await db.managementEvent.findMany({where:{resource:node.id}});
    assert.equal(events.filter(e=>e.action==='ANTENNA_REGISTER').length,1);
    for(const item of [hidden,node.fingerprint,node.address]) assert.ok(!JSON.stringify([accepted,events]).includes(item));
    assert.equal((await db.antennaNode.findUniqueOrThrow({where:{id:node.id}})).request,null);
    assert.equal(accepted['antennas.view'][0].check,undefined);
    const operator=await staff('checkradio',['antennas.view','antennas.monitor','antennas.testConnection'].map(k=>rule(k,['r1'])));
    const check={...(await read(operator)).values['antennas.view'][0].check,confirm:true};
    assert.equal(check.kind,'checkAntenna');
    assert.equal((await call('editDevice',check,registrar)).status,403);
    assert.equal((await call('editDevice',{...check,host:node.address},operator)).status,400);
    assert.equal((await call('editDevice',check,operator)).status,200);
    assert.equal((await call('editDevice',check,operator)).status,403);
    assert.equal((await read(operator)).values['antennas.view'][0].checking,true);
    const queued=await db.antennaNode.findUniqueOrThrow({where:{id:node.id}});
    const {probeActor}=require('../src/server/owners/authority.ts');
    const current=await authority(db,{token:operator,channel:'app'});
    assert.equal(await probeActor(db,queued),current.member.userId);
    await db.managementSession.update({where:{id:current.sessionId},data:{revokedAt:new Date()}});
    await assert.rejects(probeActor(db,queued),/MANAGEMENT_DENIED/);
    await db.antennaNode.update({where:{id:node.id},data:{nextCheck:new Date(0)}});
    let contacts=0;
    const noIO=async()=>{contacts++;throw Error('unexpected read')};
    const {tick}=require('../src/server/antennas/worker.ts');
    await tick(db,1,{ping:noIO,ssh:noIO,snmp:noIO,httpsStatus:noIO});
    const refused=await db.antennaNode.findUniqueOrThrow({where:{id:node.id}});
    assert.equal(refused.request,null);
    assert.equal(refused.lease,null);
    assert.equal(contacts,0);
    assert.equal(await db.antennaEvent.count({where:{nodeId:node.id,code:'PROBE_DENIED'}}),1);
    await db.antennaNode.update({where:{id:node.id},data:{latest:{checkedAt:Date.now(),reach:true,ssh:false,issue:'UNSUPPORTED',raw:hidden}}});
    const afterCheck=(await read(registrar)).values['antennas.view'][0];
    assert.equal(afterCheck.diagnostic.state,'unsupported');
    assert.equal(afterCheck.reading,null);
    assert.ok(!JSON.stringify(afterCheck).includes(hidden));
    console.log('PASS F20 queued scoped read, revoked before worker dispatch, audited denial with zero transport calls');
    console.log('PASS F19 F22 F29 local approved enrollment, canceled, superseded, wrong owner and replay denied, unsupported has no metrics, no raw credentials in response or audit');
  }
  {
    const config='HADRAMOUT_STARLINK_INVENTORY';
    const route={key:'wan13',endpoint:'192.168.100.113',deviceId:'ut01000000-00000000-00000013'};
    process.env[config]=JSON.stringify([route]);
    const areaId='dish-test-area';
    await db.pppoeArea.create({data:{id:areaId,name:areaId}});
    const dish=await db.starlinkTerminal.create({data:{name:'dish-local',site:'test',routerId:'r1',areaId,
      wanPort:'WAN13',endpointKey:route.key}});
    await admin({action:'bind',kind:'terminal',resourceId:dish.id,routerId:'r1',organizationId:a,confirm:true});
    const operator=await staff('checkdish',['starlink.view','starlink.monitor','starlink.testConnection'].map(k=>rule(k,['r1'])));
    const visible=async key=>(await read(key)).values['starlink.view'].find(r=>r.name===dish.name);
    assert.equal((await visible(maintainer)).check,undefined);
    const cmd={...(await visible(operator)).check,confirm:true};
    assert.equal(cmd.kind,'checkTerminal');
    const {checkTerminal}=require('../src/server/owners/dish-check.ts');
    const credential=token=>({channel:'app',token});
    let calls=0;
    // No real host is contacted. Exercise the same service with a bound test transport.
    const respond=async (host,expected)=>{
      assert.equal(host,route.endpoint);
      assert.equal(expected,route.deviceId);
      calls++;
      return {state:'diagnostics-verified',diagnostics:{id:expected,softwareVersion:'test.sw',
        hardwareVersion:'test.hw',disablementCode:null,activeAlerts:null}};
    };
    assert.equal((await call('editDevice',{...cmd,host:route.endpoint},operator)).status,400);
    for(const key of [nt,watcher,maintainer]) await assert.rejects(checkTerminal(credential(key),cmd,respond));
    assert.equal(calls,0);
    const res=await checkTerminal(credential(operator),cmd,async (...args)=>{
      const r=await respond(...args);
      r.diagnostics.id='another-device';
      return r;
    });
    assert.equal(res.diagnostic,'unconfirmed');
    const n=()=>db.starlinkReading.count({where:{terminalId:dish.id}});
    assert.equal(await n(),0);
    assert.equal((await checkTerminal(credential(operator),cmd,respond)).diagnostic,'verified');
    const shown=await visible(operator);
    assert.equal(shown.reading.software,'test.sw');
    assert.equal(await n(),1);
    assert.ok(!JSON.stringify(shown).includes(route.deviceId));
    assert.ok(!JSON.stringify(shown).includes(route.endpoint));
    const current=await authority(db,credential(operator));
    await assert.rejects(checkTerminal(credential(operator),cmd,async (...args)=>{
      const r=await respond(...args);
      await db.managementSession.update({where:{id:current.sessionId},data:{revokedAt:new Date()}});
      return r;
    }),/MANAGEMENT_DENIED/);
    assert.equal(calls,3);
    assert.equal(await n(),1);
    // Finish this isolated fixture through the real local detach operation.
    // The shared-invoice scenario below must start with its original inventory.
    const removal=(await visible(dev)).removal;
    assert.equal(removal.id,dish.id);
    assert.equal((await call('removeDevice',{...removal,confirm:true},dev)).status,200);
    assert.equal(await visible(dev),undefined);
    assert.equal(await n(),1);
    delete process.env[config];
    console.log('PASS F26 synthetic dish transport, wrong role, endpoint injection, mismatched device and revoked in-flight read denied, one verified reading only');
  }
  console.log('PASS T06 two local device commands denied to finance, device operators and observer refused financial export');
  console.log('PASS T04 T60 T61 similar names and identical IP, restricted local detach, audit retained, no change to neighboring devices');
  {
    const tenant='a'.repeat(64),accountId='shared-account';
    const terminalId='dish-reviewed';
    const old=await db.starlinkTerminal.create({data:{id:terminalId,name:'مشترك',site:'test',routerId:'r1',wanPort:'WAN1',endpointKey:'isolated-r1'}});
    await admin({action:'bind',organizationId:a,kind:'terminal',routerId:'r1',resourceId:terminalId,confirm:true});
    const account=await db.starlinkAccount.create({data:{id:accountId,tenant,number:'synthetic',balances:[{currency:'USD',dueAmount:56}]}});
    const bill=await db.starlinkBill.create({data:{accountId,reference:'two-lines',current:{dueAmount:56},origin:'LAB',review:true}});
    const version=new Date(),lease=new Date(+version+120000);
    const sibling='other-line',profileId='local-line';
    for(const id of [profileId,sibling]){
      await db.starlinkProfile.create({data:{id,name:id,accountId,tenant,terminalId:id===profileId?terminalId:'dish-r4',
        syncLease:id===profileId?lease:null,serviceLine:id}});
    }
    for(const [id,line,state] of [['run',profileId,'RUNNING'],['wait',profileId,'PENDING'],['done',profileId,'DONE'],['other',sibling,'PENDING']]){
      await db.starlinkTask.create({data:{id,tenant,batch:randomUUID(),operatorId:root,accountId,profileId:line,state,version}});
    }
    const siblingBefore=await db.starlinkProfile.findUniqueOrThrow({where:{id:sibling}});
    assert.equal(siblingBefore.terminalId,'dish-r4');
    assert.deepEqual((await read(nt)).values['starlink.view'],[{name:'dish-r4'}]);
    const visible=(await read(dev)).values['starlink.view'];
    assert.deepEqual(visible,[{name:'مشترك'}]);
    const plan=async()=>({action:'detachTerminal',organizationId:a,terminalId,
      digest:(await directory(root)).terminals.find(t=>t.id===terminalId).digest,reason:'فك محلي موثّق',confirm:true});
    const first=await plan();
    assert.equal((await call('removeDevice',{kind:'terminal',id:terminalId,revision:1,updatedAt:old.updatedAt.toISOString(),confirm:true},dev)).status,403);
    await assert.rejects(administer(neighbor.userId,first));
    await assert.rejects(admin({...first,organizationId:b}));
    await db.starlinkProfile.update({where:{id:profileId},data:{updatedAt:new Date(+version+2000)}});
    await assert.rejects(admin(first));
    const fresh=await plan();
    assert.deepEqual(await admin(fresh),{removed:true,cancelled:2,unlinked:1});
    await assert.rejects(admin(fresh));
    const {accept}=require('../src/server/services/starlink-links.ts');
    await assert.rejects(accept({isGlobal:true,isDenied:false},old,{host:null,expected:null}),e=>e.status===409);
    assert.equal((await db.starlinkTask.updateMany({where:{id:'run',version,state:'RUNNING'},data:{state:'DONE'}})).count,0);
    const states=Object.fromEntries((await db.starlinkTask.findMany({where:{accountId}})).map(t=>[t.id,t.state]));
    assert.deepEqual(states,{run:'CANCELLED',wait:'CANCELLED',done:'DONE',other:'PENDING'});
    assert.deepEqual(await db.starlinkBill.findUniqueOrThrow({where:{id:bill.id}}),bill);
    assert.deepEqual(await db.starlinkAccount.findUniqueOrThrow({where:{id:accountId}}),account);
    assert.equal(await db.starlinkProfile.count({where:{accountId,terminalId:null,syncLease:null}}),1);
    assert.deepEqual(await db.starlinkProfile.findUniqueOrThrow({where:{id:sibling}}),siblingBefore);
    assert.deepEqual((await read(nt)).values['starlink.view'],[{name:'dish-r4'}]);
    console.log('PASS T59 two organizations and terminals, two lines on one account, unallocated shared bill withheld, sibling profile unchanged');
    assert.equal((await db.starlinkTerminal.findUniqueOrThrow({where:{id:terminalId}})).routerId,null);
    assert.deepEqual((await read(dev)).values['starlink.view'],[]);
    console.log('PASS T60 reviewed local detach 2 jobs cancelled, old probe refused, 2 profiles and shared account, invoice, sibling task and finished job preserved');
  }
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
  {
    const {transferStock}=require('../src/server/services/voucher-transfer.ts');
    const {importStock}=require('../src/server/services/radius/import-stock.ts');
    const {readVoucherFile}=require('../src/server/services/radius/voucher-file.ts');
    const {printVoucherHtml}=require('../src/server/services/voucher-print.service.ts');
    const {buildOperatorScope}=require('../src/server/auth/tenant-scope.ts');
    const sa=buildOperatorScope(await db.adminUser.findUniqueOrThrow({where:{id:root}}));
    const income={id:'cat-income-hotspot',type:'INCOME',name:'مدفوعات الهوتسبوت'};
    await db.transactionCategory.upsert({where:{id:income.id},create:income,update:{}});
    const code='00'+randomUUID().replaceAll('-','').slice(0,14);
    const source=await readVoucherFile('legacy.csv',Buffer.from('username,password,status,profile\n'+code+',,new,old'),'same');
    const options={batchCode:'legacy-origin',profileId:'plan',routerId:'r1',action:'preview',snapshot:''};
    await assert.rejects(importStock(sa,{...options,routerId:''},source));
    const draft=await importStock(sa,options,source);
    const commit={...options,action:'commit',snapshot:draft.snapshot};
    await db.radiusNetwork.update({where:{id:tarim},data:{name:'تريم الجديدة'}});
    await assert.rejects(importStock(sa,commit,source));
    assert.equal(await db.hotspotVoucher.count({where:{code}}),0);
    commit.snapshot=(await importStock(sa,options,source)).snapshot;
    assert.equal((await importStock(sa,commit,source)).saved,true);
    assert.equal((await importStock(sa,commit,source)).replayed,true);
    const lookup=()=>db.hotspotVoucher.findUniqueOrThrow({where:{code},include:{usageBinding:{include:{snapshot:true}}}});
    const original=await lookup();
    assert.equal(original.usageBinding.snapshot.ownerId,a);
    assert.equal(original.usageBinding.snapshot.primaryRouter,'r1');
    const move=(changes,preview=true,digest)=>transferStock([original.id],changes,{routerId:'r1'},root,preview,digest);
    await assert.rejects(move({routerId:'r4'}));
    await assert.rejects(move({agentId:'agent-r4'}));
    const changes={agentId:'agent-r1'};
    const offer=await move(changes);
    await move(changes,false,offer.snapshot);
    const template=await db.voucherTemplate.findUniqueOrThrow({where:{id:'p'}});
    await db.voucherTemplate.create({data:{id:'new-style',name:'new-style',htmlTemplate:'<div class="hr-voucher-card"><b>{{username}}</b><span dir="rtl">{{usageScope}}</span>{{qr}}</div>',backgroundImage:template.backgroundImage,
      visualConfig:{...design,items:items.map(item=>({...item,color:'#152244'}))}}});
    await db.hotspotProfile.update({where:{id:'plan'},data:{voucherTemplateId:'new-style'}});
    assert.equal((await printVoucherHtml({codes:[code]},'agent-r4')).status,404);
    await db.voucherTemplate.update({where:{id:'new-style'},data:{routerId:'r4'}});
    assert.equal((await printVoucherHtml({codes:[code]},'agent-r1')).status,404);
    assert.equal((await printVoucherHtml({codes:[code],templateId:'new-style'},'agent-r1')).status,404);
    await db.voucherTemplate.update({where:{id:'new-style'},data:{routerId:'r1'}});
    const response=await printVoucherHtml({codes:[code]},'agent-r1');
    assert.equal(response.status,200);
    const rendered=await response.json();
    assert.equal(rendered.template.id,'new-style');
    assert.ok(rendered.html.includes(original.usageBinding.snapshot.label));
    assert.ok(rendered.html.includes(code));
    const result=await lookup();
    assert.equal(result.agentId,'agent-r1');
    assert.deepEqual(result.usageBinding,original.usageBinding);
    for(const key of ['id','routerId','profileId','snapshotSellingPrice','status','firstLoginAt','expiresAt'])assert.equal(result[key],original[key]);
    assert.equal(await db.radacct.count({where:{username:code}}),0);
    for(const n of [1,2,4])assert.equal((await loginPolicy(db,code,'192.0.2.'+n)).kind,n===1?'voucher':'deny');
    console.log('PASS T40 generated legacy CSV, stale commit denied, replay, original scoped card assigned to local agent, switched template, foreign print denied, no usage');
  }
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
  {
    const ghail=await create();
    const authorized=['gh1','gh2','gh3'];
    await db.router.createMany({data:authorized.map((id,i)=>({id,name:id,shortname:id,
      nasname:'192.0.2.'+(221+i),ipAddress:'192.0.2.'+(221+i),authMode:'radius',secret:randomUUID()}))});
    const site=await network(ghail,'غيل بن يمين',authorized);
    const who=await admin({...data,organizationId:ghail,person:{...person,username:'ghailmanager'},
      policy:{...policy,grants:[rule('routers',[],[site]),rule('presence',[],[site])]}});
    const cred=await db.$transaction(tx=>newSession(tx,who.userId,who.id,'app'));
    const reading=await call('read',{},cred);
    assert.equal(reading.status,200);
    const snapshot=await reading.json();
    assert.deepEqual(snapshot.info.routers.map(r=>r.id).sort(),authorized);
    for(const routerId of ['r1','r3','r4']){
      const other=await call('read',{routerId},cred);
      assert.equal(other.status,403);
    }
    assert.equal((await call('stock',{batchCode:body.batchCode,page:1},cred)).status,403);
    console.log('PASS C13 Ghail site exact three routers, other tenant stock and foreign routers denied');
  }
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
