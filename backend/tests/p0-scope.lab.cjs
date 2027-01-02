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
 const link=routerId=>db.sessionObservation.create({data:{routerId,kind:'acct-stop',readAt:new Date()}})
 await Promise.all(ids.map(link))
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
 const image=await require('sharp')({create:{width:320,height:160,channels:3,background:'#deefff'}}).png().toBuffer()
 const items=['username','usageScope','qr'].map((field,i)=>({field,id:field,x:i===2?60:1,y:i===2?1:2+i*9,
   width:i===2?16:56,height:i===2?16:8,fontPt:9,color:'#112233',bold:true,align:'center',text:''}))
 const design={size:{width:80,height:22},mode:'same',fit:'cover',items,a4:{columns:2,rows:3,marginMm:5,gapMm:2}}
 await db.voucherTemplate.create({data:{id:'p',name:'p',htmlTemplate:'test',backgroundImage:'data:image/png;base64,'+image.toString('base64'),visualConfig:design}})
 const {createBatchPdf}=require('../src/server/services/voucher-batch-pdf.ts')
 const {getDocumentProxy}=await import('unpdf')
 for(const reprint of [false,true]){
   const start=performance.now()
   const pdf=await createBatchPdf(scope,{profileId:'prof',batchCode:data.batchCode,templateId:reprint?'@original':'p',totalQuantity:1,reprint})
   const parsed=await getDocumentProxy(new Uint8Array(pdf))
   try{
     const page=await parsed.getPage(1)
     const content=await page.getTextContent()
     const text=content.items.map(i=>i.str||'').join(' ')
     assert.ok(text.includes(card.code),'missing code')
     assert.ok(text.includes('r1')&&text.includes('r3')&&!text.includes('r2'),'scope mismatch')
     console.log('PDF',reprint?'reprint':'issue','scope matched',Math.round(performance.now()-start),'ms')
   }finally{await parsed.loadingTask.destroy()}
 }
 const reserve=i=>reserveAdmission(db,attempt('r'+i,ipa(i),ipa(i),Date.now()),{id:card.id,routerId:'r1'},card.code)
 assert.equal(await reserve(4),'CHANGED')
 const slots=await Promise.all([reserve(1),reserve(3)])
 assert.deepEqual([...slots].sort(),['OK','SIMULTANEOUS_LIMIT'])
 // Move only the synthetic receipt clock. A second NAS must not get the
 // same quota before the first delayed Start, even after a worker restart.
 for(const seconds of [14,15,16,30,60,89,90,91,150,299,300,329]){
   assert.equal(await db.$executeRaw`UPDATE radius_attempts SET created_at=TIMESTAMPADD(SECOND,${-seconds},UTC_TIMESTAMP(3)), outcome='ACCEPT' WHERE voucher_id=${card.id}`,1)
   assert.equal(await reserve(slots[0]==='OK'?3:1),'SIMULTANEOUS_LIMIT','delayed start '+seconds)
 }
 await db.$executeRaw`UPDATE radius_attempts SET created_at=UTC_TIMESTAMP(3)-INTERVAL 331 SECOND WHERE voucher_id=${card.id}`
 assert.deepEqual((await Promise.all([reserve(3),reserve(1)])).sort(),['OK','SIMULTANEOUS_LIMIT'])
 const {recordInterval}=require('../src/server/services/radius/intervals.ts')
 const [holder]=await db.$queryRaw`SELECT router_id AS nas FROM radius_attempts WHERE voucher_id=${card.id} AND outcome='PENDING'`
 const change=seconds=>recordInterval(db,'s',{routerId:holder.nas,service:'hotspot',seconds,margin:45,missed:3,confirmed:true})
 await change(600)
 await db.$executeRaw`UPDATE radius_attempts SET created_at=UTC_TIMESTAMP(3)-INTERVAL 600 SECOND WHERE voucher_id=${card.id}`
 await assert.rejects(change(120),/Pending HotSpot admission/)
 assert.equal(await reserve(holder.nas==='r1'?3:1),'SIMULTANEOUS_LIMIT')
 const live={username:card.code,nasipaddress:ipa(Number(holder.nas.slice(1))),acctsessionid:'delayed',acctuniqueid:'d'.repeat(32),
   acctstarttime:new Date(),acctupdatetime:new Date(),acctterminatecause:'',calledstationid:'',callingstationid:'',framedipaddress:'192.0.2.99'}
 await db.radacct.create({data:live})
 await db.$executeRaw`UPDATE radius_attempts SET created_at=UTC_TIMESTAMP(3)-INTERVAL 646 SECOND WHERE voucher_id=${card.id}`
 assert.equal(await reserve(holder.nas==='r1'?3:1),'SIMULTANEOUS_LIMIT')
 await db.radacct.updateMany({where:{acctuniqueid:live.acctuniqueid},data:{acctstoptime:new Date()}})
 await change(120)
 assert.equal(await reserve(holder.nas==='r1'?3:1),'OK')
 console.log('PASS HRN-02 attested 600+45, no premature shortening, live SQL session outlasts lease, Stop frees seat')
 console.log('PASS M28 M29 delayed Start, expiry, one replacement slot across two NAS')
 await db.hotspotProfile.update({where:{id:'prof'},data:{sharedUsers:2}})
 const multi=i=>reserveAdmission(db,attempt('r'+i,ipa(i),ipa(i),Date.now()),{id:owner.card.id,routerId:owner.card.routerId},owner.card.code)
 assert.deepEqual((await Promise.all([multi(1),multi(3)])).sort(),['OK','SIMULTANEOUS_LIMIT'])
 await db.hotspotProfile.update({where:{id:'prof'},data:{usageQuota:null}})
 assert.equal(await multi(1),'OK')
 assert.equal(await multi(3),'SIMULTANEOUS_LIMIT')
 await db.hotspotProfile.update({where:{id:'prof'},data:{sharedUsers:1,usageQuota:1048576000n}})
 console.log('PASS concurrent single and double device slots')
 const start=performance.now()
 const first={...data,batchCode:'BATCH-'+randomUUID().replaceAll('-','').slice(0,24),part:1,quantity:2000,totalQuantity:2001}
 const second={...first,part:2,quantity:1}
 const where={batchCode:first.batchCode}
 await generateVouchers(first,session)
 assert.ok((await generateVouchers(first,session)).replayed)
 await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:['r1']}})
 await assert.rejects(generateVouchers(second,session))
 assert.equal(await db.hotspotVoucher.count({where}),2000)
 await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:ids}})
 await assert.rejects(generateVouchers({...second,codeLength:9},session))
 await generateVouchers(second,session)
 assert.ok((await generateVouchers(second,session)).replayed)
 assert.equal(await db.hotspotVoucher.count({where}),2001)
 assert.equal(await db.voucherUsageBinding.count({where}),2001)
 assert.equal(await db.voucherRadiusGrant.count({where:{voucher:where}}),2001)
 console.log('PASS 2001 cards, 2001 grants, interrupt, replay, permission checks, resume',Math.round(performance.now()-start),'ms')
 await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:['r1']}})
 await assert.rejects(generateVouchers(data,session))
 // Ten scopes across three owner networks and a foreign one. Only global cards grow.
 async function extend(n){
   const id='r'+n
   await db.router.create({data:nas(id,n-1)})
   await link(id)
   await db.radiusNetwork.create({data:{id:'net'+n,name:'شبكة '+n,createdBy:'s',ownerId:'op',
     members:{create:{routerId:id,assignedBy:'s'}}}})
   const selectedIds=[...ids,'r5',...(n===6?['r6']:[])]
   return buildOperatorScope(await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:selectedIds}}))
 }
 const three=await extend(5)
 const records=[]
 async function assertLabel({card,data},operator,reprint){
   const pdf=await createBatchPdf(operator,{profileId:'prof',batchCode:data.batchCode,
     templateId:reprint?'@original':'p',totalQuantity:1,reprint})
   const parsed=await getDocumentProxy(new Uint8Array(pdf))
   try{
     const content=await (await parsed.getPage(1)).getTextContent()
     const words=content.items.map(i=>i.str?.trim()).filter(Boolean)
     assert.ok(words.includes(card.code),'missing code')
     // PDF.js returns Arabic commas as separate directional runs at line ends.
     // Do not insert an artificial space between the preceding ID and its comma.
     const extracted=words.filter(t=>t!==card.code).join(' ')
     const label=card.usageBinding.snapshot.label
     assert.equal(card.usageBinding.snapshot.snapshot.length===43 ? extracted.replace(/ ،/gu,'،') : extracted,label,
       'Arabic scope must match the complete saved label, including word order and router IDs')
   }finally{await parsed.loadingTask.destroy()}
 }
 for(const [kind,targets,allowed,operator,ownerId] of [
   ['networks',['تريم'],[1,2],three],
   ['networks',['المكلا'],[3],three],
   ['networks',['net5'],[5],three],
   ['networks',['تريم','المكلا'],[1,2,3],three],
   ['routers',['r1'],[1],three],
   ['routers',['r2'],[2],three],
   ['routers',['r3'],[3],three],
   ['routers',['r1','r3'],[1,3],three],
   ['owner',[],[1,2,3,5],three,'op'],
   ['system',[],[1,2,3,4,5],sa]
 ]){
   const item=await run(kind,targets,allowed,operator,ownerId)
   assert.equal((await loginPolicy(db,item.card.code,ipa(5))).kind,allowed.includes(5)?'voucher':'deny')
   await assertLabel(item,operator,false)
   records.push({item,operator,kind})
 }
 assert.equal(new Set(records.map(r=>r.item.card.code)).size,10)
 await extend(6)
 await db.radiusNetwork.update({where:{id:'تريم'},data:{name:'اسم لاحق'}})
 await db.router.update({where:{id:'r1'},data:{name:'اسم محدث'}})
 for(const {item,operator,kind} of records){
   assert.equal((await loginPolicy(db,item.card.code,ipa(6))).kind,kind==='system'?'voucher':'deny')
   await assertLabel(item,operator,true)
 }
 console.log('PASS 60 decisions, 20 complete PDF labels, 4th network, renamed network and router')
 await db.adminUser.update({where:{id:'op'},data:{collectorRouterIds:['r1']}})
 const added=Array.from({length:38},(_,i)=>nas('a'+i,i+6))
 await db.router.createMany({data:added})
 await Promise.all(added.map(r=>link(r.id)))
 await db.radiusMember.createMany({data:added.map(r=>({routerId:r.id,networkId:'تريم',assignedBy:'s'}))})
 assert.equal((await loginPolicy(db,owner.card.code,ipa(5))).kind,'deny')
 assert.equal((await loginPolicy(db,sys.card.code,ipa(5))).kind,'voucher')
 const large=await run('owner',[],[1,2,3],sa,'op')
 assert.equal(await db.voucherRadiusGrant.count({where:{voucherId:large.card.id}}),42)
 if(process.env.LAB_QR_VERIFY==='yes'){
   const name='شبكة حضرموت للاتصالات وخدمات الإنترنت في تريم والمكلا فرع 2027';
   await db.radiusNetwork.update({where:{id:'تريم'},data:{name}});
   const selects={kind:'networks',ids:['تريم']};
   const q=await previewScope(db,sa,selects);
   const bulk='BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
   const quantity=504;
   await generateVouchers({profileId:'prof',batchCode:bulk,quantity,codeLength:10,voucherType:'same',
     scopeIntent:selects,scopeDigest:q.digest,routerId:q.primaryRouter,extraRouterIds:q.extra},
     {user:{id:sa.userId,username:'fixture',role:sa.role}});
   const start=performance.now();
   const pdf=await createBatchPdf(sa,{profileId:'prof',batchCode:bulk,templateId:'p',totalQuantity:quantity,reprint:false});
   const renderMs=Math.round(performance.now()-start);
   const expected=new Set((await db.hotspotVoucher.findMany({where:{batchCode:bulk},select:{code:true}})).map(v=>v.code));
   assert.equal(expected.size,quantity);
   const parsed=await getDocumentProxy(new Uint8Array(pdf));
   try{
     for(let n=1;n<=parsed.numPages;n++){
       const content=await (await parsed.getPage(n)).getTextContent();
       const words=content.items.map(i=>i.str?.trim()).filter(Boolean);
       assert.equal(words.filter(t=>expected.has(t)).length,6);
       assert.ok(words.filter(t=>!expected.has(t)).join(' ')===Array(6).fill(q.label).join(' '),'Arabic long label mismatch');
     }
   }finally{await parsed.loadingTask.destroy()}
   console.log('PASS R34',quantity,'long Arabic PDF labels with digits, render ms',renderMs);
   const input=Buffer.concat([Buffer.from(JSON.stringify([...expected].map(code=>code+':'+code))+'\n'),pdf]);
   const result=require('node:child_process').spawnSync('python3',['tests/verify-lab-qr.py'],{input,encoding:'utf8',timeout:90000});
   if(result.status!==0)throw Error('QR validation failed '+result.stderr.split('\n').slice(-2).join(' '));
   console.log(result.stdout.trim());
 }
 const authFile=require.resolve('../src/server/middleware/api-auth.ts')
 let current='op'
 const auth={requirePermission:async key=>key==='vouchers.generate'?
    {authorized:true,session:{user:{id:current,username:'lab'}}}:{authorized:false,response:new Response(null,{status:403})}}
 require.cache[authFile]={exports:auth,loaded:true,id:authFile,filename:authFile}
 const endpoint=require('../src/app/api/hotspot/voucher/scope/route.ts')
 const issue=require('../src/app/api/hotspot/voucher/issue/part/route.ts')
 const post=async(route,body)=>route.POST(new Request('http://127.0.0.1/',{method:'POST',body:JSON.stringify(body)}))
 const assign={action:'assign',ownerId:'op',name:'مختبر',confirm:true,ids:['new']}
 await db.router.create({data:nas('new',60)})
 const before=await db.hotspotVoucher.count()
 assert.equal((await post(endpoint,assign)).status,400)
 assert.equal((await post(endpoint,{kind:'routers',ids:['r1','r3']})).status,400)
 const direct={batchCode:'api-legacy',profileId:'prof',quantity:1,totalQuantity:1,part:1,routerId:'r1'}
 assert.equal((await post(issue,{...direct,extraRouterIds:['r4']})).status,403)
 assert.equal((await post(issue,{...direct,routerId:null,allRadius:true})).status,400)
 assert.equal(await db.hotspotVoucher.count(),before)
 assert.equal((await post(issue,direct)).status,201)
 assert.equal(await db.voucherUsageBinding.count({where:{batchCode:direct.batchCode}}),1)
 assert.equal((await post(issue,direct)).status,200)
 assert.equal(await db.hotspotVoucher.count(),before+1)
 current='s'
 const result=await post(endpoint,assign)
 assert.equal(result.status,200)
 assert.equal((await post(endpoint,{...assign,ownerId:'foreign'})).status,400)
 assert.equal((await db.radiusMember.findUniqueOrThrow({where:{routerId:'new'},include:{network:true}})).network.ownerId,'op')
 console.log('PASS API registration create-only, direct scope denial, legacy single snapshot and replay')
 process.env.NETWORK_MANAGER_ENABLED='true'
 const control=x=>require('../src/server/owners/directory.ts').administer('s',x)
 const adoptNetwork=async(networkId,legacyOwnerId)=>{
   const organizationId=(await control({action:'createOrg',name:'مالك '+networkId})).id
   await control({action:'adopt',organizationId,networkId,legacyOwnerId,reason:'إثبات مختبري',confirm:true})
   return organizationId
 }
 const allowedIds=async tx=>(await tx.$queryRaw`SELECT routerId FROM voucher_nas_access WHERE voucherId=${large.card.id}`).map(r=>r.routerId).sort()
 const fixed=await allowedIds(db)
 assert.equal(fixed.length,43)
 assert.deepEqual(fixed,large.card.usageBinding.snapshot.snapshot.map(t=>t.id).sort())
 await assertLabel(large,sa,false)
 await db.router.create({data:nas('later',90)})
 await link('later')
 await db.radiusMember.create({data:{routerId:'later',networkId:'تريم',assignedBy:'s'}})
 const sourceOrg=await adoptNetwork('تريم','op')
 await adoptNetwork('أخرى','foreign')
 const relocation={action:'transfer',sourceNetworkId:'تريم',targetNetworkId:'أخرى',organizationId:sourceOrg,
    routerIds:['a0','r2'],reason:'اختبار نقل ملكية'}
 const planned=await control(relocation)
 assert.ok(planned.rights>=2)
 const moved=await control({...relocation,approval:{previewId:planned.previewId,confirm:true}})
 assert.equal(moved.moved,2)
 assert.deepEqual(await allowedIds(db),fixed)
 for(const i of [2,7]) assert.equal((await loginPolicy(db,large.card.code,ipa(i))).kind,'voucher')
 for(const i of [4,91]) assert.equal((await loginPolicy(db,large.card.code,ipa(i))).kind,'deny')
 await assertLabel(large,sa,true)
 const extra=relocation.routerIds.find(id=>id!==large.card.routerId)
 await assert.rejects(db.$transaction(async tx=>{
   const change=await tx.voucherRadiusGrant.deleteMany({where:{voucherId:large.card.id,routerId:extra}})
   assert.equal(change.count,1)
   assert.deepEqual(await allowedIds(tx),fixed.filter(i=>i!==extra))
   throw new Error('restore secondary grant')
 }),/restore secondary grant/)
 assert.deepEqual(await allowedIds(db),fixed)
 assert.deepEqual(await db.voucherUsageScope.findUniqueOrThrow({where:{batchCode:large.card.batchCode}}),large.card.usageBinding.snapshot)
 console.log('PASS V05 snapshot 43, moved two routers, grant removal 42 and rollback 43, no access to foreign or new destination')
 await db.radiusNetwork.update({where:{id:'المكلا'},data:{ownerId:'foreign'}})
 assert.equal((await loginPolicy(db,card.code,ipa(3))).kind,'deny')
 assert.equal(await reserve(3),'CHANGED')
 console.log('PASS scope, 43 devices, authorization, concurrency, revoked permission, ownership, explicit global')
}
main().catch(e=>{console.error(e.name,e.code,e.message.slice(-230),e.stack.split('\n').filter(line=>line.includes('p0-scope.lab')).join(' '));process.exitCode=1}).finally(()=>db.$disconnect())
