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

const { NextRequest } = require('next/server');
const { administer } = require('../src/server/owners/directory.ts');
const root = 'lab-super';
const middleware = require.resolve('../src/server/middleware/api-auth.ts');
require.cache[middleware] = {
  loaded: true,
  filename: middleware,
  id: middleware,
  exports: {
    checkAuth: async () => ({
      authorized: true,
      userId: root,
      session: { user: { id: root, role: 'SUPER_ADMIN' } },
    }),
  },
};
require.cache[middleware].exports.requirePermission = require.cache[middleware].exports.checkAuth;
const active = require.resolve('../src/server/services/mikrotik/active-sessions.service.ts');
let polls = 0;
const poll = async (id) => { assert.equal(id,'r1'); polls++; return []; };
require.cache[active] = { filename:active, loaded:true, exports: {
  ...require(active), listHotspotActiveStrict:poll, listPppActiveStrict:poll,
} };
const stale = require('../src/app/api/freeradius/cleanup-stale/route.ts');
const owners = require('../src/app/api/admin/owners/route.ts');
const pre = require('../src/app/api/admin/auth/pre-login/route.ts');
const portal = require('../src/app/api/network-manager/route.ts');
async function main() {
  await db.adminUser.create({
    data: { id: root, username: root, name: 'مدير المختبر', password: randomUUID(), role: 'SUPER_ADMIN' },
  });
  const organizationId = (await administer(root, { action: 'createOrg', name: 'مجموعة حضرموت التجريبية' })).id;
  const ip = '192.0.2.21';
  for (let i = 1; i <= 3; i++)
    await db.router.create({
      data: {
        id: 'r' + i,
        shortname: 'r' + i,
        name: i === 1 ? 'نجم نت' : 'انتظار ' + i,
        nasname: '192.0.2.2' + i,
        ipAddress: '192.0.2.2' + i,
        authMode: i <= 2 ? 'radius' : 'local',
        secret: require('node:crypto').randomUUID(),
      },
    });
  await db.hotspotProfile.create({
    data: {
      id: 'v',
      name: 'V',
      sellingPrice: 10,
      costPrice: 5,
      speed: '2M/2M',
      validityValue: 1,
      validityUnit: 'DAYS',
      sharedUsers: 2,
      usageQuota: 1000n,
    },
  });
  const cards = Array.from({ length: 74 }, (_, i) => ({
    id: 'f' + i,
    code: 'f' + i,
    profileId: 'v',
    routerId: 'r1',
  }));
  await db.hotspotVoucher.createMany({ data: cards });
  const start = new Date();
  await db.radacct.createMany({
    data: Array.from({ length: 80 }, (_, i) => ({
      username: cards[i % cards.length].code,
      nasipaddress: ip,
      acctsessionid: 's' + i,
      acctuniqueid: 'u' + i,
      acctstarttime: start,
      acctsessiontime: 150,
      acctinputoctets: 150n,
      acctoutputoctets: 0n,
      calledstationid: '',
      callingstationid: '',
      acctterminatecause: '',
      framedipaddress: '',
    })),
  });
  for (const [id, name] of [
    ['r1', 'نجم نت'],
    ['r2', 'تريم'],
    ['r3', 'المكلا'],
  ]) {
    await administer(root, { action: 'network', organizationId, name, routerIds: [id], confirm: true });
  }
  await administer(root, { action: 'bind', organizationId, resourceId: 'v', kind: 'profile', confirm: true });
  const routes = { '/api/freeradius/cleanup-stale':stale, '/api/admin/owners': owners, '/api/admin/auth/pre-login': pre, '/api/network-manager': portal };
  const handler = async (request) => {
    const req = new NextRequest(request.url(), {
      method: request.method(),
      headers: await request.allHeaders(),
      body: request.postData() ?? undefined,
    });
    const res = await routes[new URL(request.url()).pathname][request.method()](req);
    if (!res.ok) console.log('UI HTTP', req.nextUrl.pathname, res.status);
    return {
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      body: Buffer.from(await res.arrayBuffer()),
    };
  };
  await require('../../frontend/scripts/owners-browser.cjs')({
    handler,
    organizationId,
    seedFinance: async () => {
      const password=randomUUID();
      await administer(root,{action:'save',organizationId,person:{username:'finance-lab',name:'مراجع',password},
        policy:{startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,active:true,app:false,web:true,
          grants:['finance.receipts','finance.history','reports.csv'].map(operation=>({operation,all:true,networks:[],routers:[]}))},
        futureConfirmed:true});
      const at=new Date('2026-01-01T10:00:00Z');
      await db.pppoeUser.create({data:{id:'lab-pay',name:'test',username:'lab-pay',phone:'hidden',password:randomUUID(),routerId:'r2'}});
      for(const [id,amount] of [['r2',1000],['r3',500]]) {
        await db.pppoeUser.update({where:{id:'lab-pay'},data:{routerId:id}});
        await db.invoice.create({data:{id,invoiceNumber:id,userId:'lab-pay',amount,dueDate:at}});
        await db.payment.create({data:{id,invoiceId:id,method:'cash',amount,status:'paid',paidAt:at}});
      }
      const other=(await administer(root,{action:'createOrg',name:'المستلم'})).id;
      const destination=randomUUID();
      await db.radiusNetwork.create({data:{id:destination,ownerId:other,organizationId:other,createdBy:root,name:'شبكة الجهة الجديدة'}});
      const source=(await db.radiusMember.findUniqueOrThrow({where:{routerId:'r2'}})).networkId;
      return {password,source,destination};
    },
    simulate: async event => {
      if(event==='auth'){
        await db.radiusAttempt.createMany({data:[1100,30].map(seconds=>({
          id:randomUUID().replaceAll('-',''),routerId:'r2',sourceIp:'192.0.2.22',outcome:'ACCEPT',
          createdAt:new Date(Date.now()-seconds*1000),voucherId:cards[0].id,
        }))});
      }else{
        const item={routerId:'r2',kind:event};
        await db.sessionObservation.upsert({where:{routerId_kind:item},create:{...item,readAt:new Date()},update:{readAt:new Date()}});
      }
    },
    prepareReview: async () => {
      const old = new Date(Date.now()-7200000);
      const secret = randomUUID().slice(0,16);
      await db.hotspotVoucher.create({data:{id:'review',code:secret,routerId:'r1',profileId:'v',createdAt:new Date(+old-9000)}});
      await db.$transaction(async tx=>{
        await tx.$executeRaw`SET timestamp=UNIX_TIMESTAMP()-7200`;
        try {
          await tx.radacct.create({data:{username:secret,nasipaddress:ip,acctsessionid:'q',acctuniqueid:'q',
            acctstarttime:old,acctupdatetime:old,acctsessiontime:150,acctinputoctets:150n,acctoutputoctets:0n,
            calledstationid:'',callingstationid:'',acctterminatecause:'',framedipaddress:''}});
        } finally {await tx.$executeRaw`SET timestamp=DEFAULT`;}
      });
      return secret;
    },
    verify: async () => {
      const admin = await db.adminUser.findUniqueOrThrow({
        where: { username: 'stats-lab' },
        include: { delegations: true },
      });
      assert.equal(admin.role, 'NETWORK_ADMIN');
      assert.equal(admin.delegations.length, 1);
      assert.deepEqual(admin.delegations[0].grants.map(g=>g.operation).sort(),
        ['notifications.receive','notifications.view','presence']);
      assert.equal(
        await db.managementSession.count({ where: { membershipId: admin.delegations[0].id, revokedAt: null } }),
        1,
      );
    },
  });
  assert.equal(await db.managementEvent.count({where:{action:'ROUTER_TRANSFER_IN'}}),1);
  const record=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'q'}});
  assert.ok(record.acctstoptime && record.acctterminatecause==='Stale-Session-Cleanup');
  assert.equal(record.acctsessiontime,150);
  assert.equal(record.acctinputoctets,150n);
  assert.equal(polls,4);
  assert.equal(await db.activityLog.count({where:{action:'SESSION_RECONCILED',userId:root}}),1);
  assert.equal(await db.radacct.count({where:{acctstoptime:null}}),80);
  console.log('PASS R11 Chromium stale queue masked card, four service reads in two rounds, 1 audited close, 80 fresh kept');
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
    await require('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore();
  });
