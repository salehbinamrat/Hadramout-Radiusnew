
// Deliberately unavailable Redis. Never inherit an external cache in the DB lab.
process.env.REDIS_URL='redis://127.0.0.1:1'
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

 }
 const {checkAccountingHealthByNasIps,accountingRecovered}=req('server/services/network/vpn-watchdog.service')
 const peers=[ip,'192.0.2.22','192.0.2.23']
 const live=await checkAccountingHealthByNasIps(peers,Date.now())
 assert.equal(live.size,1)
 assert.equal(live.get(ip).activeSessions,80)
 assert.equal(live.get(ip).lagDetected,false)
 const silent=await checkAccountingHealthByNasIps(peers,live.get(ip).lastReceipt+900000)
 assert.equal(silent.size,1)
 assert.equal(silent.get(ip).activeSessions,0)
 assert.equal(silent.get(ip).unconfirmed,80)
 assert.equal(silent.get(ip).lagDetected,true)
 assert.equal(accountingRecovered(silent.get(ip),silent.get(ip).lastReceipt-1),false)
 assert.equal(accountingRecovered(live.get(ip),live.get(ip).lastReceipt),false)
 assert.equal(accountingRecovered(live.get(ip),live.get(ip).lastReceipt-1),true)
 console.log('PASS accounting alert evidence excludes pending networks and separates stale records')
 // Simulate only the already-authenticated NextAuth boundary. Directory,
 // operator rights, queries, response serialization and pagination are real.
 const {NextRequest}=require('next/server')
 const actor=await db.adminUser.create({data:{id:'observer',username:'observer',role:'CUSTOMER_SERVICE',name:'Lab',
   password:require('node:crypto').randomUUID(),collectorRouterIds:['r1','r2','r3']}})
 const authFile=require.resolve('../src/server/middleware/api-auth.ts')
 const apiAuth={requirePermission:async k=>['sessions.view','dashboard.view','vouchers.view'].includes(k)?
   {authorized:true,session:{user:{id:actor.id}},userId:actor.id}:{authorized:false,response:new Response(null,{status:403})}}
 require.cache[authFile]={exports:apiAuth,loaded:true,id:authFile,filename:authFile}
 for(const [route,verb] of [['export','GET'],['print-html','POST'],['issue/pdf','POST'],['print-jobs','POST']]){
   const url='/api/hotspot/voucher/'+route
   const res=await req('app'+url+'/route')[verb](new NextRequest('http://127.0.0.1'+url,{method:verb}))
   assert.equal(res.status,403)
 }
 console.log('PASS view permission alone cannot export or print')
 const get=async(route,id)=>{
   const begin=performance.now()
   const reply=await req('app/api/'+route+'/route').GET(new NextRequest('http://127.0.0.1/api/'+route+'?routerId='+id))
   console.log('API',route,id,reply.status,Math.round(performance.now()-begin),'ms')
   return reply
 }
 for(const id of ['r1','all']){
   const dash=await (await get('dashboard/stats',id)).json()
   assert.deepEqual([dash.coverage?.confirmedAccounts,dash.coverage?.confirmedSessions,dash.coverage?.ready],[74,80,1])
   assert.equal(dash.coverage.waiting,id==='all'?2:0)
   if(id==='all'&&process.env.P0_COVERAGE)require('fs').writeFileSync(process.env.P0_COVERAGE,JSON.stringify({
      coverage:dash.coverage,sessionFreshness:dash.sessionFreshness,stats:{activeSessionsHotspot:dash.stats.activeSessionsHotspot,
      activeSessionsPPPoE:dash.stats.activeSessionsPPPoE,onlineHotspotUsers:dash.stats.onlineHotspotUsers}}))
   const analytics=await (await get('dashboard/analytics',id+'&type=sessions')).json()
   const series=analytics.data.sessions.hourly
   assert.equal(series.length,24)
   assert.equal((series.at(-1).pppoe??0)+(series.at(-1).hotspot??0),80)
   assert.ok(series.slice(0,23).every(bin=>bin.hotspot===null&&bin.pppoe===null))
   const list=await (await get('sessions',id)).json()
   assert.equal(list.stats?.total,80)
   assert.equal(list.stats.uniqueAccounts,74)
   assert.equal(list.sessions.length,80)
 }
 await db.adminUser.update({where:{id:actor.id},data:{collectorRouterIds:['r1']}})
 for(const path of ['sessions','dashboard/stats']){
   assert.equal((await get(path,'r2')).status,403)
   const all=await (await get(path,'all')).json()
   assert.equal(all.coverage.registered,1)
   assert.equal(all.coverage.waiting,0)
   if(path==='dashboard/stats'){
     for(const key of ['finance','financials','agentSales','agentSalesTotal'])assert.ok(!(key in all))
     assert.deepEqual(Object.keys(all.stats).filter(k=>/revenue|invoice|pricing|dueSummary/i.test(k)),[])
   }
 }
 for (const service of ['payment-activity','revenue-trend'])assert.equal((await get('dashboard/'+service,'r1')).status,403)
 const metrics=await (await get('dashboard/analytics','r1&type=financial')).json()
 assert.ok(!metrics.data?.financial && !metrics.data?.revenue)
 console.log('PASS no financial fields or finance endpoints with dashboard.view alone')
 console.log('PASS API scope, restricted dashboard and sessions')
 const measureAll=async(accounts,sessions,linked,ready,state)=>{
   const {result}=await measure()
   assert.deepEqual([result.accounts,result.sessions,result.linked,result.ready,result.state],[accounts,sessions,linked,ready,state])
 }
 const sleep=()=>new Promise(resolve=>setTimeout(resolve,12))
 const now=new Date()
 const {localSessionCounts}=req('server/services/mikrotik/display-sampler')
 const alias=(routerId,type='hotspot')=>({routerId,type,username:'same-name'})
 assert.deepEqual(localSessionCounts([alias('a'),alias('a'),alias('b'),alias('a','pppoe')]),
   {hotspot:3,pppoe:1,hotspotUsers:2,pppoeUsers:1})
 console.log('PASS A08 same local name separated across routers and services, two devices on one account')
 const local=id=>({id,network:'lab',name:'مختبر',state:'ready',local:true,epoch:0,
    services:['hotspot','pppoe'],lastRead:{hotspot:+now,pppoe:+now}})
 for(const type of ['hotspot','pppoe']){
   const other=type==='hotspot'?'pppoe':'hotspot'
   const input={observations:[{routerId:'a',status:'ready',sampledAt:now.toISOString(),type}]}
   const one=summarizeCoverage([local('a')],input,now)
   assert.equal(one.state,'partial')
   assert.equal(one[type].state,'complete')
   assert.equal(one[other].canCount,false)
   assert.equal(summarizeCoverage([local('a')],input,now,type).state,'complete')
   assert.equal(summarizeCoverage([{...local('a'),epoch:+now+1}],input,now,type).state,'unavailable')
   const group=summarizeCoverage([local('a'),local('b')],input,now,type)
   assert.deepEqual([group.state,group.linked,group.canCount],['partial',1,true])
 }
 console.log('PASS local service coverage, failed sibling, multi-router partial, late reply')
 await db.router.update({where:{id:'r2'},data:{authMode:'radius'}})
 await sleep()
 const row=await db.radacct.findFirstOrThrow({where:{acctuniqueid:'u0'}})
 const sample=(username,key,closed=false)=>db.radacct.create({data:{...row,radacctid:undefined,username,
   acctuniqueid:key,acctsessionid:key,nasipaddress:'192.0.2.22',acctstoptime:closed?new Date():null}})
 await sample('f0','stop',true)
 await measureAll(74,80,2,2,'complete')
 const empty=await measure('r2')
 assert.deepEqual([empty.result.accounts,empty.result.sessions,empty.result.state],[0,0,'complete'])
 await db.voucherRadiusGrant.create({data:{voucherId:'f0',ownerId:'r1',routerId:'r2'}})
 await sample('f0','roam')
 await measureAll(74,81,2,2,'complete')
 assert.equal((await measure('r2')).result.accounts,1)
 await db.adminUser.update({where:{id:actor.id},data:{collectorRouterIds:['r2']}})
 const roaming=await (await get('sessions','r2')).json()
 assert.equal(roaming.sessions.length,1)
 assert.equal(roaming.sessions[0].voucher,null)
 assert.equal(roaming.sessions[0].username,'كرت مشترك')
 const filtered=await (await get('sessions','r2&search=f0')).json()
 assert.equal(filtered.sessions.length,0)
 console.log('PASS roaming visible, inventory and code masked, search denied')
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
 await db.adminUser.update({where:{id:actor.id},data:{collectorRouterIds:['r1','r2','r3']}})
 for(const [id,state] of [['r2','unavailable'],['all','partial'],['r3','waiting']]){
   const dash=await (await get('dashboard/stats',id)).json()
   assert.equal(dash.coverage.state,state)
   assert.equal(dash.coverage.confirmedAccounts,id==='all'?74:null)
   if(process.env.P0_COVERAGE)require('fs').writeFileSync(process.env.P0_COVERAGE+'.'+state,JSON.stringify({
      coverage:dash.coverage,sessionFreshness:dash.sessionFreshness,stats:{activeSessionsHotspot:dash.stats.activeSessionsHotspot,
      activeSessionsPPPoE:dash.stats.activeSessionsPPPoE,onlineHotspotUsers:dash.stats.onlineHotspotUsers}}))
 }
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
 console.log('PASS A07 T49 ten isolated recoveries 74/81, ten link-down transitions 74/80 partial')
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

 // Only change the transaction connection's clock in the disposable database.
 const stale=new Date(Date.now()-3600000)
 await db.$transaction(async tx=>{
   await tx.$executeRaw`SET timestamp=UNIX_TIMESTAMP()-3600`
   try{
     for(const username of ['stale','arriving']){
       await tx.hotspotVoucher.create({data:{id:username,code:username,createdAt:new Date(+stale-10000),profileId:'v',routerId:'r1'}})
       await tx.radacct.create({data:{...row,radacctid:undefined,acctstarttime:stale,acctupdatetime:stale,
          username,acctuniqueid:username,acctsessionid:username}})
     }
   }finally{await tx.$executeRaw`SET timestamp=DEFAULT`}
 })
 const reconcile=req('server/services/radius/pppoe-session-sync').reconcileStaleSessions
 const readCard=acctuniqueid=>db.radacct.findUniqueOrThrow({where:{acctuniqueid}})
 assert.ok(+((await readCard('stale')).receivedAt)<Date.now()-900000)
 let reads=0
 const outcome=await reconcile(db,async()=>[],async()=>{
   if(++reads===2)await db.radacct.update({where:{acctuniqueid:'arriving'},data:{acctsessiontime:151}})
   return []
 },15,{routerIds:['r1']})
 assert.equal(reads,2)
 assert.equal(outcome.closed,1)
 assert.equal((await readCard('arriving')).acctstoptime,null)
 const prior=await readCard('stale')
 assert.equal(prior.acctterminatecause,'Stale-Session-Cleanup')
 assert.equal(prior.acctinputoctets,150n)
 for(const n of [180n,180n,120n])await db.radacct.update({where:{acctuniqueid:'stale'},data:{acctinputoctets:n,acctstoptime:n===120n?null:new Date()}})
 const settled=await readCard('stale')
 assert.ok(settled.acctstoptime)
 assert.equal(settled.acctinputoctets-prior.acctinputoctets,30n)
 console.log('PASS SQL reconciliation, two simulated reads, concurrent update protected, late delta 30')
 // FreeRADIUS SQL can timestamp Start at the start of the second.
 // Neither same-second coincidence nor a foreign NAS attempt is proof.
 const floored=new Date(Math.floor(+stale/1000)*1000-5000)
 const rounded=['linked','no-link','wrong-source','prior-attempt']
 await db.$transaction(async tx=>{
   await tx.$executeRaw`SET timestamp=UNIX_TIMESTAMP()-3600`
   try{
     for (const [n,username] of rounded.entries()) {
       const key=String(n+1).repeat(32)
       await tx.hotspotVoucher.create({data:{id:username,code:username,profileId:'v',routerId:'r1',
         createdAt:new Date(+floored+648)}})
       await tx.radacct.create({data:{...row,radacctid:undefined,acctstarttime:floored,acctupdatetime:stale,
         username,acctuniqueid:key,acctsessionid:username}})
       if(username!=='no-link') await tx.radiusAttempt.create({data:{id:key,
         routerId:'r1',sourceIp:username==='wrong-source'?'192.0.2.111':ip,
         voucherId:username,sessionKey:key,outcome:'ACCEPT',accountedAt:stale,
         createdAt:new Date(+floored+(username==='prior-attempt'?500:725))}})
     }
   }finally{await tx.$executeRaw`SET timestamp=DEFAULT`}
 })
 const roundedReport=await reconcile(db,async()=>[],async()=>[],15,{routerIds:['r1']})
 assert.equal(roundedReport.closed,1)
 const stillOpen=await db.radacct.findMany({where:{username:{in:rounded},acctstoptime:null},select:{username:true}})
 assert.deepEqual(stillOpen.map(r=>r.username).sort(),rounded.slice(1).sort())
 console.log('PASS R12 same-second Start required exact admission, earlier attempt, wrong source and missing link held')
 // Real cumulative trigger path, including an overlapping newer session.
 const sequence='cumulative'
 await db.radacct.create({data:{...row,radacctid:undefined,acctuniqueid:sequence,acctsessionid:sequence,
   acctstarttime:new Date(),acctinputoctets:0n,acctoutputoctets:0n,acctsessiontime:0}})
 for (const value of [100,150,150]){
   await db.radacct.update({where:{acctuniqueid:sequence},data:{acctinputoctets:BigInt(value),acctsessiontime:value}})
   const saved=await readCard(sequence)
   assert.equal(saved.acctinputoctets,BigInt(value))
   assert.equal(saved.acctsessiontime,value)
 }
 const incomplete=await readCard(sequence)
 const sibling=await db.radacct.create({data:{...row,radacctid:undefined,acctuniqueid:'next-visit',acctsessionid:'next-visit',
   acctstarttime:new Date(),acctinputoctets:12n,acctoutputoctets:4n,acctsessiontime:1}})
 assert.equal(incomplete.acctstoptime,null)
 for (const value of [180,180,100])await db.radacct.update({where:{acctuniqueid:sequence},data:{
   acctinputoctets:BigInt(value),acctsessiontime:value,acctstoptime:new Date()}})
 const final=await readCard(sequence)
 assert.equal(final.acctinputoctets,180n)
 assert.equal(final.acctsessiontime,180)
 assert.equal(final.acctinputoctets-incomplete.acctinputoctets,30n)
 assert.equal(final.acctsessiontime-incomplete.acctsessiontime,30)
 assert.deepEqual(await readCard('next-visit'),sibling)
 console.log('PASS A09 A13 T34 T35 SQL 0,100,150,150 then 180,180,100 -> 180 B / 180 s, +30, sibling unchanged')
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
main().catch(e=>{console.error(e.message.slice(-160),e.stack.split("\n").filter(x=>x.includes("p0-presence")).join(" "));process.exitCode=1}).finally(async()=>{
 req('server/cache/redis').getRedisClient()?.disconnect()
 await db.$disconnect()
})
