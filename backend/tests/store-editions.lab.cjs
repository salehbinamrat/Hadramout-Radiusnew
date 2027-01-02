// Only imported from agent-editions.lab.cjs on a disposable local MariaDB.
// No real payment network, SMTP, push or WhatsApp requests leave this lab.
const {createRequire}=require('node:module');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const ts=require('typescript');
module.exports=async function storeCase(db,managePlans,actor,input,foreign,rights){
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  assert.equal(new URL(process.env.DATABASE_URL).pathname,'/phase2_agent');
  const {createVoucherOrder}=require('../src/server/services/evoucher-order.ts');
  const {storeEditions,storeReceipt}=require('../src/server/owners/store-editions.ts');
  process.env.TENANT_STORE_ORGANIZATION_ID=actor.organizationId;
  process.env.TENANT_STORE_ENABLED='true';
  const create=fee=>managePlans(actor,{op:'create',input:{...input,fee,store:true,
    agentChannel:false,agentIds:[],title:'متجر تريم'}});
  try{
    await assert.rejects(create(35),/MANAGEMENT_DENIED/);
    const {profileId}=await create(0);
    assert.equal((await storeEditions(db)).length,0);
    await managePlans(actor,{op:'publish',profileId,revision:1,reason:'إتاحة العرض'});
    const publicOffers=await storeEditions(db);
    assert.deepEqual(publicOffers.map(o=>o.view.name),['متجر تريم']);
    assert.ok(!('cost' in publicOffers[0].view));
    const {quantity,...terms}=rights;
    const {plans}=await managePlans(actor,{op:'list',status:'PUBLISHED',search:terms.title});
    const plan=plans.find(p=>p.profileId===profileId);
    assert.ok(plan);
    assert.deepEqual(plan.targets,input.ids);
    assert.deepEqual(Object.fromEntries(Object.keys(terms).map(k=>[k,plan[k]])),terms);
    const publicResponse=await require('../src/app/api/evoucher/profiles/route.ts').GET();
    assert.equal(publicResponse.status,200);
    const offer=(await publicResponse.json()).profiles.find(p=>p.id===profileId);
    assert.deepEqual({
      title:offer.name,edition:offer.edition,price:offer.sellingPrice,days:offer.validityValue,speed:offer.speed,
      quota:offer.usageQuota,unit:offer.unit,mode:offer.mode,
    },terms);
    assert.equal(offer.destinations.length,1);
    const {previewEdition}=require('../src/server/owners/plan-preview');
    const {extractText}=await import('unpdf');
    const preview=await previewEdition(actor,{op:'preview_pdf',profileId,revision:plan.revision});
    const sheet=await extractText(new Uint8Array(await preview.arrayBuffer()));
    const quota='3000 '+terms.unit;
    assert.equal(sheet.totalPages,1);
    assert.equal(sheet.text.join(' ').split(quota).length-1,60);
    const client={profileId,customerName:'Fixture',customerPhone:'',customerEmail:'demo@example.invalid',
      quantity:2,expectedSellingPrice:500,requestKey:randomBytes(32).toString('hex')};
    const order=(input=client)=>createVoucherOrder(db,input,'https://store.invalid');
    process.env.TENANT_STORE_ORGANIZATION_ID=foreign;
    assert.equal((await storeEditions(db)).length,0);
    await assert.rejects(order(),e=>e.status===403);
    assert.equal(await db.voucherOrder.count({where:{profileId}}),0);
    process.env.TENANT_STORE_ORGANIZATION_ID=actor.organizationId;
    const replies=await Promise.all([order(),order()]);
    const saved=replies[0].order;
    assert.equal(replies.filter(r=>r.replayed).length,1);
    assert.equal(replies[1].order.id,saved.id);
    assert.equal(saved.profile.name,'متجر تريم');
    await assert.rejects(order({...client,quantity:1}),e=>e.status===409);
    const original=await storeReceipt(db,saved,'payment');
    assert.ok(original);
    const site=original.scope.snapshot[0];
    const renameRouter=name=>db.router.update({where:{id:site.id},data:{name}});
    const renameNetwork=name=>db.radiusNetwork.update({where:{id:site.networkId},data:{name}});
    await renameRouter('اختبار إعادة التسمية قبل الدفع');
    assert.deepEqual((await storeReceipt(db,saved,'payment')).scope,original.scope);
    assert.equal((await order()).order.id,saved.id);
    await renameNetwork('اختبار إعادة التسمية قبل التسوية');
    assert.deepEqual((await storeReceipt(db,saved,'settlement')).scope,original.scope);
    await managePlans(actor,{op:'unpublish',profileId,revision:2,reason:'إغلاق العرض بعد الدفع'});
    assert.equal(await storeReceipt(db,saved,'payment'),null);
    const path=resolve('src/server/services/payment/order-settlement.service.ts');
    const local=createRequire(path);
    const js=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
    const settlement={};
    let notifications=0;
    const stubs={
      '@/server/db/client':{prisma:db},
      '@/server/services/notifications/voucher-order-notify.service':{sendVoucherOrderMessage:async(kind,receipt,codes)=>{
        assert.equal(receipt.profile.name,'متجر تريم');
        if(kind==='purchase'&&codes.length===2)notifications++;
        throw Error('OUTAGE_AFTER_COMMIT');
      }},
      '@/server/services/notifications/dispatcher.service':{NotificationService:{notifyPaymentReceived:async()=>{}}},
      '@/server/services/payment/invoice-payment.service':{},
      '@/server/services/notifications/whatsapp.service':{},
      '@/server/services/notifications/admin-notification.service':{},
      '@/server/services/agent-notification.service':{},
    };
    new Function('exports','require',js)(settlement,k=>stubs[k]??local(k));
    const submit=amount=>settlement.settleOrder(saved.orderNumber,'settlement','fixture','test',new Date(),'fixture',amount);
    await assert.rejects(submit(990),/AMOUNT_MISMATCH/);
    await assert.rejects(submit(undefined),/STORE_RECONCILIATION/);
    // The correct amount is insufficient if the storefront tenant changed.
    // Verify that even the provisional PAID claim rolls back before retry.
    process.env.TENANT_STORE_ORGANIZATION_ID=foreign;
    try{
      await assert.rejects(submit(1000),/STORE_RECONCILIATION_REQUIRED/);
      assert.deepEqual(await db.voucherOrder.findUniqueOrThrow({
        where:{id:saved.id},select:{status:true,paidAt:true}
      }),{status:'PENDING',paidAt:null});
      assert.equal(await db.transaction.count({where:{reference:saved.orderNumber}}),0);
      assert.equal(await db.voucherIssueBatch.count({where:{batchCode:saved.orderNumber}}),0);
      assert.equal(await db.hotspotVoucher.count({where:{profileId}}),0);
      assert.equal(notifications,0);
      console.log('PASS HRN-04 tenant mismatch rolls back paid claim, no ledger entry, stock, batch or notification');
    }finally{
      process.env.TENANT_STORE_ORGANIZATION_ID=actor.organizationId;
    }
    // Lose a real HTTP acknowledgement *after* settlement commits. Use a
    // test provider on loopback only. Nothing here authenticates a production
    // webhook or mocks out the settlement transaction.
    let deliveries=0;
    const attempts=[];
    const endpoint=require('node:http').createServer((req,res)=>{
      req.resume();
      const index=++deliveries;
      attempts.push(submit(1000).then(()=>{
        if(index===1)res.destroy();
        else res.writeHead(204).end();
      },()=>res.writeHead(500).end()));
    });
    try{
      endpoint.listen(0,'127.0.0.1');
      await require('node:events').once(endpoint,'listening');
      const notify=()=>fetch('http://127.0.0.1:'+endpoint.address().port+'/notify',{method:'POST',signal:AbortSignal.timeout(30000)});
      await assert.rejects(notify(),e=>e.cause?.code==='UND_ERR_SOCKET'||e.cause?.code==='ECONNRESET');
      assert.equal(await db.voucherIssueBatch.count({where:{batchCode:saved.orderNumber,issued:2}}),1);
      const before=await db.hotspotVoucher.findMany({where:{profileId},orderBy:{id:'asc'},select:{id:true}});
      assert.equal(before.length,2);
      const callbacks=await Promise.all([notify(),notify()]);
      assert.deepEqual(callbacks.map(r=>r.status),[204,204]);
      await Promise.all(attempts);
      assert.equal(deliveries,3);
      assert.deepEqual(await db.hotspotVoucher.findMany({where:{profileId},orderBy:{id:'asc'},select:{id:true}}),before);
    }finally{
      endpoint.closeAllConnections();
      await new Promise(resolve=>endpoint.close(resolve));
    }
    assert.equal(notifications,1);
    await renameRouter('اختبار إعادة التسمية بعد السداد');
    await renameNetwork('اختبار إعادة التسمية قبل إعادة التسليم');
    assert.deepEqual((await storeReceipt(db,saved,'delivery')).scope,original.scope);
    const ordersPath=resolve('src/app/api/evoucher/order/[token]/route.ts');
    const api={};
    const route=ts.transpileModule(readFileSync(ordersPath,'utf8'),{compilerOptions:{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
    const mocks={...stubs,'next/server':{NextResponse:Response},
      '@/server/services/payment/qris-own.service':{qrisOwnOption:async()=>null}};
    new Function('exports','require',route)(api,k=>mocks[k]??createRequire(ordersPath)(k));
    const recover=()=>api.GET({}, {params:Promise.resolve({token:saved.paymentToken})});
    const response=await recover();
    assert.equal(response.status,200);
    assert.match(response.headers.get('Cache-Control'),/no-store/);
    const {order:read}=await response.json();
    assert.equal(read.profile.name,'متجر تريم');
    assert.ok(!('snapshotCostPrice' in read)&&!('customerEmail' in read)&&!('paymentToken' in read));
    const cards=await db.hotspotVoucher.findMany({where:{orderId:saved.id,profileId},
      include:{usageBinding:{include:{snapshot:true}}}});
    assert.equal(cards.length,2);
    assert.equal(cards.length,quantity);
    for(const card of cards)assert.deepEqual(card.usageBinding.snapshot.snapshot,original.scope.snapshot);
    await renameNetwork(site.network);
    await renameRouter(site.name);
    console.log('PASS HRN-04 router and network renames before and after payment; original usage labels on both cards');
    const {readVoucherBalance}=require('../src/server/services/radius/voucher-balance');
    const {outputEvidence}=require('../src/server/services/voucher-output');
    const {renderCardPdf}=require('../src/server/services/voucher-batch-pdf');
    const batch=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:saved.orderNumber}});
    const template=await db.voucherPrintDesign.findUniqueOrThrow({where:{id:batch.printDesignId}});
    const evidence=await outputEvidence(cards);
    for(const voucher of cards){
      const balance=await readVoucherBalance(db,{isDenied:false,isGlobal:true,allowedRouterIds:null},voucher.id);
      assert.equal(balance.limitBytes,terms.quota);
      const {fields}=evidence(voucher);
      assert.equal(fields.profile,terms.title);
      assert.equal(fields.quota,quota);
      assert.equal(voucher.snapshotSellingPrice,terms.price);
      assert.equal(voucher.voucherType,terms.mode);
    }
    const {bytes}=await renderCardPdf(cards.map(voucher=>{
      const {serial,fields}=evidence(voucher);
      return {template,voucher,serial,common:{...fields,network:offer.destinations[0],agentContact:''}};
    }),'a4');
    const printed=await extractText(new Uint8Array(bytes));
    const text=printed.text.join(' ');
    assert.equal(text.split(quota).length-1,quantity);
    assert.ok(text.includes(String(terms.price)));
    for(const voucher of cards)assert.equal(text.split(voucher.code).length,2);
    console.log('PASS C07 M25 owner list, store API, paid stock, live balance, 60 previews, actual two-card PDF, 500 YER, 7 days, 1M/4M, username_only, '+quota+' = '+terms.quota);

    assert.deepEqual(read.vouchers.map(c=>c.code).sort(),cards.map(c=>c.code).sort());
    assert.ok(cards.every(c=>c.usageBinding.snapshot.ownerId===actor.organizationId&&
      c.routerId===input.ids[0]&&c.voucherType==='username_only'&&c.snapshotSellingPrice===500));
    const after=await managePlans(actor,{op:'list',search:terms.title});
    assert.equal(after.plans.find(p=>p.profileId===profileId).cards,quantity);
    const {activateVoucher}=require('@/server/services/radius/voucher-activation');
    assert.equal(await activateVoucher(db,cards[0].code,new Date()),'activated');
    await submit(1000);
    assert.equal(await db.transaction.count({where:{reference:saved.orderNumber,amount:1000}}),1);
    assert.equal(await db.transaction.count({where:{reference:'VOUCHER-'+cards[0].code}}),0);
    const report=await managePlans(actor,{op:'ledger',channel:'store',profileId,batch:saved.orderNumber});
    assert.ok(report.matched);
    assert.deepEqual([report.units,report.gross,report.net,report.commission],['2','1000','1000','0']);
    console.log('PASS E04 store, two cards, one payment, exactly 1000 income after concurrent settlement retry and activation');
    assert.equal(await db.voucherIssueBatch.count({where:{batchCode:saved.orderNumber,issued:2}}),1);
    assert.ok(await storeReceipt(db,saved,'delivery'));
    process.env.TENANT_STORE_ORGANIZATION_ID=foreign;
    assert.equal(await storeReceipt(db,saved,'delivery'),null);
    assert.equal((await recover()).status,403);
    console.log('PASS private store authorized edition, wrong tenant denied, payment after offer close, 2 cards, lost HTTP acknowledgement followed by 2 concurrent retries and a post-activation replay, 1 income 1000, 1 failed notification, exact token recovery, no duplicate on activation');
  }finally{
    delete process.env.TENANT_STORE_ORGANIZATION_ID;
    delete process.env.TENANT_STORE_ENABLED;
  }
};
