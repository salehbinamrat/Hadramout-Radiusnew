
const root=process.cwd(),req=p=>require(root+'/src/'+p+'.ts')
const {prisma:db}=req('server/db/client')
const {readLiveSessionCounts}=req('server/services/live-sessions')
const {presencePlan,activeAddresses,samplePlan,summarizeCoverage}=req('server/services/presence')
const {evaluateVoucherAuthorization}=req('lib/radius-quota')
const assert=require('node:assert/strict')
async function main(){
 assert.equal(new URL(process.env.DATABASE_URL).hostname,'127.0.0.1')
 assert.equal(process.env.V24_DISPOSABLE_DB,'yes')
 assert.equal(new URL(process.env.DATABASE_URL).pathname,'/phase_radsql')
 const scope={isGlobal:true,role:'SUPER_ADMIN',isDenied:false,allowedAreaId:null,allowedRouterIds:null}
 const ip='192.0.2.21'
 for (let i=1;i<=3;i++) await db.router.create({data:{id:'r'+i,shortname:'r'+i,name:i===1?'نجم نت':'انتظار '+i,nasname:'192.0.2.2'+i,ipAddress:'192.0.2.2'+i,authMode:i===1?'radius':'local',secret:require('node:crypto').randomUUID()}})
 await db.hotspotProfile.create({data:{id:'v',name:'V',sellingPrice:10,costPrice:5,speed:'2M/2M',validityValue:1,validityUnit:'DAYS',sharedUsers:2,usageQuota:1000n}})
 const cards=Array.from({length:74},(_,i)=>({id:'f'+i,code:'f'+i,profileId:'v',routerId:'r1'}))
 await db.hotspotVoucher.createMany({data:cards})
 const start=new Date()
 await db.radacct.createMany({data:Array.from({length:80},(_,i)=>({username:cards[i%cards.length].code,nasipaddress:ip,acctsessionid:'s'+i,acctuniqueid:'u'+i,acctstarttime:start,acctsessiontime:150,acctinputoctets:150n,acctoutputoctets:0n,calledstationid:'',callingstationid:'',acctterminatecause:'',framedipaddress:''}))})
 async function measure(id=null,now=new Date()){
  const plan=await presencePlan(db,await db.router.findMany({where:id?{id}:{}}),now)
  const sample=await samplePlan(plan)
  const coverage=summarizeCoverage(plan,sample.freshness,now)
  const counts=await readLiveSessionCounts(db,scope,id,activeAddresses(plan),now)
  const result={selected:id||'all',accounts:counts.hotspotUsers,sessions:counts.hotspot,reads:sample.freshness.expected,failed:sample.freshness.failed,linked:coverage.linked,ready:coverage.ready,waiting:coverage.waiting,state:coverage.state}
  console.log(JSON.stringify(result))
  return {coverage,result}
 }
 for(const id of ['r1',null,'r2','r3']){
  const {coverage,result}=await measure(id)
  const linked=Number(!id||id==='r1')
  assert.deepEqual(result,{selected:id||'all',accounts:74*linked,sessions:80*linked,reads:0,failed:0,linked,ready:linked,waiting:id?1-linked:2,state:linked?'complete':'waiting'})
  if(!id&&process.env.P0_COVERAGE)require('fs').writeFileSync(process.env.P0_COVERAGE,JSON.stringify(coverage))
 }
 const measureAll=async(accounts,sessions,linked,ready,state)=>{
   const {result}=await measure()
   assert.deepEqual([result.accounts,result.sessions,result.linked,result.ready,result.state],[accounts,sessions,linked,ready,state])
 }
 const sleep=()=>new Promise(resolve=>setTimeout(resolve,12))
 await db.router.update({where:{id:'r2'},data:{authMode:'radius'}})
 await sleep()
 const row=await db.radacct.findFirstOrThrow({where:{acctuniqueid:'u0'}})
 const sample=(username,key,closed=false)=>db.radacct.create({data:{...row,radacctid:undefined,username,
   acctuniqueid:key,acctsessionid:key,nasipaddress:'192.0.2.22',acctstoptime:closed?new Date():null}})
 await sample('f0','stop',true)
 await measureAll(74,80,2,2,'complete')
 await db.voucherRadiusGrant.create({data:{voucherId:'f0',ownerId:'r1',routerId:'r2'}})
 await sample('f0','roam')
 await measureAll(74,81,2,2,'complete')
 assert.equal((await measure('r2')).result.accounts,1)
 await db.hotspotVoucher.create({data:{id:'other',code:'other',profileId:'v',routerId:'r2'}})
 await sample('other','new')
 await measureAll(75,82,2,2,'complete')
 await db.router.update({where:{id:'r2'},data:{isActive:false}})
 await measureAll(74,80,1,1,'complete')
 await db.router.update({where:{id:'r2'},data:{isActive:true}})
 await measureAll(74,80,2,1,'partial')
 const {coverage}=await measure('r2')
 assert.equal(coverage.canCount,false)
 assert.equal(coverage.issues.length,1)
 for(let n=1;n<=10;n++){
  await sleep()
  await db.radacct.update({where:{acctuniqueid:'roam'},data:{acctsessiontime:150+n}})
  await measureAll(74,81,2,2,'complete')
  await sleep()
  const readAt=new Date()
  await db.sessionObservation.upsert({where:{routerId_kind:{routerId:'r2',kind:'link-down'}},create:{routerId:'r2',kind:'link-down',readAt},update:{readAt}})
  assert.equal((await measure('r2')).coverage.state,'disconnected')
  await measureAll(74,80,2,1,'partial')
 }
 const ledger=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'roam'}})
 assert.equal(ledger.acctinputoctets,150n)
 assert.equal(ledger.acctsessiontime,160)
 assert.equal(ledger.acctstoptime,null)
 assert.equal(await db.radacct.count(),83)
 const a=await db.radacct.findFirst({where:{acctuniqueid:'u0'}})
 await new Promise(r=>setTimeout(r,35))
 await db.radacct.update({where:{acctuniqueid:'u0'},data:{acctinputoctets:100n}})
 const b=await db.radacct.findFirst({where:{acctuniqueid:'u0'}})
 console.log('OLD_PACKET_RENEWED',+b.receivedAt>+a.receivedAt,'bytes',Number(b.acctinputoctets))
 assert.equal(+b.receivedAt,+a.receivedAt)
 assert.equal(b.acctinputoctets,150n)
 const last=await db.radacct.aggregate({where:{nasipaddress:ip},_max:{receivedAt:true}})
 for(const delta of [899999,900000,86400000]){
   const at=new Date(+last._max.receivedAt+delta)
   const {result}=await measure('r1',at)
   assert.equal(result.sessions,delta<900000?80:0)
 }
 await db.radacct.update({where:{acctuniqueid:'u0'},data:{acctinputoctets:180n,acctstoptime:new Date()}})
 for(const bytes of [180n,120n])await db.radacct.update({where:{acctuniqueid:'u0'},data:{acctinputoctets:bytes,acctstoptime:null}})
 const closed=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'u0'}})
 assert.ok(closed.acctstoptime)
 assert.equal(closed.acctinputoctets,180n)
 console.log('late stop and replay',String(closed.acctinputoctets))

 const large=2n**53n+7n
 await db.radacct.update({where:{acctuniqueid:'u1'},data:{acctinputoctets:large,acctoutputoctets:large+1n}})
 const bytes=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'u1'}})
 assert.equal(bytes.acctinputoctets,large)
 assert.equal(bytes.acctoutputoctets,large+1n)
 console.log('PASS 64-bit directions > 4 GiB',String(large))
 const test={code:'f',password:'f',voucherType:'same',status:'ACTIVE',now:new Date(),usageQuotaBytes:100n,archivedBytes:150n,sharedUsers:1,activeSessionCount:0,sessions:[]}
 for(const status of ['ACTIVE','EXPIRED'])assert.equal(evaluateVoucherAuthorization({...test,status}).reason,'DATA_QUOTA_EXCEEDED')
 console.log('quota',evaluateVoucherAuthorization(test).reason,evaluateVoucherAuthorization({...test,status:'EXPIRED'}).reason)
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.$disconnect())
