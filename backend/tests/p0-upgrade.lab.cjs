// Use only through LAB_SCENARIO=upgrade on the ephemeral local MariaDB instance.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const url=new URL(process.env.DATABASE_URL)
assert.equal(url.host,'127.0.0.1:33953')
assert.equal(url.pathname,'/phase_radsql')
assert.equal(process.env.V24_DISPOSABLE_DB,'yes')
assert.equal(process.env.LAB_SCENARIO,'upgrade')
const {prisma:db}=require('../src/server/db/client.ts')
const ip=n=>'192.0.2.'+n
const sizes=[3000000000n,3145728000n,5368709120n]
const at=new Date('2026-12-10T09:00:00.000Z')
const historical=[
  {snapshotSellingPrice:500,snapshotCostPrice:465,snapshotResellerFee:35},
  {snapshotSellingPrice:650,snapshotCostPrice:610,snapshotResellerFee:40},
  {snapshotSellingPrice:null,snapshotCostPrice:null,snapshotResellerFee:null},
]
async function main(){
 if(process.argv[2]==='seed'){
  for(let n=1;n<=3;n++){
   await db.router.create({data:{id:'old'+n,name:'old'+n,shortname:'old'+n,nasname:ip(n),ipAddress:ip(n),authMode:'radius',secret:randomUUID()}})
  }
  await db.hotspotProfile.create({data:{id:'classic',name:'P',sellingPrice:10,costPrice:5,speed:'2M/2M',validityValue:1,validityUnit:'DAYS',sharedUsers:1,usageQuota:1000n}})
  for(const id of ['legacy1','legacy2']){
    await db.hotspotVoucher.create({select:{id:true},data:{id,code:id,profileId:'classic',routerId:id==='legacy1'?'old1':null}})
  }
  await db.voucherRadiusGrant.create({data:{voucherId:'legacy1',ownerId:'old1',routerId:'old2'}})
  await db.radacct.create({data:{username:'legacy1',nasipaddress:ip(2),acctsessionid:'old',acctuniqueid:'old',
    acctstarttime:new Date(),acctsessiontime:90,acctinputoctets:140n,acctoutputoctets:10n,
    calledstationid:'',callingstationid:'',acctterminatecause:'',framedipaddress:''}})
  // No commercial owner or unit can be inferred from these NAS associations.
  // The current list price is deliberately different from both genuine snapshots.
  for(const [i,usageQuota] of sizes.entries()){
    const profileId='pre-upgrade-'+i
    await db.hotspotProfile.create({data:{id:profileId,name:profileId,sellingPrice:900,costPrice:825,resellerFee:75,
      speed:'1M/4M',validityValue:7,validityUnit:'DAYS',sharedUsers:1,usageQuota}})
    for(const [j,values] of historical.entries()){
      const id=profileId+'-'+j
      await db.hotspotVoucher.create({select:{id:true},data:{id,code:id,profileId,routerId:j===2?null:'old'+(j+1),
        ...(j===0?{firstLoginAt:at,expiresAt:new Date(+at+7*86400000),status:'ACTIVE'}:{}),...values}})
      if(j===0)await db.radacct.create({data:{username:id,nasipaddress:ip(1),acctsessionid:id,acctuniqueid:id,
        acctstarttime:at,acctstoptime:new Date(+at+66000),acctsessiontime:66,acctinputoctets:1048576n,acctoutputoctets:555n,
        calledstationid:'',callingstationid:'',acctterminatecause:'',framedipaddress:''}})
    }
  }
  console.log('PASS populated pre-migration schema')
  return
 }
 assert.equal(process.argv[2],'verify')
 const {loginPolicy}=require('../src/server/services/radius/login-policy.ts')
 const {readVoucherBalance}=require('../src/server/services/radius/voucher-balance.ts')
 for(const n of [1,2,3]){
   assert.equal((await loginPolicy(db,'legacy1',ip(n))).kind,n<3?'voucher':'deny')
   assert.equal((await loginPolicy(db,'legacy2',ip(n))).kind,'deny')
 }
 const scope={isGlobal:true,isDenied:false,allowedAreaId:null,allowedRouterIds:null}
 for(const [i,usageQuota] of sizes.entries()){
   const profileId='pre-upgrade-'+i
   assert.equal(await db.managementResource.count({where:{kind:'profile',resourceId:profileId}}),0)
   assert.equal(await db.planEdition.count({where:{profileId}}),0)
   const rows=await db.hotspotVoucher.findMany({where:{profileId},orderBy:{id:'asc'},include:{profile:true}})
   assert.equal(rows.length,3)
   for(const [j,row] of rows.entries()){
     assert.equal(row.profile.usageQuota,usageQuota)
     for(const [key,value] of Object.entries(historical[j]))assert.equal(row[key],value)
     assert.equal(row.routerId,j===2?null:'old'+(j+1))
   }
   assert.equal(+rows[0].firstLoginAt,+at)
   assert.equal(+rows[0].expiresAt,+at+7*86400000)
   const measured=await readVoucherBalance(db,scope,rows[0].code)
   assert.equal(measured.usedBytes,'1049131')
   assert.equal(measured.usedSeconds,66)
   assert.equal(measured.remainingBytes,String(usageQuota-1049131n))
   assert.equal((await loginPolicy(db,rows[2].code,ip(1))).kind,'deny')
 }
 console.log('PASS E01 M26 43 to 50: 9 legacy rows, 3 unclassified, no adopted owner, prices 500/650/null, 3000000000/3145728000/5368709120 B minus 1049131 each, dates preserved')
 const balance=()=>readVoucherBalance(db,scope,'legacy1')
 const before=await balance()
 assert.equal(before.usedBytes,'150')
 assert.equal(before.remainingBytes,'850')
 assert.equal(before.usedSeconds,90)
 await assert.rejects(db.router.delete({where:{id:'old1'}}),{code:'P2003'})
 await db.radacct.update({where:{acctuniqueid:'old'},data:{acctinputoctets:170n,acctsessiontime:100,acctstoptime:new Date()}})
 const after=await balance()
 assert.equal(after.remainingBytes,'820')
 assert.equal(after.usedSeconds,100)
 assert.equal(await db.voucherUsageBinding.count(),0)
 console.log('PASS preserved grants, unproven NULL denied, delete blocked, 850 -> 820 B, 90 -> 100 s')
 await db.radacctUsageArchive.create({data:{username:'legacy1',archivedInputBytes:24n,archivedOutputBytes:16n,
    archivedTotalBytes:40n,archivedSessionTime:20,archivedSessionsCount:1}})
 for(let n=0;n<2;n++){
   const combined=await balance()
   assert.equal(combined.remainingBytes,'780')
   assert.equal(combined.usedSeconds,120)
 }
 console.log('PASS independent archive and current session counted once')
 const {changeVoucherAccess}=require('../src/server/services/voucher-access.ts')
 const operator={...scope,userId:'operator',username:'lab',role:'SUPER_ADMIN'}
 const id='legacy1'
 const minute=60000,now=Date.now()
 const firstLoginAt=new Date(now-180*minute)
 await db.hotspotVoucher.update({where:{id},data:{firstLoginAt,status:'ACTIVE',voucherType:'same',expiresAt:new Date(now+90*minute)}})
 await db.radcheck.create({data:{username:id,attribute:'Cleartext-Password',value:id}})
 const act=(action,revision)=>changeVoucherAccess(operator,{id,action,revision,reason:'lab'},async()=>{throw Error('No open sessions')})
 await act('pause',0)
 const paused=await db.hotspotVoucher.findUniqueOrThrow({where:{id}})
 assert.ok(paused.pauseFreeze&&paused.pauseDeadline)
 const remaining=+paused.pauseDeadline - +paused.pausedAt
 assert.ok(Math.abs(remaining-90*minute)<5000)
 await db.hotspotVoucher.update({where:{id},data:{pausedAt:new Date(+paused.pausedAt-120*minute),pauseDeadline:new Date(+paused.pauseDeadline-120*minute)}})
 const resuming=Date.now()
 await act('resume',1)
 await assert.rejects(act('resume',1))
 const resumed=await db.hotspotVoucher.findUniqueOrThrow({where:{id}})
 assert.ok(+resumed.expiresAt>=resuming+remaining&&+resumed.expiresAt<=Date.now()+remaining)
 assert.equal(+resumed.firstLoginAt,+firstLoginAt)
 assert.equal((await balance()).remainingBytes,'780')
 console.log('PASS freeze and resume 90 minutes after simulated two hours, no duplicate renewal')
}
main().catch(e=>{console.error(e.name,e.code,e.stack.split('\n').filter(x=>x.includes('p0-upgrade')).join(' '));process.exitCode=1}).finally(()=>db.$disconnect())
