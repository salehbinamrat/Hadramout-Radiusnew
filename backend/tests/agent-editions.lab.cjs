// Only imported by the disposable agent-quote lab. No outgoing notifications.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
module.exports=async function privateSale(db,api,stubs,history){
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  assert.equal(new URL(process.env.DATABASE_URL).pathname,'/phase2_agent');
  process.env.NETWORK_MANAGER_ENABLED='true';
  process.env.TENANT_PLANS_ENABLED='true';
  process.env.TENANT_AGENT_SALES_ENABLED='true';
  const {administer}=require('../src/server/owners/directory.ts');
  const {managePlans}=require('../src/server/owners/plans.ts');
  const {registerCashSale}=require('../src/server/finance/agent-cash-sale.ts');
  const {agentEditions}=require('../src/server/owners/agent-editions.ts');
  const {tree}=require('../src/server/auth/agent-distribution.ts');
  const root=randomUUID(), agentId=randomUUID(),routerId='a-local';
  const auth=stubs['@/server/middleware/agent-auth'];
  const old=auth.requireAgentAuth;
  auth.requireAgentAuth=()=>({authorized:true,agentId,sessionVersion:0});
  try{
    await db.adminUser.create({data:{id:root,username:root,name:'مختبر',role:'SUPER_ADMIN',password:randomUUID()}});
    const admin=x=>administer(root,x);
    const organizationId=(await admin({action:'createOrg',name:'مختبر الموزع'})).id;
    const stranger=(await admin({action:'createOrg',name:'مالك آخر'})).id;
    const actor={root,organizationId};
    await db.router.create({data:{id:routerId,name:'POS-TARIM',shortname:routerId,nasname:'192.0.2.72',
      ipAddress:'192.0.2.72',secret:randomUUID(),authMode:'radius'}});
    await admin({action:'network',organizationId,name:'تريم',routerIds:[routerId],confirm:true});
    await db.sessionObservation.create({data:{routerId,kind:'acct-insert',readAt:new Date()}});
    await db.agent.create({data:{id:agentId,routerId,name:'PartnerLab',phone:'0000123400',balance:1000,canSell:true}});
    const img=await require('sharp')({create:{width:24,height:16,channels:3,background:'#ffffff'}}).png().toBuffer();
    const template=await db.voucherTemplate.create({data:{id:randomUUID(),routerId,name:'نقطة التوزيع',htmlTemplate:'fixture',
      backgroundImage:'data:image/png;base64,'+img.toString('base64'),
      visualConfig:{size:{width:50,height:19},mode:'username-only',fit:'fill',a4:{columns:4,rows:15,marginMm:5,gapMm:0},
        items:['username','network','agentContact'].map((field,i)=>({id:'n'+i,field,x:1,y:i*6,width:48,height:6,
          fontPt:i?8:11,color:'#112233',bold:true,align:'center',text:''}))}}});
    const input={title:'باقة 500',price:500,fee:35,cost:300,quota:'3000000000',unit:'MB',
      days:7,minutes:null,up:1,down:4,kind:'routers',ids:[routerId],agentIds:[agentId],agentChannel:true,
      templateId:template.id,templateVersion:template.updatedAt.toISOString()};
    const make=()=>managePlans(actor,{op:'create',input:{...input,pointChanges:[{
      action:'replace',routerId,templateId:template.id,templateVersion:input.templateVersion,
    }]}});
    await assert.rejects(make(),/MANAGEMENT_DENIED/);
    const bind={action:'bind',kind:'agent',organizationId,resourceId:agentId,routerId,confirm:true};
    await assert.rejects(admin({...bind,organizationId:stranger}),/MANAGEMENT_DENIED/);
    await admin(bind);
    const {profileId}=await make();
    const quote=()=>api.GET(new Request('http://localhost/api/agent/generate-voucher?quantity=1&profileId='+profileId));
    const listed=async()=>agentEditions(db,await db.agent.findUniqueOrThrow({where:{id:agentId},include:tree}));
    assert.equal((await quote()).status,403);
    assert.equal((await listed()).length,0);
    await managePlans(actor,{op:'publish',profileId,revision:1,reason:'للتجربة'});
    assert.equal((await listed()).length,1);
    const {previewEdition}=require('../src/server/owners/plan-preview.ts');
    const {extractText}=await import('unpdf');
    const preview=await previewEdition(actor,{op:'preview_pdf',profileId,revision:2,pointId:routerId});
    assert.equal(preview.status,200);
    const previewText=(await extractText(new Uint8Array(await preview.arrayBuffer()))).text.join('');
    assert.equal(previewText.split('POS-TARIM').length-1,60);
    assert.ok(!previewText.includes('PartnerLab')&&!previewText.includes('0000123400'));
    const result=await quote();
    assert.equal(result.status,200);
    const q=(await result.json()).quote;
    assert.deepEqual([q.sellingPrice,q.costPrice,q.resellerFee,q.profileName],[500,465,35,input.title]);
    const order=async(voucherType='username_only')=>api.POST({json:async()=>({
      profileId,agentId,quote:q,quantity:1,voucherType,codeLength:12,
    })});
    const account=async()=>(await db.agent.findUniqueOrThrow({where:{id:agentId}})).balance;
    assert.equal((await order('same')).status,409);
    process.env.TENANT_AGENT_SALES_ENABLED='false';
    assert.equal((await order()).status,403);
    assert.equal(await account(),1000);
    process.env.TENANT_AGENT_SALES_ENABLED='true';
    const replies=await Promise.all([order(),order()]);
    assert.deepEqual(replies.map(v=>v.status),[200,200]);
    const receipts=await Promise.all(replies.map(r=>r.json()));
    assert.equal(receipts.filter(v=>v.replayed).length,1);
    const {vouchers:[v],batchCode}=receipts[0];
    assert.equal(v.id,receipts[1].vouchers[0].id);
    assert.equal(v.profileName,input.title);
    assert.equal(await account(),535);
    assert.equal(await db.voucherUsageBinding.count({where:{batchCode,snapshot:{ownerId:organizationId,primaryRouter:routerId}}}),1);
    const batch=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
    assert.equal(batch.issued,1);
    assert.ok(batch.printDesignId);
    assert.equal(JSON.parse(batch.profileSnapshot).channel,'agent');
    assert.equal(await db.agentSale.count({where:{agentId,amount:35}}),1);
    assert.equal(await db.transaction.count({where:{reference:'cash-'+v.id}}),0);
    await db.transactionCategory.createMany({data:[
      {id:'cat-income-hotspot',type:'INCOME',name:'دخل مختبر الوكيل'},
      {id:'cat-expense-komisi',type:'EXPENSE',name:'عمولة مختبر الوكيل'}],skipDuplicates:true});
    const getStock=()=>history.GET(new Request('http://localhost/api/agent/voucher-batches?batchCode='+batchCode));
    assert.equal((await (await getStock()).json()).vouchers[0].id,v.id);
    const binding={kind_resourceId:{kind:'agent',resourceId:agentId}};
    const stored=await db.managementResource.findUniqueOrThrow({where:binding});
    await db.managementResource.update({where:binding,data:{proof:'expired'}});
    assert.equal((await getStock()).status,403);
    await assert.rejects(registerCashSale(db,agentId,v.id,500),e=>e.status===404);
    assert.equal(await account(),535);
    await db.managementResource.update({where:binding,data:{proof:stored.proof}});
    const print=(reprint=false)=>history.POST(new Request('http://localhost/api/agent/voucher-batches',
      {method:'POST',body:JSON.stringify({batchCode,reprint})}));
    const count=async()=>(await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}})).printCount;
    process.env.VOUCHER_PDF_ENABLED='false';
    assert.equal((await print()).status,409);
    delete process.env.VOUCHER_PDF_ENABLED;
    assert.equal(await count(),0);
    await db.agent.update({where:{id:agentId},data:{canPrint:false}});
    assert.equal((await print()).status,403);
    await db.agent.update({where:{id:agentId},data:{canPrint:true}});
    await db.router.update({where:{id:routerId},data:{name:'NEW-POS'}});
    for(const [reprint,printContact] of [[false,false],[true,true],[true,false]]){
      await db.agent.update({where:{id:agentId},data:{printContact}});
      const response=await print(reprint);
      assert.equal(response.status,200);
      assert.equal(response.headers.get('content-type'),'application/pdf');
      assert.match(response.headers.get('cache-control'),/no-store/);
      const file=Buffer.from(await response.arrayBuffer());
      assert.equal(file.subarray(0,5).toString(),'%PDF-');
      const extracted=await extractText(new Uint8Array(file));
      const text=extracted.text.join('');
      assert.ok(extracted.totalPages===1&&text.includes(v.code));
      assert.ok(text.includes('POS-TARIM')&&!text.includes('NEW-POS'));
      assert.equal(text.includes('PartnerLab'),printContact);
      assert.equal(text.includes('0000123400'),printContact);
      assert.equal(await account(),535);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode}}),1);
      assert.equal(await db.agentSale.count({where:{agentId}}),1);
    }
    assert.equal(await count(),3);
    console.log('PASS M42 point preview uses authorized label, no private contact, frozen point after rename, live contact off/on/revoked');
    console.log('PASS agent PDF disabled then grant revoked then original and reprint, one exact credential, 1 debit, 1 commission');
    const sell=()=>registerCashSale(db,agentId,v.id,500);
    const sold=await Promise.all([sell(),sell()]);
    assert.equal(sold.filter(v=>v.replayed).length,1);
    // No re-exposure of delivered credentials from a stock-only path.
    assert.equal((await print(true)).status,409);
    assert.equal(await count(),3);
    assert.equal((await sell()).replayed,true);
    const {activateVoucher}=require('@/server/services/radius/voucher-activation');
    assert.equal(await activateVoucher(db,v.code,new Date()),'activated');
    const ledger=await db.transaction.findMany({where:{reference:{in:['cash-'+v.id,'VOUCHER-'+v.code,'COMMISSION-'+v.code]}},select:{amount:true,type:true}});
    assert.deepEqual(ledger.map(r=>[r.type,r.amount]).sort(),[['EXPENSE',35],['INCOME',500]]);
    assert.equal(await account(),535);
    console.log('PASS J08 issue replay and wallet debit, commission, PDF recovery, sale replay, sold stock reprint blocked, activation, one 500/35 journal pair');
    const {requestVoucherAccess}=require('@/server/services/agent-access-request');
    const {changeVoucherAccess}=require('@/server/services/voucher-access');
    const scope={userId:root,username:'fixture',role:'SUPER_ADMIN',isGlobal:true,isDenied:false,allowedRouterIds:null,allowedAreaId:null};
    const nextQuote=(await (await quote()).json()).quote;
    const next=await api.POST({json:async()=>({profileId,agentId,quote:nextQuote,quantity:1,
      voucherType:'username_only',codeLength:12})});
    assert.equal(next.status,200);
    const [unused]=(await next.json()).vouchers;
    assert.equal(await account(),70);
    const {id:requestId}=await requestVoucherAccess(agentId,unused.id,'stop',0);
    const cancel=cancelAmount=>changeVoucherAccess(scope,{id:unused.id,action:'stop',
      revision:0,requestId,cancelAmount,reason:'طلب إلغاء كرت غير مستخدم'});
    await assert.rejects(cancel(466),{code:'CONFLICT'});
    await cancel(465);
    await assert.rejects(cancel(465),{code:'CONFLICT'});
    assert.equal(await account(),535);
    assert.equal((await db.agentSale.findUniqueOrThrow({where:{id:'sale_'+unused.id}})).paymentStatus,'CANCELLED');
    assert.equal(await db.activityLog.count({where:{id:'void_sale_'+unused.id,action:'AGENT_VOID'}}),1);
    assert.equal(await activateVoucher(db,unused.code,new Date()),'changed');
    console.log('PASS private unused reversal, one AGENT_VOID, commission cancelled, duplicate blocked, original sale intact');
    {
      const {privateCashJournal:journal}=require('../src/server/finance/private-cash-journal.ts');
      const latest=(await (await quote()).json()).quote;
      const post=()=>api.POST({json:async()=>({profileId,agentId,quote:latest,quantity:1,voucherType:'username_only',codeLength:12})});
      const purchase=await post();
      assert.equal(purchase.status,200);
      const [cash]=(await purchase.json()).vouchers;
      const ts=require('typescript'),sale={};
      new Function('exports','require',ts.transpileModule(
        require('node:fs').readFileSync('src/app/api/agent/vouchers/sell/route.ts','utf8'),
        {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}},
      ).outputText)(sale,k=>stubs[k]??require(k));
      const nonce=require('node:crypto').randomBytes(32).toString('hex');
      const session=randomUUID();
      const request=(fields,token=session)=>sale.POST(new Request('http://localhost/api/agent/vouchers/sell',{
        method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({voucherId:cash.id,nonce,...fields})}));
      const receipt='cash-'+cash.id;
      const checkout={expectedPrice:500,idempotencyKey:receipt};
      const prepare={action:'prepare'};
      const cashBatch='AGENT-'+latest.id;
      const printed=async()=>(await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:cashBatch}})).printCount;
      const journalEntries=()=>db.transaction.findMany({where:{reference:receipt},orderBy:{type:'asc'}});
      assert.equal((await request(checkout)).status,403);
      assert.equal((await journalEntries()).length,0);
      process.env.TENANT_CASH_DELIVERY_ENABLED='true';
      assert.equal((await request(checkout)).status,200);
      assert.equal((await (await request(checkout)).json()).replayed,true);
      assert.equal((await request({...checkout,nonce:'f'.repeat(64)})).status,409);
      assert.equal((await request({...prepare,voucherId:v.id})).status,403);
      const originalEntries=await journalEntries();
      assert.deepEqual(originalEntries.map(e=>[e.type,e.amount]).sort(),[['EXPENSE',35],['INCOME',500]]);
      assert.equal(await account(),70);
      assert.equal(await printed(),0);
      process.env.VOUCHER_PDF_ENABLED='false';
      assert.equal((await request(prepare)).status,403);
      delete process.env.VOUCHER_PDF_ENABLED;
      assert.equal((await request({...prepare,nonce:'0'.repeat(64)})).status,403);
      assert.equal((await request(prepare,randomUUID())).status,403);
      const saved=auth.requireAgentAuth;
      auth.requireAgentAuth=()=>({authorized:true,agentId,sessionVersion:1});
      assert.equal((await request(prepare)).status,403);
      auth.requireAgentAuth=saved;
      await db.agent.update({where:{id:agentId},data:{canPrint:false}});
      assert.equal((await request(prepare)).status,403);
      await db.agent.update({where:{id:agentId},data:{canPrint:true}});
      const sharp=require('sharp'),original=sharp.prototype.toBuffer;
      try{
        sharp.prototype.toBuffer=async()=>{throw new Error('forced PDF raster failure')};
        assert.equal((await request(prepare)).status,409);
      }finally{sharp.prototype.toBuffer=original;}
      assert.equal(await printed(),0);
      // Simulate loss of the first good HTTP acknowledgement. Re-fetching
      // must not record a second preparation or mutate the financial receipt.
      const retried=await Promise.all([request(prepare),request(prepare)]);
      assert.deepEqual(retried.map(r=>r.status).sort(),[200,429]);
      const recovered=await request(prepare);
      assert.equal(recovered.status,200);
      assert.equal(recovered.headers.get('x-cash-receipt'),receipt);
      assert.equal(recovered.headers.get('content-type'),'application/pdf');
      const output=await extractText(new Uint8Array(await recovered.arrayBuffer()));
      assert.equal(output.totalPages,1);
      assert.ok(output.text.join('').includes(cash.code));
      assert.equal(await printed(),1);
      assert.equal((await request({action:'close'})).status,200);
      assert.equal((await request(prepare)).status,403);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode:cashBatch}}),1);
      assert.equal(await db.agentSale.count({where:{voucherCode:cash.code,amount:35}}),1);
      assert.equal(await account(),70);
      assert.deepEqual(await journalEntries(),originalEntries);
      delete process.env.TENANT_CASH_DELIVERY_ENABLED;
      console.log('PASS L08 one private cash sale 500, share 35, wallet debit 465, forced PDF failure, revoked authorization, lost response, identical credentials recovered, one preparation, closed handoff denied');
      const base={organizationId,receipt}, review={...base,operation:'review'};
      await assert.rejects(journal(root,review));
      process.env.TENANT_CASH_REVIEW_ENABLED='true';
      await assert.rejects(journal(agentId,review));
      await assert.rejects(journal(root,{...review,organizationId:stranger}));
      const before=await journal(root,review);
      assert.deepEqual([before.price,before.fee,before.cost,before.ledgerNet,before.unitMargin],[500,35,300,465,165]);
      assert.equal(before.settled,false);
      const settle={...base,operation:'settle',digest:before.digest,document:'OFF-2027-1001',confirmed:true};
      await assert.rejects(journal(root,{...settle,confirmed:false}));
      const pair=async body=>{
        const results=await Promise.all([journal(root,body),journal(root,body)]);
        assert.equal(results.filter(r=>r.replayed).length,1);
        assert.equal(results[0].eventId,results[1].eventId);
      };
      await pair(settle);
      await assert.rejects(journal(root,{...settle,document:'OTHER-1001'}));
      const settled=await journal(root,review);
      assert.equal(settled.settled,true);
      assert.equal(await account(),70);
      const refund={...base,operation:'refund',reason:'RETURN',digest:settled.digest,document:'RET-2027-1001',confirmed:true};
      await assert.rejects(journal(root,refund)); // No confirmed central stop yet.
      await changeVoucherAccess(scope,{id:cash.id,action:'stop',revision:0,reason:'استرداد نقدي قبل الاستخدام'});
      await assert.rejects(journal(root,refund)); // The preview predates the stop.
      const eligible=await journal(root,review);
      assert.equal(eligible.canReturn,true);
      refund.digest=eligible.digest;
      const testAttempt={id:randomUUID().replaceAll('-',''),sourceIp:'192.0.2.72',voucherId:cash.id,
        routerId,outcome:'PENDING',createdAt:new Date()};
      await db.radiusAttempt.create({data:testAttempt});
      await assert.rejects(journal(root,refund));
      assert.equal(await account(),70);
      await db.radiusAttempt.update({where:{id:testAttempt.id},data:{outcome:'AUTH'}});
      await pair(refund);
      const after=await journal(root,review);
      assert.equal(after.ledgerNet,0);
      assert.equal(after.refunded,true);
      assert.equal(after.unitMargin,null);
      assert.equal(await account(),535);
      assert.equal(await activateVoucher(db,cash.code,new Date()),'changed');
      await assert.rejects(changeVoucherAccess(scope,{id:cash.id,action:'resume',revision:2,reason:'لا يستأنف المسترد'}));
      assert.equal((await post()).status,409);
      await assert.rejects(journal(root,{...refund,reason:'ISSUE_ERROR'}));
      const shares=await db.agentSale.findMany({where:{id:'sale_'+cash.id}});
      assert.deepEqual(shares.map(s=>[s.paymentStatus,s.amount,s.paidAmount]),[['PAID',35,35]]);
      const entries=await db.transaction.findMany({where:{reference:{in:[receipt,'return-'+cash.id]}}});
      assert.equal(entries.length,4);
      assert.equal(entries.reduce((s,r)=>s+(r.type==='INCOME'?1:-1)*r.amount,0),0);
      assert.equal(await db.managementEvent.count({where:{resource:cash.id,action:'AGENT_REFUND'}}),1);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode:'AGENT-'+latest.id}}),1);
      assert.equal(await account(),535);
      const report={op:'ledger',profileId,channel:'agent',point:routerId,agent:agentId};
      await assert.rejects(managePlans({root,organizationId:stranger},report));
      await assert.rejects(managePlans(actor,{...report,agent:randomUUID()}));
      const sums=await managePlans(actor,report);
      assert.deepEqual(sums,{matched:true,units:'2',gross:'1000',commission:'70',settled:'35',
        refunds:'500',returnedFees:'35',returned:'1',net:'465',cost:'300',margin:'165',gaps:'0'});
      assert.equal((await managePlans(actor,{...report,batch:batchCode})).units,'1');
      assert.equal((await managePlans(actor,{...report,month:'2000-01'})).units,'0');
      // A second ledger entry must block totals, never double the displayed sale.
      const duplicate='test-'+randomUUID();
      await db.transaction.create({data:{id:duplicate,reference:receipt,type:'INCOME',amount:500,
        description:'اختبار التعارض',categoryId:'cat-income-hotspot'}});
      assert.deepEqual(await managePlans(actor,report),{matched:false,gaps:'1'});
      console.log('PASS E04 single agent + point + batch, two sales 1000, returned 500, retained fee 35, cost 300, margin 165, duplicate blocks totals');
      delete process.env.TENANT_CASH_REVIEW_ENABLED;
      console.log('PASS M47 C03 cash 500, retained 35, cost 300, wallet 535/70/535, two concurrent offsets and returns, four immutable entries net zero, stale/unauthorized/active admission blocked');
    }
    await managePlans(actor,{op:'unpublish',profileId,revision:2,reason:'انتهاء العرض'});
    assert.equal((await quote()).status,403);
    assert.equal((await listed()).length,0);
    const {importStock}=require('@/server/services/radius/import-stock');
    const {readVoucherFile}=require('@/server/services/radius/voucher-file');
    const {importEditions}=require('@/server/owners/import-editions');
    process.env.TENANT_IMPORT_ENABLED='true';
    const separate=await managePlans(actor,{op:'create',input:{...input,agentIds:[],
      agentChannel:false,allowImport:true,fee:0,title:'استيراد تريم'}});
    await managePlans(actor,{op:'publish',profileId:separate.profileId,revision:1,reason:'تجربة الاستيراد'});
    const [only]=await importEditions(db,scope,routerId);
    assert.equal(only.id,separate.profileId);
    const values=Buffer.from(['A','B'].map(k=>k+randomUUID().slice(0,8)).join('\n'));
    const source=await readVoucherFile('fixture.txt',values,'username_only');
    const req={profileId:only.id,routerId,batchCode:'IMPORT-'+randomUUID(),action:'preview'};
    await assert.rejects(importStock({...scope,userId:agentId},req,source));
    await assert.rejects(importStock(scope,{...req,profileId},source));
    await assert.rejects(importStock(scope,req,await readVoucherFile('fixture.txt',values,'same')));
    const check=await importStock(scope,req,source);
    assert.equal(check.count,2);
    const commit={...req,action:'commit',snapshot:check.snapshot};
    process.env.TENANT_IMPORT_ENABLED='false';
    await assert.rejects(importStock(scope,commit,source));
    assert.equal(await db.hotspotVoucher.count({where:{profileId:only.id}}),0);
    process.env.TENANT_IMPORT_ENABLED='true';
    const issued=await Promise.all([importStock(scope,commit,source),importStock(scope,commit,source)]);
    assert.equal(issued.filter(x=>x.replayed).length,1);
    const record=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:req.batchCode}});
    assert.equal(record.printDesignId,only.designId);
    assert.equal(record.parts[0].rowIds.length,2);
    assert.equal(await db.hotspotVoucher.count({where:{profileId:only.id,routerId,
      voucherType:'username_only',usageBinding:{snapshot:{ownerId:organizationId}}}}),2);
    console.log('PASS private import restricted to root and opted edition, mode mismatch and revocation denied, 2 concurrent retries, 2 original rows and design retained');
    const storeTemplate=await db.voucherTemplate.create({data:{id:randomUUID(),routerId,name:'نسخة المتجر',htmlTemplate:'fixture',
      backgroundImage:template.backgroundImage,
      visualConfig:{...template.visualConfig,items:template.visualConfig.items.map((item,i)=>({
        ...item,field:['username','price','quota'][i],
      }))}}});
    for(const rights of require('../../mobile/collector_app/test/fixtures/store-rights.json')){
      await require('./store-editions.lab.cjs')(db,managePlans,actor,{
        ...input,templateId:storeTemplate.id,templateVersion:storeTemplate.updatedAt.toISOString(),
        unit:rights.unit,quota:rights.quota,
      },stranger,rights);
    }
    console.log('PASS private wallet: owner proof, channel, mode, replay, pinned batch, debit 465 once, income 500 commission 35 once, unpublish');
  }finally{
    auth.requireAgentAuth=old;
    delete process.env.TENANT_IMPORT_ENABLED;
    delete process.env.TENANT_AGENT_SALES_ENABLED;
    delete process.env.TENANT_PLANS_ENABLED;
    delete process.env.NETWORK_MANAGER_ENABLED;
  }
};
