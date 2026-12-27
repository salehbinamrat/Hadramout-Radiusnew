// Disposable local FreeRADIUS fixture only. The SQL module and REST service must
// share this empty lab instance. Never send the test code to a remote client.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
async function run() {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'mysql:');
  assert.equal(url.pathname, '/phase_radsql');
  assert.equal(url.search + url.hash, '');
  const { prisma } = require('@/server/db/client');
  const { importStock } = require('@/server/services/radius/import-stock');
  const { readVoucherFile } = require('@/server/services/radius/voucher-file');
  const routerId = 'loopback-lab';
  const scope = {userId:'fixture',username:'fixture',role:'SUPER_ADMIN',isGlobal:true,isDenied:false};
  const id = 'wire' + randomBytes(5).toString('hex');
  // A hex suffix may be all digits except one 'e', indistinguishable
  // from a spreadsheet exponent. Keep leading zeroes and the original length.
  const code = '000a' + randomBytes(6).toString('hex').slice(1);
  const router = await prisma.router.findUniqueOrThrow({where:{id:routerId}});
  assert.equal(router.ipAddress,'127.0.0.1');
  await prisma.hotspotProfile.create({data:{id,name:id,sellingPrice:100,costPrice:50,speed:'',validityValue:1,validityUnit:'DAYS'}});
  const source = await readVoucherFile('lab.csv',Buffer.from('code,voucherType\n'+code+',same\n'),'same');
  assert.equal(source.cards[0].code, code);
  const options = { routerId, profileId:id, batchCode:id, action:'preview', snapshot:'' };
  const income = 'cat-income-hotspot';
  if (!await prisma.transactionCategory.findUnique({ where: {id:income} })) {
    await assert.rejects(importStock(scope,options,source), /فئة إيراد/);
    await prisma.transactionCategory.create({data:{id:income,name:'مدفوعات الهوتسبوت',type:'INCOME'}});
  }
  const review = await importStock(scope,options,source);
  assert.equal(review.count,1);
  assert.equal(await prisma.hotspotVoucher.count({where:{code}}),0);
  const commit = {...options,action:'commit',snapshot:review.snapshot};
  await assert.rejects(importStock({...scope,userId:'other'},commit,source));
  assert.equal((await importStock(scope,commit,source)).saved,true);
  assert.equal((await importStock(scope,commit,source)).replayed,true);
  assert.equal(await prisma.hotspotVoucher.count({where:{code}}),1);
  const packet = 'User-Name = "'+code+'"\nUser-Password = "'+code+'"\nNAS-IP-Address = 127.0.0.1\nNAS-Port = 3\nMessage-Authenticator = 0x00\n';
  const result = spawnSync('radclient',['-d',process.env.FR,'-D',process.env.LAB_DICTIONARY,'-r','1','-t','7','-s','-S',process.env.LAB_SECRET_FILE,'127.0.0.1:38152','auth'],{input:packet,encoding:'utf8',timeout:10000});
  assert.equal(result.status,0);
  assert.ok(result.stdout.includes('Received Access-Accept'));
  const card = await prisma.hotspotVoucher.findUniqueOrThrow({where:{code}});
  assert.ok(card.firstLoginAt);
  assert.equal(await prisma.transaction.count({where:{reference:'VOUCHER-'+code,amount:100}}),1);
  console.log('PASS scoped preview, wrong operator denied, commit, replay, PAP and first login');

}
const done = run().catch(error=>{console.error('Import fixture failed',error.name,error.stack?.split('\n').filter(l=>l.includes('import-wire.lab')).join('\n'));process.exitCode=1});
done.finally(() => require('@/server/db/client').prisma.$disconnect());
