const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('only active super admins restore the reviewed missing categories once and atomically', async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/phase_radsql');
  const { prisma:db } = require('@/server/db/client');
  const { repairCategories, localUpdateChecks, voucherCategoryHealth } = require('@/server/update-tools');
  const actor = randomUUID();
  const ids = ['cat-income-hotspot','cat-expense-komisi'];
  try {
    const { categories } = await localUpdateChecks();
    assert.deepEqual(categories.filter(c=>c.state==='missing').map(c=>c.id), ids);
    await db.adminUser.create({data:{id:actor,username:actor,name:actor,role:'SUPER_ADMIN',password:'lab-invalid',isActive:false}});
    assert.equal(await repairCategories(actor,ids),false);
    await db.adminUser.update({where:{id:actor},data:{isActive:true}});
    assert.equal(await repairCategories(actor,ids.slice(0,1)),false);
    await db.transactionCategory.create({data:{id:actor,name:categories[0].name,type:'EXPENSE'}});
    assert.equal(await repairCategories(actor,ids),false);
    assert.equal((await voucherCategoryHealth())[0].state,'conflict');
    await db.transactionCategory.delete({where:{id:actor}});
    assert.equal(await repairCategories(actor,ids),true);
    assert.equal(await repairCategories(actor,ids),false);
    assert.deepEqual((await voucherCategoryHealth()).map(c=>c.state),['ready','ready']);
    assert.equal(await db.activityLog.count({where:{userId:actor,action:'REPAIR_VOUCHER_CATEGORIES'}}),1);
  } finally { await db.$disconnect(); }
});

test('isolation policy and replies stay consistent on retries, concurrent edits and a failed insert', async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
  assert.equal(url.host, '127.0.0.1:3306');
  assert.equal(url.pathname, '/phase_radsql');
  assert.equal(url.search, '');
  const { prisma: db } = require('@/server/db/client');
  const { saveIsolationSettings } = require('@/server/services/isolation.service');
  const where = {groupname: 'isolir'};
  const readPolicy = () => db.company.findUniqueOrThrow({where:{id:'lab'}});
  const readReplies = () => db.radgroupreply.findMany({where,orderBy:{attribute:'asc'}});
  try {
    assert.equal(await db.company.count(), 0);
    await db.company.create({data:{id:'lab',name:'lab',bankAccounts:{name:'private'}}});
    await db.radgroupreply.createMany({data:['Other','Framed-Pool','Framed-Pool'].map(attribute =>
      ({...where, attribute, value:'legacy'}))});
    const change = {isolationIpPool:'10.40.0.128/28',isolationServerIp:'10.1.0.9',isolationRateLimit:'1M/1M'};
    await saveIsolationSettings(change);
    const {updated} = await saveIsolationSettings(change);
    assert.equal(updated.bankAccounts, undefined);
    await Promise.all([
      saveIsolationSettings({isolationRateLimit:'3M/3M'}),
      saveIsolationSettings({isolationMessage:'preserve'}),
      saveIsolationSettings({isolationAllowDns:false}),
    ]);
    const policy = await readPolicy();
    const replies = await readReplies();
    assert.equal(policy.isolationRateLimit, '3M/3M');
    assert.equal(policy.isolationMessage, 'preserve');
    assert.equal(policy.isolationAllowDns, false);
    assert.equal(replies.length, 5);
    assert.equal(new Set(replies.map(x=>x.attribute)).size, 5);
    assert.equal(replies.find(x=>x.attribute==='Mikrotik-Rate-Limit').value, policy.isolationRateLimit);
    assert.equal(replies.find(x=>x.attribute==='Other').value, 'legacy');

    await db.$executeRaw`CREATE TRIGGER lab_stop BEFORE INSERT ON radgroupreply FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='lab stop'`;
    try {
      await assert.rejects(saveIsolationSettings({isolationRateLimit:'2M/2M'}), /lab stop/);
      assert.deepEqual(await readReplies(), replies);
      assert.deepEqual(await readPolicy(), policy);
    } finally {
      await db.$executeRaw`DROP TRIGGER lab_stop`;
    }
  } finally { await db.$disconnect(); }
});
