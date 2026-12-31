const assert=require('node:assert/strict')
const url=new URL(process.env.DATABASE_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.equal(url.pathname,'/phase_radsql')
assert.equal(process.env.V24_DISPOSABLE_DB,'yes')
const {prisma:db}=require('../src/server/db/client.ts')
const {buildOperatorScope}=require('../src/server/auth/tenant-scope.ts')
const {previewScope}=require('../src/server/services/voucher-scope.ts')
const {generateVouchers}=require('../src/server/services/hotspot.service.ts')
const {loginPolicy}=require('../src/server/services/radius/login-policy.ts')
const {reserveAdmission,attempt}=require('../src/server/services/radius/attempts.ts')
const {randomUUID}=require('node:crypto')
const ipa=n=>'192.0.2.'+n
async function main(){
 const ids=Array.from({length:4},(_,n)=>'r'+(n+1))
 const actor=await db.adminUser.create({data:{id:'op',name:'اختبار',username:'op',password:randomUUID(),role:'CUSTOMER_SERVICE',collectorRouterIds:ids}})
 await db.adminUser.create({data:{id:'foreign',name:'اختبار آخر',username:'other',password:randomUUID(),role:'CUSTOMER_SERVICE'}})
 const permission=await db.permission.upsert({where:{key:'vouchers.generate'},update:{},create:{key:'vouchers.generate',name:'test',category:'test'}})
 await db.userPermission.create({data:{userId:'op',permissionId:permission.id}})
 const scope=buildOperatorScope(actor)
 const sa=buildOperatorScope(await db.adminUser.create({data:{id:'s',username:'s',name:'S',role:'SUPER_ADMIN',password:randomUUID()}}))
 const nas=(id,i)=>({id,name:id,shortname:id,ipAddress:ipa(i+1),nasname:ipa(i+1),secret:randomUUID(),authMode:'radius'})
 await db.router.createMany({data:ids.map(nas)})
 for(const [name,members] of [['تريم',['r1','r2']],['المكلا',['r3']],['أخرى',['r4']]]){
   await db.radiusNetwork.create({data:{id:name,name,createdBy:'s',ownerId:name==='أخرى'?'foreign':'op',
      members:{create:members.map(routerId=>({routerId,assignedBy:'s'}))}}})
 }
 await db.hotspotProfile.create({data:{id:'prof',name:'Lab',sellingPrice:10,costPrice:4,speed:'2M/2M',validityValue:1,validityUnit:'DAYS',sharedUsers:1,usageQuota:1048576000n}})
 const run=async(kind,ids,allowed,actor=scope,ownerId)=>{
   const intent={kind,ids,ownerId,confirmSystem:kind==='system'}
   const q=await previewScope(db,actor,intent)
   const data={profileId:'prof',batchCode:'BATCH-'+randomUUID().replaceAll('-','').slice(0,24),quantity:1,codeLength:10,voucherType:'same',
    scopeIntent:intent,scopeDigest:q.digest,routerId:q.primaryRouter||undefined,extraRouterIds:q.extra,allRadius:kind==='system'}
   const session={user:{id:actor.userId,username:'fixture',role:actor.role}}
   await generateVouchers(data,session)
   assert.ok((await generateVouchers(data,session)).replayed)
   const rows=await db.hotspotVoucher.findMany({where:{batchCode:data.batchCode},include:{usageBinding:{include:{snapshot:true}}}})
   assert.equal(rows.length,1)
   const card=rows[0]
   assert.equal(card.usageBinding.snapshot.label,q.label)
   for(let i=1;i<=4;i++){
    const decision=await loginPolicy(db,card.code,ipa(i))
    assert.equal(decision.kind,allowed.includes(i)?'voucher':'deny',kind+' NAS '+i)
   }
   console.log('SCOPE',kind,q.label,'allowed',allowed,'replay true')
   return {card,data,session}
 }
 for(const ids of [['r1','r4'],['r9'],['r1','r1'],[]])await assert.rejects(previewScope(db,scope,{kind:'routers',ids}))
 await assert.rejects(previewScope(db,scope,{kind:'system',ids:[]}))
 await assert.rejects(previewScope(db,{...scope,allowedRouterIds:['r1']},{kind:'networks',ids:['تريم']}))
 await run('routers',['r1'],[1])
 await run('networks',['تريم'],[1,2])
 await run('networks',['المكلا'],[3])
 await run('networks',['تريم','المكلا'],[1,2,3])
 const owner=await run('owner',[],[1,2,3],scope,'op')
 const sys=await run('system',[],[1,2,3,4],sa)
 const {card,data,session}=await run('routers',['r1','r3'],[1,3])
 const reserve=i=>reserveAdmission(db,attempt('r'+i,ipa(i),ipa(i),Date.now()),{id:card.id,routerId:'r1'},card.code)
 assert.equal(await reserve(4),'CHANGED')
 const slots=await Promise.all([reserve(1),reserve(3)])
 assert.deepEqual(slots.sort(),['OK','SIMULTANEOUS_LIMIT'])
 await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:['r1']}})
 await assert.rejects(generateVouchers(data,session))
 const added=Array.from({length:40},(_,i)=>nas('a'+i,i+4))
 await db.router.createMany({data:added})
 await db.radiusMember.createMany({data:added.map(r=>({routerId:r.id,networkId:'تريم',assignedBy:'s'}))})
 assert.equal((await loginPolicy(db,owner.card.code,ipa(5))).kind,'deny')
 assert.equal((await loginPolicy(db,sys.card.code,ipa(5))).kind,'voucher')
 const large=await run('owner',[],[1,2,3],sa,'op')
 assert.equal(await db.voucherRadiusGrant.count({where:{voucherId:large.card.id}}),42)
 await db.radiusNetwork.update({where:{id:'المكلا'},data:{ownerId:'foreign'}})
 assert.equal((await loginPolicy(db,card.code,ipa(3))).kind,'deny')
 assert.equal(await reserve(3),'CHANGED')
 console.log('PASS scope, 43 devices, authorization, concurrency, revoked permission, ownership, explicit global')
}
main().catch(e=>{console.error(e.name,e.code,e.message.slice(-230),e.stack.split('\n').filter(line=>line.includes('p0-scope.lab')).join(' '));process.exitCode=1}).finally(()=>db.$disconnect())
