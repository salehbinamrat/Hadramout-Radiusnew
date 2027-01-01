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
        authMode: i === 1 ? 'radius' : 'local',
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
  const routes = { '/api/admin/owners': owners, '/api/admin/auth/pre-login': pre, '/api/network-manager': portal };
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
    verify: async () => {
      const admin = await db.adminUser.findUniqueOrThrow({
        where: { username: 'stats-lab' },
        include: { delegations: true },
      });
      assert.equal(admin.role, 'NETWORK_ADMIN');
      assert.equal(admin.delegations.length, 1);
      assert.equal(admin.delegations[0].grants.length, 1);
      assert.equal(
        await db.managementSession.count({ where: { membershipId: admin.delegations[0].id, revokedAt: null } }),
        1,
      );
    },
  });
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
