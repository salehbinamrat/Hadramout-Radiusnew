const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {test} = require('node:test');
test('one recovery credential is committed once, expired and revoked states are denied',async()=>{
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.pathname,'/phase_2fa_lab');
  assert.equal(url.search + url.hash,'');
  const {prisma: db} = require('@/server/db/client');
  const {consumeTwoFactor} = require('@/server/auth/consume-two-factor');
  const id = randomUUID();
  const user = await db.adminUser.create({data:{id,username:id,password:'unused',name:'fixture',
    twoFactorEnabled:true,twoFactorSecret:'fixture',twoFactorBackupCodes:'["fixture"]',twoFactorLastCounter:12n}});
  const tickets = Array.from({length:4},()=>randomUUID());
  try {
    await db.adminTwoFactorPending.createMany({data:tickets.map((token,i)=>({token,userId:id,expiresAt:new Date(Date.now()+(i===3?-1000:60000))}))});
    const accept = (snapshot, token, result={updatedBackupCodesJson:'[]'}) =>
      consumeTwoFactor(db,snapshot,token,{valid:true,...result},new Date());
    const pair = await Promise.all(tickets.slice(0,2).map(token=>accept(user,token)));
    assert.deepEqual(pair.sort(),[false,true]);
    assert.equal(await db.adminTwoFactorPending.count({where:{userId:id}}),3);
    const current = await db.adminUser.findUniqueOrThrow({where:{id}});
    assert.equal(current.twoFactorBackupCodes,'[]');
    assert.equal(await accept(current,tickets[3],{newLastCounter:13n}),false);
    assert.equal(await accept(current,tickets[2],{newLastCounter:12n}),false);
    await db.adminUser.update({where:{id},data:{isActive:false}});
    assert.equal(await accept(current,tickets[2],{newLastCounter:13n}),false);
  } finally {
    await db.adminTwoFactorPending.deleteMany({where:{userId:id}});
    await db.adminUser.delete({where:{id}});
    await db.$disconnect();
  }
});
