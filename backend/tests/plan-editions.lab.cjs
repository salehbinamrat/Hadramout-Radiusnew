// Only scripts/central-failover.lab.sh, with a fresh disposable database.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const url=new URL(process.env.DATABASE_URL);
assert.equal(url.host,'127.0.0.1:33953');
assert.equal(url.pathname,'/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
const fs=require('node:fs');
const printDir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'issued-print-'));
process.env.PRINT_JOBS_STORE_DIR=printDir;
process.env.NETWORK_MANAGER_ENABLED='true';
process.env.TENANT_PLANS_ENABLED='true';
process.env.REDIS_URL='redis://127.0.0.1:1';
process.env.NEXTAUTH_SECRET=randomUUID();
const {prisma:db}=require('../src/server/db/client.ts');
const {administer}=require('../src/server/owners/directory.ts');
const {authority,newSession,operations}=require('../src/server/owners/authority.ts');
const {managePlans}=require('../src/server/owners/plans.ts');
const {options,review,issue,issueReference,split,pdf}=require('../src/server/owners/issuance.ts');
const batch=()=> 'BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
const admin=x=>administer('root',x);
const root=organizationId=>({root:'root',organizationId});
// Route-level comparison against the same MariaDB rows used by the PDF.
// Substitute the session identity only, never the stock or export functions.
function stockHandlers(viewer){
  const ts=require('typescript');
  const readRoute=child=>{
    const path='../src/app/api/hotspot/voucher/print-jobs/'+(child?'[id]/':'')+'route.ts';
    const source=fs.readFileSync(require.resolve(path),'utf8');
    const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    const identity={
      '@/server/middleware/api-auth':{requirePermission:async()=>({authorized:true,userId:viewer.userId,session:{}})},
      '@/server/auth/resolve-operator-scope':{resolveSessionOperatorScope:async()=>viewer},
    };
    const route={};
    new Function('exports','require',js)(route,key=>identity[key]??require(key));
    return route;
  };
  return {parent:readRoute(false),child:readRoute(true)};
}
async function checkLargeFiles(batchCode,total){
  const {buildOperatorScope}=require('../src/server/auth/tenant-scope.ts');
  const {parent,child}=stockHandlers(buildOperatorScope({id:'root',username:'root',role:'SUPER_ADMIN'}));
  const {getDocumentProxy}=await import('unpdf');
  const issued=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
  const ordered=issued.parts.flatMap(part=>part.rowIds);
  assert.equal(ordered.length,total);
  const start=performance.now(),before=process.memoryUsage().rss;
  const created=await parent.POST({headers:new Headers(),json:async()=>({batchCode,format:'pdf',chunkSize:500})});
  assert.equal(created.status,201);
  const {job}=await created.json();
  assert.equal(job.totalChunks,total/500);
  const remaining=new Set(ordered);
  let pages=0,bytes=0;
  const times=[];
  for(const chunk of job.chunks){
    const at=performance.now();
    const res=await child.GET({url:'http://localhost/?chunk='+chunk.index},{params:Promise.resolve({id:job.id})});
    assert.equal(res.status,200);
    const file=await res.arrayBuffer();
    times.push(Math.round(performance.now()-at));
    bytes+=file.byteLength;
    const doc=await getDocumentProxy(new Uint8Array(file));
    const codes=[];
    try{
      assert.equal(doc.numPages,9);
      assert.equal(doc.numPages,chunk.pageCount);
      pages+=doc.numPages;
      for(let i=1;i<=doc.numPages;i++){
        const page=await doc.getPage(i);
        const text=await page.getTextContent();
        for(const item of text.items)if(item.str?.trim())codes.push(item.str);
      }
    }finally{await doc.loadingTask.destroy();}
    assert.equal(codes.length,500);
    const actual=await db.hotspotVoucher.findMany({where:{batchCode,code:{in:codes}},select:{id:true}});
    assert.equal(actual.length,500);
    assert.ok(actual.every(r=>remaining.delete(r.id)),'repeated or foreign stock in PDF');
  }
  assert.equal(remaining.size,0);
  const rank=q=>times.slice().sort((a,b)=>a-b)[Math.ceil(times.length*q)-1];
  console.log('PASS H11',JSON.stringify({total,files:job.totalChunks,pages,bytes,elapsedMs:Math.round(performance.now()-start),
    rssBefore:before,rssAfter:process.memoryUsage().rss,processPeakKiB:process.resourceUsage().maxRSS,
    generationMs:{p50:rank(.5),p95:rank(.95),p99:rank(.99)}}));
}
async function compareExports(viewer,subset,evidence){
  const {parent,child}=stockHandlers(viewer);
  const expected=subset.map(v=>[v.code,v.voucherType==='same'?v.code:v.password||'',v.voucherType,
    v.batchCode,'Business500',v.status,v.snapshotSellingPrice,evidence(v).serial]);
  for(const format of ['csv','xlsx']){
    const body={codes:subset.map(r=>r.code),voucherIds:subset.map(r=>r.id),format};
    const created=await parent.POST({headers:new Headers(),json:async()=>body});
    assert.equal(created.status,201);
    const {job:{id}}=await created.json();
    const response=await child.GET({url:'http://localhost/?chunk=0'},{params:Promise.resolve({id})});
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    if(format==='csv'){
      const csv=await response.text();
      const fields=csv.trimEnd().split('\n').slice(1);
      assert.equal(fields.length,subset.length);
      assert.ok(expected.every((row,i)=>fields[i]===row.map(x=>'"'+x+'"').join(',')),'CSV order or values');
    }else{
      const {Workbook}=require('exceljs');
      const book=new Workbook();
      await book.xlsx.load(await response.arrayBuffer());
      assert.equal(book.worksheets[0].rowCount,1+subset.length);
      assert.ok(expected.every((row,i)=>row.every((x,j)=>
        (book.worksheets[0].getCell(i+2,j+1).value??'')===x)),'XLSX order or values');
    }
  }
}

async function run(){
  await db.adminUser.create({data:{id:'root',username:'root',name:'مختبر',role:'SUPER_ADMIN',password:randomUUID()}});
  const org=async name=>(await admin({action:'createOrg',name})).id;
  const a=await org('المكلا وتريم'),b=await org('غيل بن يمين');
  const ids=['r1','r2','r3','r4','r5','r6'];
  await db.router.createMany({data:ids.map((id,i)=>({id,shortname:id,name:'محطة '+id,nasname:'192.0.2.'+(i+1),
    ipAddress:'192.0.2.'+(i+1),authMode:'radius',secret:randomUUID()}))});
  const network=async(organizationId,routerIds,name)=>(await admin({action:'network',organizationId,name,routerIds,confirm:true})).id;
  const tarim=await network(a,['r1'],'تريم'),mukalla=await network(a,['r2','r3'],'المكلا');
  const away=await network(b,ids.slice(3),'غيل بن يمين');
  await db.sessionObservation.createMany({data:ids.filter(i=>i!=='r3').map(routerId=>({routerId,kind:'acct-insert',readAt:new Date()}))});
  async function staff(username,routers,rights=operations.filter(k=>k.startsWith('plans.')||k.startsWith('vouchers.')||k.startsWith('templates.')),organizationId=a){
    const member=await admin({action:'save',organizationId,person:{username,name:'مشرف',password:randomUUID()},futureConfirmed:true,
      policy:{web:true,app:true,active:true,startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,
        grants:rights.map(operation=>({operation,routers,networks:[],all:false}))}});
    return {channel:'app',token:await db.$transaction(tx=>newSession(tx,member.userId,member.id,'app'))};
  }
  const cred=await staff('manager',['r1','r2','r3']),actor={credential:cred},ctx=await authority(db,cred);
  const part={credential:await staff('limited',['r1'])};
  const image=await require('sharp')({create:{width:30,height:12,channels:3,background:'#caefe6'}}).png().toBuffer();
  const template=await db.voucherTemplate.create({data:{id:'art',name:'تصميم أصلي',htmlTemplate:'fixture',routerId:'r1',
    backgroundImage:'data:image/png;base64,'+image.toString('base64'),
    visualConfig:{size:{width:50,height:19},mode:'same',fit:'fill',a4:{columns:4,rows:15,marginMm:5,gapMm:0},
      items:[{id:'n',field:'username',x:1,y:3,width:48,height:10,fontPt:12,color:'#112233',bold:true,align:'center',text:''}]}}});
  const move={action:'transfer',organizationId:a,sourceNetworkId:tarim,targetNetworkId:away,routerIds:['r1'],reason:'مراجعة الملكية'};
  await assert.rejects(admin(move));
  assert.equal((await db.radiusMember.findFirstOrThrow({where:{routerId:'r1'}})).networkId,tarim);
  console.log('PASS cross-organization transfer with bound artwork denied');
  const input={title:'500',price:500,quota:'3000000000',minutes:null,days:7,up:1,down:4,fee:0,kind:'routers',ids:['r1','r2'],
    templateId:template.id,templateVersion:template.updatedAt.toISOString()};
  const make=(actor,input)=>managePlans(actor,{op:'create',input});
  const change=(actor,plan,op,revision=1)=>managePlans(actor,{op,profileId:plan.profileId,revision,reason:'اختبار الإصدار'});
  const first=await make(actor,input);
  const solo=await make(actor,{...input,ids:['r1']});
  const other={...input,ids:['r4'],templateId:undefined,templateVersion:undefined};
  await assert.rejects(make(actor,other));
  await assert.rejects(make(actor,{...input,ids:[]}));
  await assert.rejects(make(actor,{...input,ids:['r3']}));
  const variant=async(routerId,name,columns)=>{
    const t=await db.voucherTemplate.create({data:{id:randomUUID(),routerId,name,htmlTemplate:'fixture',backgroundImage:template.backgroundImage,
      visualConfig:{...template.visualConfig,a4:{columns,rows:1,marginMm:5,gapMm:0}}}});
    return {templateId:t.id,templateVersion:t.updatedAt.toISOString()};
  };
  const artB=await variant('r4','غيل بن يمين',2);
  await assert.rejects(make(actor,{...input,...artB}));
  const foreign=await make(root(b),{...other,...artB});
  assert.notEqual(foreign.profileId,first.profileId);
  await change(root(b),foreign,'publish');
  await assert.rejects(change(part,first,'publish'));
  await assert.rejects(change(actor,first,'publish'));
  await change(actor,first,'request_approval');
  await change(root(a),first,'publish',2);
  const rules={direct:true,maxMbps:8,maxDays:7,minPrice:100,maxPrice:1000,maxFee:100,maxBytes:'5000000000',allowUnlimited:false};
  await managePlans(root(a),{op:'policy',revision:0,rules});
  await change(actor,solo,'publish');
  const list=await managePlans(part,{op:'list'});
  assert.deepEqual(list.plans.map(p=>p.profileId),[solo.profileId]);
  assert.equal(list.plans[0].capacity,60);
  assert.equal((await managePlans(actor,{op:'list'})).plans.length,2);
  assert.equal((await options(ctx)).profiles.length,2);
  const one={kind:'routers',ids:['r1']},both={kind:'routers',ids:['r1','r2']};
  await assert.rejects(review(db,ctx,both,solo.profileId,1));
  await assert.rejects(review(db,ctx,one,foreign.profileId,1));
  await assert.rejects(review(db,ctx,{kind:'routers',ids:[]},solo.profileId,1));
  console.log('PASS A01 A04 B01 B02 B05 two owners, three 500 editions, no empty or extra target, scoped approval');
  const create=async(p,total,intent,live=ctx,session=cred)=>{
    const q=await review(db,live,intent,p.profileId,total);
    const req={...issueReference(live,false),intent,profileId:p.profileId,total,digest:q.digest,stockOnly:total>2000};
    await assert.rejects(issue(live,session,{...req,part:1,batchCode:batch()}));
    for(let part=1;part<=Math.ceil(total/2000);part++)await issue(live,session,{...req,part});
    assert.equal((await issue(live,session,{...req,part:1})).replayed,true);
    return req;
  };
  const {previewEdition}=require('../src/server/owners/plan-preview.ts');
  const requestPdf={op:'preview_pdf',profileId:solo.profileId,revision:2};
  const inventory=()=>Promise.all([db.hotspotVoucher.count(),db.transaction.count(),db.radcheck.count(),db.radacct.count(),db.voucherIssueBatch.count()]);
  const baseline=await inventory();
  const proof=await previewEdition(part,requestPdf);
  assert.equal(proof.headers.get('content-type'),'application/pdf');
  assert.equal(proof.headers.get('cache-control'),'private, no-store');
  const sample=Buffer.from(await proof.arrayBuffer());
  assert.equal(sample.subarray(0,5).toString(),'%PDF-');
  await assert.rejects(previewEdition(part,{...requestPdf,profileId:first.profileId,revision:3}));
  await assert.rejects(previewEdition(root(b),requestPdf));
  assert.deepEqual(await inventory(),baseline);
  if(process.env.SHEET_PROOFS)require('node:fs').writeFileSync(require('node:path').join(process.env.SHEET_PROOFS,'edition-preview.pdf'),sample);
  console.log('PASS F02 F04 F06 F07 private edition PDF, rejected wrong owner and partial grant, unchanged card, ledger, RADIUS, batch counts');
  const copyInput={...input,price:650,templateId:undefined,templateVersion:undefined};
  const copy=await managePlans(actor,{op:'clone',profileId:first.profileId,revision:3,input:copyInput});
  const originalEdition=await db.planEdition.findUniqueOrThrow({where:{profileId:first.profileId}});
  const cloned=await db.planEdition.findUniqueOrThrow({where:{profileId:copy.profileId}});
  assert.equal(cloned.designId,originalEdition.designId,'M02 original design lost on clone');
  assert.notEqual(cloned.family,originalEdition.family);
  await assert.rejects(managePlans(actor,{op:'clone',profileId:first.profileId,revision:3,input:{...copyInput,ids:['r2']}}));
  const repriced=await managePlans(actor,{op:'edit',profileId:copy.profileId,revision:1,input:{...copyInput,price:500}});
  await change(actor,repriced,'publish');
  const newEdition=await managePlans(actor,{op:'edit',profileId:repriced.profileId,revision:2,input:copyInput});
  await change(actor,newEdition,'publish');
  assert.equal((await review(db,ctx,one,newEdition.profileId,1)).print.capacity,60);
  const fixed=await create(newEdition,1,one);
  assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:fixed.batchCode}})).printDesignId,originalEdition.designId);
  assert.equal((await db.hotspotVoucher.findFirstOrThrow({where:{batchCode:fixed.batchCode}})).snapshotSellingPrice,650);
  await pdf(ctx,cred,{batchCode:fixed.batchCode,reprint:false});
  await assert.rejects(managePlans(actor,{op:'clone',profileId:newEdition.profileId,revision:2,input:{...copyInput,templateAction:'REMOVE_TEMPLATE'}}));
  const cleared=await managePlans(actor,{op:'clone',profileId:newEdition.profileId,revision:2,input:{...copyInput,templateAction:'REMOVE_TEMPLATE',confirmRemove:true}});
  assert.equal((await db.planEdition.findUniqueOrThrow({where:{profileId:cleared.profileId}})).designId,null);
  await assert.rejects(previewEdition(actor,{op:'preview_pdf',profileId:cleared.profileId,revision:1}));
  console.log('PASS M01 M02 M03 M04 price 500 to 650 clone, scope denial, retained 60-up PDF and explicit removal');
  const small=await create(first,3,one);
  const counter=async()=> (await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:small.batchCode}})).printCount;
  const afterIssue=await inventory();
  assert.equal(await counter(),0);
  process.env.VOUCHER_PDF_ENABLED='false';
  await assert.rejects(pdf(ctx,cred,{batchCode:small.batchCode,reprint:false}),/PDF/);
  assert.deepEqual(await inventory(),afterIssue);
  assert.equal(await counter(),0);
  delete process.env.VOUCHER_PDF_ENABLED;
  const file=await pdf(ctx,cred,{batchCode:small.batchCode,reprint:false});
  assert.equal(await counter(),1);
  await previewEdition(part,requestPdf);
  assert.equal(await counter(),1);
  assert.deepEqual(await inventory(),afterIssue);
  console.log('PASS F07 J01 PDF disabled after issue preserved inventory and zero preparations, same batch recovered, preview did not increment one');
  assert.equal(file.subarray(0,5).toString(),'%PDF-');
  const {extractText,getDocumentProxy}=await import('unpdf');
  async function verifyFile(batchCode,bytes,pages,count){
    const result=await extractText(new Uint8Array(bytes));
    assert.equal(result.totalPages,pages);
    const codes=(await db.hotspotVoucher.findMany({where:{batchCode},select:{code:true}})).map(c=>c.code);
    assert.equal(codes.length,count);
    // extractText concatenates adjacent labels. Require one native text
    // object per credential and match the DB, without logging any code.
    const doc=await getDocumentProxy(new Uint8Array(bytes));
    const found=[];
    try{
      for(let i=1;i<=doc.numPages;i++){
        const page=await doc.getPage(i);
        for(const item of (await page.getTextContent()).items)if(item.str?.trim())found.push(item.str);
      }
    }finally{await doc.loadingTask.destroy();}
    assert.ok(found.length===count&&new Set(found).size===count&&codes.every(v=>found.includes(v)));
    return codes;
  }
  const secondCred=await staff('other-manager',['r4'],undefined,b);
  const second=await authority(db,secondCred);
  const foreignIntent={kind:'routers',ids:['r4']};
  const fq=await review(db,second,foreignIntent,foreign.profileId,3);
  assert.equal(fq.print.capacity,2);
  const otherBatch=batch();
  await issue(second,secondCred,{batchCode:otherBatch,intent:foreignIntent,profileId:foreign.profileId,total:3,digest:fq.digest,part:1});
  await assert.rejects(pdf(second,secondCred,{batchCode:small.batchCode,reprint:true}));
  await assert.rejects(pdf(ctx,cred,{batchCode:otherBatch,reprint:false}));
  const otherPdf=await pdf(second,secondCred,{batchCode:otherBatch,reprint:false});
  const left=await verifyFile(small.batchCode,file,1,3),right=await verifyFile(otherBatch,otherPdf,2,3);
  assert.equal(new Set([...left,...right]).size,6);
  console.log('PASS L03 same title and price, disjoint owner credentials, codes and PDF results, capacities 60 and 2');
  {
    // Exact same names and prices, real memberships and session data.
    const owner={credential:secondCred};
    const own=await managePlans(owner,{op:'list',search:'500',routerId:'r4',exportPage:true});
    assert.ok(own.plans.some(v=>v.profileId===foreign.profileId));
    assert.ok(own.plans.every(v=>!v.targets.some(r=>['r1','r2','r3'].includes(r))));
    for(const exportPage of [false,true]){
      const listed=await managePlans(actor,{op:'list',search:'500',exportPage});
      assert.ok(listed.plans.some(v=>v.profileId===first.profileId));
      assert.ok(listed.plans.every(v=>!v.targets.includes('r4')&&v.profileId!==foreign.profileId));
    }
    await assert.rejects(managePlans(actor,{op:'list',historyId:foreign.profileId}));
    const scope=(userId,routers)=>({userId,username:'fixture',role:'NETWORK_ADMIN',isGlobal:false,
      isDenied:false,allowedAreaId:null,allowedRouterIds:routers});
    const recipient=stockHandlers(scope(second.member.userId,['r4']));
    const crossed=stockHandlers(scope(ctx.member.userId,['r1','r2','r3']));
    const reassigned=stockHandlers(scope(second.member.userId,['r1']));
    for(const format of ['pdf','csv','xlsx']){
      const createJob=target=>target.parent.POST({headers:new Headers(),json:async()=>({batchCode:otherBatch,format,chunkSize:500})});
      const original=await createJob(recipient);
      assert.equal(original.status,201);
      const {job:{id}}=await original.json();
      const foreignRequest=await createJob(crossed);
      assert.ok([400,403,409].includes(foreignRequest.status),'other tenant cannot issue export '+format);
      const path={params:Promise.resolve({id})};
      const get=(client,query='')=>client.child.GET({url:'http://localhost/'+query},path);
      for(const foreignClient of [crossed,reassigned]){
        for(const query of ['','?chunk=0']){
          const res=await get(foreignClient,query);
          assert.equal(res.status,403);
          assert.ok((res.headers.get('content-type')??'').includes('application/json'));
          const text=await res.text();
          assert.ok(![...right,otherBatch].some(value=>text.includes(value)));
        }
        for(const action of ['cancel','retry']){
          const response=await foreignClient.child.PATCH({json:async()=>({action})},path);
          assert.equal(response.status,403);
        }
      }
      const genuine=await get(recipient,'?chunk=0');
      assert.equal(genuine.status,200);
      assert.ok((await genuine.arrayBuffer()).byteLength>0);
    }
    console.log('PASS A03 actual owner search, filter, history and export; independent scoped job handlers deny other actor and same actor after reassignment, GET status/chunk and PATCH cancel/retry for PDF CSV XLSX, original recipient succeeds');
  }
  const start=Date.now();
  const lot=await create(first,10000,both);
  console.log('MEASURE 10000 cards, five parts plus replay ms',Date.now()-start);
  {
    const {issueRequest,previewRequest}=require('../src/server/owners/issuance.ts');
    const candidate=total=>({intent:one,profileId:solo.profileId,total});
    assert.equal(previewRequest.safeParse(candidate(25001)).success,false);
    await assert.rejects(review(db,ctx,one,solo.profileId,25001));
    for(const total of [1999,2000,2001,2500,5000,10000,25000]){
      const input=previewRequest.parse(candidate(total));
      const check=await review(db,ctx,one,solo.profileId,total);
      const ref=issueReference(ctx,false);
      const data={...input,...ref,digest:check.digest,part:1};
      if(total>2000){
        assert.equal(check.print,null);
        await assert.rejects(issue(ctx,cred,issueRequest.parse(data)));
        await assert.rejects(issue(ctx,cred,issueRequest.parse({...data,stockOnly:false})));
        assert.equal(await db.voucherIssueBatch.count({where:{batchCode:ref.batchCode}}),0);
      }else{
        assert.equal(check.print.pages,Math.ceil(total/60));
        assert.equal(check.print.last,1+(total-1)%60);
      }
      if(total===2500){
        const sales=await db.transaction.count();
        // Lose the first HTTP response and the original client's local state.
        await issue(ctx,cred,issueRequest.parse({...data,stockOnly:true}));
        const web={channel:'web',token:await db.$transaction(tx=>newSession(tx,ctx.member.userId,ctx.member.id,'web'))};
        const fresh=await authority(db,web);
        const stored=(await options(fresh)).unfinished.find(x=>x.payload.batchCode===ref.batchCode);
        assert.equal(stored.issued,2000);
        assert.equal(stored.payload.issueKey,ref.issueKey);
        assert.equal(stored.payload.part,2);
        assert.ok(!JSON.stringify(stored).includes('rowIds'));
        const complete=await issue(fresh,web,stored.payload);
        assert.equal(complete.issued,2500);
        assert.ok((await issue(fresh,web,stored.payload)).replayed);
        assert.equal((await options(fresh)).unfinished.some(x=>x.payload.batchCode===ref.batchCode),false);
        assert.equal(await db.hotspotVoucher.count({where:{batchCode:ref.batchCode}}),2500);
        assert.equal(await db.transaction.count(),sales);
        console.log('PASS HRN-12 lost receipt at 2000, fresh web session recovered original app key, 500 once, no stock sale');
      }else if(total===2001){
        const web={channel:'web',token:await db.$transaction(tx=>newSession(tx,ctx.member.userId,ctx.member.id,'web'))};
        const alternate=await authority(db,web);
        assert.notEqual(ctx.sessionId,alternate.sessionId);
        for(const part of [1,2]){
          const body=issueRequest.parse({...data,stockOnly:true,part});
          const pair=await Promise.all([issue(ctx,cred,body),issue(alternate,web,body)]);
          assert.equal(pair.filter(r=>r.replayed).length,1);
        }
        const where={batchCode:ref.batchCode};
        assert.equal(await db.hotspotVoucher.count({where}),2001);
        assert.equal(await db.voucherUsageBinding.count({where}),2001);
        await assert.rejects(pdf(ctx,cred,{...where,reprint:false}));
        console.log('PASS M38 authorized web and app sessions in parallel per part, 2000+1 unique rows and bindings, delegated PDF denied');
      }else if(process.env.PLAN_FULL_LIMITS==='yes'){
        const {batchCode}=await create(solo,total,one);
        const where={batchCode};
        assert.equal(await db.hotspotVoucher.count({where}),total);
        assert.equal(await db.voucherUsageBinding.count({where}),total);
        if(total>2000)await assert.rejects(pdf(ctx,cred,{batchCode,reprint:false}));
        else await verifyFile(batchCode,await pdf(ctx,cred,{batchCode,reprint:false}),check.print.pages,total);
        if(total===5000||total===10000)await checkLargeFiles(batchCode,total);
        console.log('PASS M37 actual stock, grants and PDF policy',total);
      }
    }
    console.log('PASS M37 limits 1999 2000 2001 5000 10000 25000 25001, summaries and stock-only preconditions');
  }
  const discount=await make(actor,{...input,title:'200',price:200,ids:['r1']});
  await change(actor,discount,'publish');
  const separate=await make(actor,{...input,ids:['r2'],...await variant('r2','المكلا',3)});
  await change(actor,separate,'publish');
  const lineInput={kind:'routers',profileId:discount.profileId,lines:[{id:'r1',total:3},{id:'r2',total:4,profileId:separate.profileId}]};
  const quote=await split(ctx,cred,lineInput,false);
  const confirmed={...lineInput,digest:quote.digest,batchCode:quote.batchCode,issueKey:quote.issueKey};
  assert.match(quote.issueKey,/^[a-f0-9]{32}$/);
  assert.match(quote.batchCode,/^BATCH-[a-f0-9]{24}$/);
  await assert.rejects(split(ctx,cred,{...confirmed,batchCode:batch()},true));
  const receipt=await split(ctx,cred,confirmed,true);
  const againSplit=await split(ctx,cred,confirmed,true);
  assert.deepEqual(againSplit.batches.map(b=>b.batchCode),receipt.batches.map(b=>b.batchCode));
  assert.ok(againSplit.batches.every(b=>b.replayed));
  console.log('PASS manager split server references, mismatched batch refused, original receipts replayed');
  for(const [i,b] of receipt.batches.entries())assert.equal(await db.hotspotVoucher.count({where:{batchCode:b.batchCode,profileId:i?separate.profileId:discount.profileId,snapshotSellingPrice:i?500:200}}),i?4:3);
  console.log('PASS B03 B04 scoped batch and two independent profile IDs, quantities and replay');
  assert.deepEqual(quote.lines.map(q=>q.print.pages),[1,2]);
  for(const [i,b] of receipt.batches.entries()){
    const out=await pdf(ctx,cred,{batchCode:b.batchCode,reprint:false});
    if(process.env.SHEET_PROOFS)require("node:fs").writeFileSync(require("node:path").join(process.env.SHEET_PROOFS,"independent-router-"+(i+1)+".pdf"),out);
    await verifyFile(b.batchCode,out,quote.lines[i].print.pages,i?4:3);
  }
  console.log('PASS H08 L06 independent PDF per NAS, two editions, two templates, preview and actual page counts 1 and 2, matched all 7 codes');
  if(process.env.PLAN_SHOTS){
    const staffWeb=await staff('split-browser',['r1','r2']);
    const member=(await authority(db,staffWeb)).member;
    let revision=member.version;
    let token;
    const {NextRequest}=require('next/server');
    const {POST}=require('../src/app/api/network-manager/route.ts');
    const noArt=await make(actor,{...other,ids:['r1'],title:'مخزون تجريبي'});
    await change(actor,noArt,'publish');
    await make(actor,{...other,ids:['r1'],title:'التحقق من النشر'});
    await require('../../frontend/scripts/manager-batch-browser.cjs')({
      adjustPermission:async without=>{
        if(without!=='initial'){
          const updated=await admin({action:'save',organizationId:a,userId:member.userId,version:revision,
            futureConfirmed:true,policy:{active:true,web:true,app:true,startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,
              grants:member.grants.filter(g=>g.operation!==without)}});
          revision=updated.version;
        }
        token=await db.$transaction(tx=>newSession(tx,member.userId,member.id,'web'));
      },
      first:discount.profileId,second:separate.profileId,unprinted:noArt.profileId,
      handler:request=>POST(new NextRequest(request.url(),{method:'POST',body:request.postData(),
        headers:{...request.headers(),cookie:'__Host-hr-network='+token}})),
      revoke:async()=>admin({action:'save',organizationId:a,userId:member.userId,version:revision,
        futureConfirmed:true,policy:{active:true,web:true,app:true,startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,
          grants:member.grants.filter(g=>g.operation!=='vouchers.print')}}),
      checkStock:async(batches,mixed,quantity=1)=>{
        for(const [i,{batchCode}] of batches.entries()){
          assert.equal(await db.hotspotVoucher.count({where:{batchCode,routerId:i?'r2':'r1'}}),quantity);
          const saved=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
          assert.equal(saved.printCount,mixed&&!i?0:1);
        }
      },
    });
  }
  {
    const pos1=await variant('r1','نقطة تريم',2);
    const pos2=await variant('r2','نقطة المكلا',3);
    const points=[{routerId:'r1',action:'replace',...pos1},{routerId:'r2',action:'replace',...pos2}];
    const specification={...input,title:'نقطتا بيع',pointChanges:points};
    await assert.rejects(make(actor,{...specification,pointChanges:[{...points[0],...artB}]}));
    await assert.rejects(make(actor,{...specification,pointChanges:[{...points[1],routerId:'r1'}]}));
    const shared=await make(actor,specification);
    await change(actor,shared,'publish');
    const listed=(await managePlans(actor,{op:'list',search:specification.title})).plans[0];
    assert.deepEqual(listed.points.map(p=>p.capacity),[2,3]);
    assert.equal(listed.capacity,60);
    const visible=(await options(await authority(db,part.credential))).profiles.find(p=>p.id===shared.profileId);
    assert.deepEqual(visible.points,['r1']);
    assert.equal((await review(db,ctx,both,shared.profileId,5)).print.capacity,60);
    await assert.rejects(review(db,ctx,one,shared.profileId,5,'r2'));
    await assert.rejects(review(db,ctx,both,shared.profileId,5,'r4'));
    const designs=new Set();
    for(const [index,pointId] of ['r1','r2'].entries()){
      const q=await review(db,ctx,both,shared.profileId,5,pointId);
      assert.equal(q.print.capacity,2+index);
      const preview=await previewEdition(actor,{op:'preview_pdf',profileId:shared.profileId,revision:2,pointId});
      assert.equal(preview.status,200);
      const request={...issueReference(ctx,false),profileId:shared.profileId,intent:both,total:5,part:1,digest:q.digest,pointId};
      await assert.rejects(issue(ctx,cred,{...request,pointId:index?'r1':'r2'}));
      await issue(ctx,cred,request);
      const {batchCode}=request;
      const stored=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
      designs.add(stored.printDesignId);
      assert.equal(JSON.parse(stored.profileSnapshot).pointId,pointId);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode,profileId:shared.profileId,snapshotSellingPrice:500,
        profile:{usageQuota:3000000000n,sharedUsers:1}}}),5);
      assert.equal(await db.voucherUsageBinding.count({where:{batchCode}}),5);
      const output=await pdf(ctx,cred,{batchCode,reprint:false});
      await verifyFile(batchCode,output,index?2:3,5);
      if(process.env.POINT_PROOFS)require('node:fs').writeFileSync(require('node:path').join(process.env.POINT_PROOFS,'point-'+(index+1)+'.pdf'),output);
      await db.voucherTemplate.update({where:{id:points[index].templateId},data:{name:'نسخة معدلة'}});
      await verifyFile(batchCode,await pdf(ctx,cred,{batchCode,reprint:true}),index?2:3,5);
    }
    assert.equal(designs.size,2);
    const price=await managePlans(actor,{op:'edit',profileId:shared.profileId,revision:2,input:{...copyInput,title:specification.title}});
    const latest=(await managePlans(actor,{op:'list',search:specification.title})).plans.find(p=>p.profileId===price.profileId);
    assert.deepEqual(latest.points,listed.points);
    await assert.rejects(managePlans(actor,{op:'edit',profileId:price.profileId,revision:1,input:{...copyInput,ids:['r1']}}));
    console.log('PASS L02 one shared edition, two authorized point designs, restricted lookup, wrong point denied, 5+5 cards and 3+2 pages, immutable reprints and price edit');
  }
  // Drive actual lifecycle services alongside the much larger seeded sample.
  const {activateVoucher}=require('../src/server/services/radius/voucher-activation.ts');
  const {changeVoucherAccess}=require('../src/server/services/voucher-access.ts');
  const operator={userId:'root',username:'root',role:'SUPER_ADMIN',isGlobal:true,isDenied:false,allowedRouterIds:null,allowedAreaId:null};
  await db.transactionCategory.create({data:{id:"cat-income-hotspot",name:"Hotspot",type:"INCOME"}});
  const lifecycle=await create(first,3,one);
  const states=()=>db.hotspotVoucher.findMany({where:{batchCode:lifecycle.batchCode},orderBy:{id:'asc'},
    select:{id:true,code:true,profileId:true,firstLoginAt:true,expiresAt:true,status:true,pausedAt:true,pauseDeadline:true,
      pauseFreeze:true,pauseRevision:true,snapshotSellingPrice:true,snapshotResellerFee:true,
      profile:{select:{usageQuota:true,speed:true,validityValue:true}}}});
  const live=await states();
  assert.equal(live.length,3);
  for(const card of live)assert.equal(await activateVoucher(db,card.code,new Date()),'activated');
  const access=(i,action,revision)=>changeVoucherAccess(operator,{id:live[i].id,action,revision,reason:'اختبار ثبات الشروط'});
  await access(1,'pause',0);
  await access(2,'stop',0);
  const savedStates=await states();
  assert.equal(savedStates[0].status,'ACTIVE');
  assert.ok(savedStates[1].pausedAt&&savedStates[1].pauseFreeze&&savedStates[1].pauseDeadline);
  assert.ok(savedStates[2].pausedAt&&!savedStates[2].pauseFreeze&&savedStates[2].expiresAt);
  const savedLedger=await db.transaction.count();
  const cards=await db.hotspotVoucher.findMany({where:{batchCode:lot.batchCode},select:{id:true},take:3});
  await db.hotspotVoucher.update({where:{id:cards[0].id},data:{firstLoginAt:new Date(),status:'ACTIVE'}});
  for(const [i,c] of cards.slice(1).entries())await db.hotspotVoucher.update({where:{id:c.id},data:{pausedAt:new Date(),pauseFreeze:!!i}});
  await db.voucherTemplate.update({where:{id:'art'},data:{name:'معدل'}});
  await assert.rejects(make(actor,input));
  const next=await managePlans(actor,{op:'edit',profileId:first.profileId,revision:3,input:{...input,price:650,fee:35,quota:'2000000000',days:5,down:2,...await variant('r1','جديد',2)}});
  await change(actor,next,'publish');
  await assert.rejects(review(db,ctx,one,first.profileId,1));
  await assert.rejects(db.hotspotProfile.update({where:{id:first.profileId},data:{speed:'1M/1M'}}));
  assert.equal(await db.hotspotVoucher.count({where:{batchCode:lot.batchCode,snapshotSellingPrice:500,snapshotResellerFee:0,
    profile:{id:first.profileId,sharedUsers:1,usageQuota:3000000000n,validityValue:7,speed:'1M/4M'}}}),10000);
  const fresh=await create(next,1,both);
  assert.equal(await db.hotspotVoucher.count({where:{batchCode:fresh.batchCode,snapshotSellingPrice:650,snapshotResellerFee:35,
    profile:{id:next.profileId,usageQuota:2000000000n,validityValue:5,speed:'1M/2M'}}}),1);
  await change(actor,first,'archive',4);
  assert.ok(require('node:util').isDeepStrictEqual(await states(),savedStates),'old rights changed');
  for(const i of [1,2]){
    assert.equal(await activateVoucher(db,live[i].code,new Date()),'changed');
    await access(i,'resume',1);
  }
  for(const [i,r] of (await states()).entries()){
    assert.equal(r.status,'ACTIVE');
    assert.equal(r.profileId,first.profileId);
    assert.equal(r.snapshotSellingPrice,500);
    assert.equal(+r.firstLoginAt,+savedStates[i].firstLoginAt);
    if(i===1)assert.ok(+r.expiresAt>=+savedStates[i].pauseDeadline);
    else assert.equal(+r.expiresAt,+savedStates[i].expiresAt);
    assert.equal(r.profile.usageQuota,3000000000n);
    assert.equal(await activateVoucher(db,r.code,new Date()),'active');
  }
  assert.equal(await db.transaction.count(),savedLedger);
  const filter={op:'ledger',profileId:first.profileId,batch:lifecycle.batchCode};
  const checked=await managePlans(root(a),filter);
  assert.equal(checked.matched,true);
  assert.deepEqual([checked.units,checked.net,checked.margin],['3','1500',null]);
  await assert.rejects(managePlans(actor,filter));
  await assert.rejects(managePlans(root(b),filter));
  console.log('PASS E04 activation ledger 3 original sales, no invented profit; manager lacking finance permission and other owner denied');
  console.log('PASS C02 real activation, freeze, stop, new edition, archive and resume; original terms, dates and sale count intact');
  const again=await pdf(ctx,cred,{batchCode:small.batchCode,reprint:true});
  assert.deepEqual((await extractText(new Uint8Array(file))).text,(await extractText(new Uint8Array(again))).text);
  const old=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:small.batchCode}});
  assert.equal(old.printCount,2);
  const newest=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:fresh.batchCode}});
  assert.ok(newest.printDesignId&&newest.printDesignId!==old.printDesignId);
  assert.equal((await db.voucherPrintDesign.findUniqueOrThrow({where:{id:newest.printDesignId}})).name,'جديد');
  console.log('PASS C03 old price 500 and fee 0 preserved on 10000 cards, new price 650 and fee 35, distinct pinned artworks');
  assert.equal((await db.voucherPrintDesign.findUniqueOrThrow({where:{id:old.printDesignId}})).name,'تصميم أصلي');
  if(process.env.SHEET_PROOFS)require('node:fs').writeFileSync(require('node:path').join(process.env.SHEET_PROOFS,'historic-reprint.pdf'),again);
  console.log('PASS C01 C02 L04 original 10000 x 3000MB 7 days 4M, new 2000MB 5 days 2M, pinned reprint');
  const later=await managePlans(actor,{op:'edit',profileId:discount.profileId,revision:2,input:{
    ...input,price:300,ids:['r1'],templateId:undefined,templateVersion:undefined,startsAt:'2099-01-01T00:00:00.000Z'}});
  await change(actor,later,'publish');
  await review(db,ctx,one,discount.profileId,1);
  await assert.rejects(review(db,ctx,one,later.profileId,1));
  const {publication}=require('../src/server/owners/plan-access.ts');
  const read=id=>db.planEdition.findUniqueOrThrow({where:{profileId:id}});
  const at=new Date('2099-01-01T00:00:00.000Z');
  assert.equal(publication(await read(discount.profileId),at),'UNPUBLISHED');
  assert.equal(publication(await read(later.profileId),at),'PUBLISHED');
  console.log('PASS scheduled successor preserves active sales until exact exclusive cutover');
  const previous=await review(db,ctx,one,next.profileId,1);
  await change(actor,next,'unpublish',2);
  await assert.rejects(issue(ctx,cred,{intent:one,total:1,part:1,batchCode:batch(),profileId:next.profileId,digest:previous.digest}));
  const scheduled=await make(actor,{...input,templateId:undefined,templateVersion:undefined,
    startsAt:'2099-01-01T00:00:00.000Z',endsAt:'2099-02-01T00:00:00.000Z'});
  await change(actor,scheduled,'publish');
  assert.equal((await managePlans(actor,{op:'list'})).plans.find(p=>p.profileId===scheduled.profileId).status,'SCHEDULED');
  await assert.rejects(review(db,ctx,one,scheduled.profileId,1));
  const draft=await make(actor,{...other,kind:'networks',ids:[tarim]});
  await change(actor,draft,'delete');
  assert.equal(await db.hotspotProfile.count({where:{id:draft.profileId}}),0);
  const wide=await make(actor,{...other,kind:'owner',ids:[]});
  assert.deepEqual(wide.targets.sort(),['r1','r2']);
  await assert.rejects(make(part,{...other,kind:'owner',ids:[]}));
  console.log('PASS C04 scheduled offer suppressed, draft deleted, archived edition retained, full owner excludes never linked');
  const {pinnedStockDesigns}=require('../src/server/services/voucher-issue-layout.ts');
  assert.equal((await pinnedStockDesigns(db,[small],true)).get(small.batchCode).name,'تصميم أصلي');
  const reader={credential:await staff('reader',['r1'],['plans.view'])};
  assert.ok((await managePlans(reader,{op:'list'})).plans.every(p=>p.actions.length===0&&!('cost' in p)&&!('fee' in p)));
  await assert.rejects(make(reader,{...other,ids:['r1']}));
  await assert.rejects(change(reader,solo,'unpublish',2));
  {
    const {NextRequest}=require('next/server');
    const {POST}=require('../src/app/api/network-manager/route.ts');
    const call=(session,action,data)=>POST(new NextRequest('https://lab.invalid/api/network-manager',
      {method:'POST',headers:{'content-type':'application/json','x-hr-channel':'app',authorization:'Bearer '+session.token},
      body:JSON.stringify({action,data})}));
    const original=await staff('session-audit',['r1']);
    const initial=await authority(db,original);
    const foreign=await admin({action:'save',organizationId:b,userId:initial.member.userId,futureConfirmed:true,
      policy:{active:true,web:true,app:true,startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,
        grants:initial.member.grants.map(rule=>({...rule,routers:['r4']}))}});
    const check=await call(original,'preview',{intent:one,total:1,profileId:solo.profileId});
    assert.equal(check.status,200);
    const reviewData=await check.json();
    const order={...issueReference(initial,false),intent:one,total:1,profileId:solo.profileId,digest:reviewData.digest,part:1};
    assert.match(order.digest,/^[a-f0-9]{64}$/);
    const switched=await call(original,'switch',foreign.id);
    assert.equal(switched.status,200);
    const recipient={channel:'app',token:(await switched.json()).token};
    assert.equal((await call(recipient,'plans',{op:'list'})).status,200);
    for(const session of [original,recipient]){
      assert.equal((await call(session,'issue',order)).status,403);
      assert.equal((await call(session,'pdf',{batchCode:small.batchCode,reprint:true})).status,403);
      assert.equal((await call(session,'plans',requestPdf)).status,403);
    }
    assert.equal(await db.voucherIssueBatch.count({where:{batchCode:order.batchCode}}),0);
    console.log('PASS A05 real switch after preview: old and new credentials denied previous issue, PDF and preview');
    const expiring=await staff('pdf-expiry',['r1']);
    const active=await authority(db,expiring);
    const {batchCode}=await create(solo,1,one,active,expiring);
    const prototype=require('pdfkit').prototype;
    const end=prototype.end;
    let expired=false;
    // Insert a deterministic barrier between drawing and stream completion.
    // Keep both the real renderer and the real transactional authorization.
    prototype.end=function(...args){
      db.managementSession.update({where:{id:active.sessionId},data:{expiresAt:new Date(Date.now()-1000)}})
        .then(()=>{expired=true;end.apply(this,args);},err=>this.emit('error',err));
    };
    let result;
    try{result=await call(expiring,'pdf',{batchCode,reprint:false});}finally{prototype.end=end;}
    assert.ok(expired);
    assert.equal(result.status,403);
    assert.match(result.headers.get('content-type'),/application\/json/);
    assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}})).printCount,0);
    assert.equal(await db.hotspotVoucher.count({where:{batchCode}}),1);
    const retrieved=await call(cred,'pdf',{batchCode,reprint:false});
    assert.equal(retrieved.status,200);
    assert.equal(Buffer.from(await retrieved.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
    const deliveryId=retrieved.headers.get('x-print-delivery');
    assert.ok(deliveryId);
    const handoff={batchCode,deliveryId,purpose:'download'};
    assert.equal((await call(cred,'pdfAccess',handoff)).status,200);
    assert.equal((await call(cred,'pdfAccess',{...handoff,batchCode:small.batchCode})).status,403);
    const replacement={channel:'app',token:await db.$transaction(tx=>newSession(tx,ctx.member.userId,ctx.member.id,'app'))};
    assert.equal((await call(replacement,'pdfAccess',handoff)).status,403);
    assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}})).printCount,1);
    assert.equal((await call(cred,'pdf',{batchCode,reprint:true})).status,200);
    assert.equal((await call(cred,'pdfAccess',handoff)).status,403);
    console.log('PASS cached access needs exact issue, user session and current generation; download request does not increment preparation count');
    console.log('PASS J05 session expired in PDFKit, 403 JSON, no claim; another authorized session recovered the one original card');
  }
  const guarded=await review(db,ctx,one,solo.profileId,1);
  const beforeRevoke=await create(solo,1,one);
  await db.adminUser.update({where:{id:ctx.member.userId},data:{isActive:false}});
  await assert.rejects(managePlans(actor,{op:'list'}));
  await assert.rejects(issue(ctx,cred,{batchCode:batch(),intent:one,total:1,part:1,profileId:solo.profileId,digest:guarded.digest}));
  await assert.rejects(pdf(ctx,cred,{batchCode:beforeRevoke.batchCode,reprint:false}));
  assert.equal(await db.hotspotVoucher.count({where:{batchCode:beforeRevoke.batchCode}}),1);
  assert.equal((await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:beforeRevoke.batchCode}})).printCount,0);
  console.log('PASS A02 L05 revoked manager cannot list, issue or print; read-only cannot access cost, commission or management');
  if(process.env.PLAN_SHOTS){
    const ui={credential:await staff('ui-scope',['r1','r2','r3'])};
    const live=await authority(db,ui.credential);
    await require('../../frontend/scripts/tenant-plans-browser.cjs')(cmd=>managePlans(ui,cmd),Object.fromEntries(live.rights),cmd=>previewEdition(ui,cmd));
    const saved=(await managePlans(ui,{op:'list'})).plans.find(p=>p.title==='أسبوع تريم');
    assert.ok(saved&&saved.capacity===60&&saved.quota==='3000000000');
  }
  {
    const cred=await staff('expanded',['r1','r2','r3']),actor={credential:cred},ctx=await authority(db,cred);
    const pending=await make(actor,{...other,ids:['r3'],prepareUnlinked:true});
    await assert.rejects(change(root(a),pending,'publish'));
    assert.equal((await db.planEdition.findUniqueOrThrow({where:{profileId:pending.profileId}})).status,'DRAFT');
    console.log('PASS M22 unlinked draft allowed and even root cannot publish before linkage');
    // A previously linked, silent NAS keeps its rights. A later first
    // observation must never widen an existing all-owner edition.
    await db.sessionObservation.updateMany({where:{routerId:'r2'},data:{readAt:new Date(Date.now()-86400000)}});
    await change(actor,wide,'publish');
    const priorReview=await review(db,ctx,both,wide.profileId,1);
    const existing=await create(wide,1,both,ctx,cred);
    await db.sessionObservation.create({data:{routerId:'r3',kind:'acct-insert',readAt:new Date()}});
    const added={kind:'routers',ids:['r3']};
    const expanded=await make(actor,{...other,kind:'owner',ids:[]});
    assert.deepEqual(expanded.targets.sort(),['r1','r2','r3']);
    await assert.rejects(review(db,ctx,added,wide.profileId,1));
    await assert.rejects(admin(move));
    assert.equal((await db.radiusMember.findFirstOrThrow({where:{routerId:'r1'}})).networkId,tarim);
    console.log('PASS B06 B07 previously linked silent NAS retained, new link only in new all-owner edition, cross-owner move refused');
    const replaced=await managePlans(actor,{op:'edit',profileId:wide.profileId,revision:2,input:{
      ...other,ids:['r1'],price:750}});
    await change(actor,replaced,'publish');
    const stale={intent:both,total:1,part:1,batchCode:batch(),profileId:wide.profileId,digest:priorReview.digest};
    for(let i=0;i<2;i++)await assert.rejects(issue(ctx,cred,stale));
    await assert.rejects(review(db,ctx,both,replaced.profileId,1));
    assert.equal(await db.hotspotVoucher.count({where:{batchCode:stale.batchCode}}),0);
    assert.equal(await db.hotspotVoucher.count({where:{batchCode:existing.batchCode,snapshotSellingPrice:500}}),1);
    const replacement=await create(replaced,1,one,ctx,cred);
    assert.equal(await db.hotspotVoucher.count({where:{batchCode:replacement.batchCode,snapshotSellingPrice:750}}),1);
    const {extractText}=await import('unpdf');
    const {outputEvidence}=require('../src/server/services/voucher-output.ts');
    for(const mode of ['username_only','same','different']){
      const item=(field,y)=>({...template.visualConfig.items[0],field,id:field,height:4,fontPt:7,y});
      const modeTemplate=async(missing=false)=>{
        const t=await db.voucherTemplate.create({data:{id:randomUUID(),routerId:'r1',name:'mode-'+mode,
          htmlTemplate:'fixture',backgroundImage:template.backgroundImage,visualConfig:{...template.visualConfig,
          mode:mode==='username_only'?'username-only':mode,
          items:[item('username',1),item('serial',6),item('profile',10),...(mode==='different'&&!missing?[item('password',14)]:[])]}}});
        return {templateId:t.id,templateVersion:t.updatedAt.toISOString()};
      };
      if(mode==='different')await assert.rejects(make(actor,{...other,mode,ids:['r1'],...await modeTemplate(true)}));
      const plan=await make(actor,{...other,title:'Business500',mode,unit:'MB',cost:225,ids:['r1'],...await modeTemplate()});
      await change(actor,plan,'publish');
      const sample=await previewEdition(actor,{op:'preview_pdf',profileId:plan.profileId,revision:2});
      assert.equal(sample.status,200);
      const req=await create(plan,30,one,ctx,cred);
      const output=await pdf(ctx,cred,{batchCode:req.batchCode,reprint:false});
      const text=(await extractText(new Uint8Array(output))).text.join(' ');
      const record=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode:req.batchCode}});
      const rows=await db.hotspotVoucher.findMany({where:{batchCode:req.batchCode}});
      const matches=record.parts[0].rowIds.map(id=>rows.find(v=>v.id===id));
      const selected=[matches[29],matches[2],matches[11]];
      const evidence=await outputEvidence(selected);
      assert.deepEqual(selected.map(v=>evidence(v).position),[30,3,12]);
      assert.ok(text.includes(evidence(selected[0]).serial)&&text.includes('Business500'));
      assert.equal(evidence(selected[0]).fields.quota,'3000 MB');
      const {buildOperatorScope}=require('../src/server/auth/tenant-scope.ts');
      const viewer=buildOperatorScope({id:'root',username:'root',role:'SUPER_ADMIN'});
      const {printVoucherHtml}=require('../src/server/services/voucher-print.service.ts');
      const {designDigest}=require('../src/lib/print-sheet.ts');
      const {preparePrintStock}=require('../src/server/services/voucher-print-stock.ts');
      for(const subset of [selected.slice(0,1),selected]){
        const codes=subset.map(r=>r.code);
        const stock=await preparePrintStock({format:'pdf',codes,voucherIds:subset.map(r=>r.id)},viewer,null);
        const result=await printVoucherHtml({codes,paper:'a4'},undefined,viewer,{
          jobId:'pj_0123456789abcdef',part:1,totalParts:1,startOffset:0,copy:1,routerId:null,pdf:true,
          designVersion:designDigest(codes.map(code=>stock.designs.get(code))),
        });
        assert.equal(result.status,200);
        assert.equal(result.headers.get('x-pdf-pages'),'1');
        const bytes=Buffer.from(await result.arrayBuffer());
        const words=(await extractText(new Uint8Array(bytes))).text.join(' ');
        assert.ok(subset.every(row=>words.includes(evidence(row).serial)&&words.includes(row.code)));
        assert.ok(words.includes('Business500')&&!words.includes(matches[0].code));
        assert.deepEqual(subset.map(v=>words.indexOf(v.code)),subset.map(v=>words.indexOf(v.code)).sort((a,b)=>a-b));
        if(process.env.SHEET_PROOFS&&subset.length===1&&mode==='same')require('node:fs').writeFileSync(require('node:path').join(process.env.SHEET_PROOFS,'serial-0030.pdf'),bytes);
      }
      assert.ok(selected.every(r=>text.includes(r.code)&&text.includes(evidence(r).serial)));
      await compareExports(viewer,selected,evidence);
      console.log('PASS M11 original PDF, selected PDF, CSV, XLSX match positions 30/3/12, credentials, price and title',mode);
      const checks=await db.radcheck.findMany({where:{username:{in:rows.map(v=>v.code)}}});
      assert.ok(rows.every(v=>checks.some(r=>r.username===v.code&&(mode==='username_only'?
        r.attribute==='Auth-Type'&&r.value==='Accept':r.attribute==='Cleartext-Password'&&r.value===(mode==='same'?v.code:v.password)))));
      console.log('PASS M09 M10 M12 selected PDF original serial, title, order and matching central credentials',mode);
      assert.ok(rows.every(v=>v.voucherType===mode&&text.includes(v.code)));
      if(mode==='different')assert.ok(rows.every(v=>v.password&&v.password!==v.code&&text.includes(v.password)));
      const cost=(await managePlans(actor,{op:'list',search:'Business500'})).plans.find(p=>p.profileId===plan.profileId);
      assert.equal(cost.unitMargin,275);
      assert.ok((await managePlans(reader,{op:'list',search:'Business500'})).plans.every(p=>!('cost' in p)&&!('unitMargin' in p)));
      if(process.env.SHEET_PROOFS)require('node:fs').writeFileSync(require('node:path').join(process.env.SHEET_PROOFS,'login-'+mode+'.pdf'),output);
      console.log('PASS private mode, serial 30/3/12, title, price and hidden cost',mode);
    }
    {
      const {issueVoucherRequest}=require('../src/server/services/voucher-issue-request.ts');
      const {previewScope}=require('../src/server/services/voucher-scope.ts');
      const {buildOperatorScope}=require('../src/server/auth/tenant-scope.ts');
      const {createBatchPdf}=require('../src/server/services/voucher-batch-pdf.ts');
      const user={id:'root',username:'root',role:'SUPER_ADMIN'},viewer=buildOperatorScope(user);
      const q=await previewScope(db,viewer,{...one,ownerId:a});
      const eligible=(await managePlans(root(a),{op:'list',search:'Business500'})).plans.find(p=>p.mode==='same');
      const post=async data=>issueVoucherRequest(new Request('http://localhost/api/hotspot/voucher/issue/part',{
        method:'POST',body:JSON.stringify(data)}),{user},true);
      if(process.env.PLAN_SHOTS){
        const privateInput={...other,title:'RootProof',ids:['r1'],...await variant('r1','RootProof',4)};
        const adminPlan=await make(root(a),privateInput);
        await change(root(a),adminPlan,'publish');
        await require('../../frontend/scripts/admin-edition-browser.cjs')({
          org:a,profileId:adminPlan.profileId,send:cmd=>managePlans(root(a),cmd),
          scope:body=>previewScope(db,viewer,body),issue:post,print:body=>createBatchPdf(viewer,body),
        });
        assert.equal(await db.hotspotVoucher.count({where:{profileId:adminPlan.profileId}}),1);
      }
      const request={profileId:eligible.profileId,routerId:q.primaryRouter,scopeIntent:{...one,ownerId:a},scopeDigest:q.digest,
        editionRevision:eligible.revision,issueKey:randomUUID(),quantity:1,totalQuantity:1,part:1,voucherType:'same',codeLength:12};
      const issued=await post(request);
      assert.equal(issued.status,201);
      const saved=await issued.json();
      assert.match(saved.batchCode,/^BATCH-[a-f0-9]{24}$/);
      assert.equal((await (await post(request)).json()).batchCode,saved.batchCode);
      assert.equal((await post({...request,quantity:2,totalQuantity:2})).status,409);
      assert.equal((await db.hotspotVoucher.count({where:{batchCode:saved.batchCode}})),1);
      assert.equal((await post({...request,issueKey:randomUUID(),editionRevision:0})).status,409);
      const legacy='APP-1782188812345678-12345-2';
      assert.equal((await post({...request,issueKey:undefined,batchCode:legacy})).status,201);
      const count=await inventory();
      for(const batchCode of [legacy,saved.batchCode]){
        const args={profileId:eligible.profileId,batchCode,totalQuantity:1};
        const first=await createBatchPdf(viewer,args);
        const again=await createBatchPdf(viewer,{...args,reprint:true});
        assert.equal(first.subarray(0,5).toString(),'%PDF-');
        assert.deepEqual((await extractText(new Uint8Array(first))).text,(await extractText(new Uint8Array(again))).text);
      }
      assert.deepEqual(await inventory(),count);
      console.log('PASS root scoped issue API, M15 M16 M39 recorded APP and server BATCH, changed payload and stale edition denied');
    }
    const command=(task,body={})=>({op:'template',routerId:'r1',task,...body});
    const art=await managePlans(actor,command('create',{name:'Plain'}));
    const source={templateId:art.id,version:art.version};
    const exported=await managePlans(actor,command('export',source));
    const baseArt=await db.voucherTemplate.findUniqueOrThrow({where:{id:art.id}});
    const globalArt=await db.voucherTemplate.create({data:{id:randomUUID(),name:'General',htmlTemplate:'fixture',
      visualConfig:baseArt.visualConfig,backgroundImage:baseArt.backgroundImage}});
    const sharedRef={templateId:globalArt.id,version:globalArt.updatedAt.toISOString()};
    const grant={op:'share_template',...sharedRef,allow:true};
    const clone=command('clone',{...sharedRef,name:'Private'});
    await assert.rejects(managePlans(actor,clone));
    await assert.rejects(managePlans(actor,grant));
    assert.equal((await managePlans(actor,{op:'list'})).shared.length,0);
    await managePlans(root(a),grant);
    assert.ok((await managePlans(actor,{op:'list'})).shared.some(t=>t.id===globalArt.id));
    await assert.rejects(managePlans(reader,clone));
    await assert.rejects(managePlans(root(b),{...clone,routerId:'r4'}));
    await assert.rejects(managePlans(actor,command('edit',{...sharedRef,name:'Bad'})));
    const copy=await managePlans(actor,clone);
    await managePlans(actor,command('manage_layout',{templateId:copy.id,version:copy.version,
      layout:{...exported.design.a4,rows:8}}));
    assert.equal((await db.voucherTemplate.findUniqueOrThrow({where:{id:globalArt.id}})).visualConfig.a4.rows,15);
    await managePlans(root(a),{...grant,allow:false});
    await assert.rejects(managePlans(actor,clone));
    await db.voucherTemplate.update({where:{id:globalArt.id},data:{name:'New General'}});
    assert.equal((await db.voucherTemplate.findUniqueOrThrow({where:{id:copy.id}})).visualConfig.a4.rows,8);
    console.log('PASS A06 no implicit sharing, grant per organization and version, independent private copy and revocation');
    const clonedArt=await managePlans(actor,command('clone',{...source,name:'Copy'}));
    const changed=await managePlans(actor,command('edit',{...source,name:'Edited'}));
    const layout=await managePlans(actor,command('manage_layout',{...source,version:changed.version,layout:{...exported.design.a4,rows:9}}));
    assert.equal((await db.voucherTemplate.findUniqueOrThrow({where:{id:clonedArt.id}})).visualConfig.a4.rows,15);
    await assert.rejects(managePlans(actor,command('import',{design:{...exported.design,ownerId:b}})));
    const imported=await managePlans(actor,command('import',{design:exported.design}));
    assert.notEqual(imported.id,art.id);
    for(const task of ['export','delete','edit','clone','manage_layout']){
      await assert.rejects(managePlans(reader,command(task,{...source,version:layout.version,name:'Bad'})));
      await assert.rejects(managePlans(root(b),command(task,{...source,version:layout.version,name:'Bad'})));
    }
    await managePlans(actor,command('delete',{...source,version:layout.version}));
    assert.equal((await db.voucherTemplate.findUniqueOrThrow({where:{id:art.id}})).isActive,false);
    await assert.rejects(managePlans(reader,{op:'list',historyId:replaced.profileId}));
    await assert.rejects(managePlans(reader,{op:'list',exportPage:true}));
    const history=await managePlans(actor,{op:'list',historyId:replaced.profileId,exportPage:true});
    assert.deepEqual(history.plans.map(p=>p.profileId),[replaced.profileId,wide.profileId]);
    console.log('PASS server library create, clone, edit, layout, export, import, retire, deny foreign and reader, family history and export');
    {
      const value={...other,ids:['r1'],title:'CostAudit',cost:305,fee:30};
      const subject=await make(actor,value);
      const previous={credential:await staff('cost-reader',['r1','r2'])};
      const {member}=await authority(db,previous.credential);
      const query={op:'list',search:value.title,exportPage:true};
      const read=async who=>(await managePlans(who,query)).plans;
      const initial=(await read(previous))[0];
      assert.deepEqual([initial.cost,initial.fee,initial.unitMargin],[305,30,165]);
      const updated=await admin({action:'save',organizationId:a,userId:member.userId,
        version:member.version,futureConfirmed:true,
        policy:{active:true,web:true,app:true,startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,
          grants:member.grants.map(grant=>['plans.view_cost','plans.manage_commission'].includes(grant.operation)
            ? {...grant,routers:['r2']} : grant)}});
      await assert.rejects(read(previous));
      const base={...value,cost:undefined,fee:undefined,description:'تعديل الوصف'};
      const edit=(who,patch)=>managePlans(who,{op:'edit',profileId:subject.profileId,revision:1,input:{...base,...patch}});
      for(const channel of ['web','app']){
        const who={credential:{channel,token:await db.$transaction(tx=>newSession(tx,updated.userId,updated.id,channel))}};
        const rows=await read(who);
        assert.equal(rows.length,1);
        assert.ok(!('fee' in rows[0])&&!('cost' in rows[0])&&!('unitMargin' in rows[0]));
        for(const patch of [{fee:30},{fee:31},{cost:305},{cost:304},{cost:null},{ids:['r2']}]){
          await assert.rejects(edit(who,patch));
        }
        if(channel==='app'){
          const successor=await edit(who,{});
          const saved=(await read(root(a))).find(p=>p.profileId===successor.profileId);
          assert.deepEqual([saved.cost,saved.fee,saved.unitMargin],[305,30,165]);
        }
      }
      console.log('PASS M19 live policy revoke, old session denied, app/web export redacted, supplied hidden fields denied, unchanged values preserved');
    }
    await require('./edition-permissions.lab.cjs')({db,admin,root,staff,organizationId:a,input:other});
    const indexed=await make(actor,{...other,title:'search-41',ids:['r1']});
    for(let i=0;i<40;i++)await make(actor,{...other,title:'recent',ids:['r2']});
    const after=await managePlans(actor,{op:'list',page:2});
    assert.ok(after.plans.some(p=>p.profileId===indexed.profileId));
    assert.equal((await managePlans(actor,{op:'list',search:'search-41',routerId:'r1',status:'DRAFT'})).plans[0].profileId,indexed.profileId);
    await db.voucherTemplate.createMany({data:Array.from({length:301},(_,i)=>({
      id:'search-'+String(i+1).padStart(3,'0'),routerId:'r1',name:'sample-'+String(i+1).padStart(3,'0'),htmlTemplate:'fixture',
      backgroundImage:template.backgroundImage,visualConfig:template.visualConfig}))});
    const query={op:'list',templateSearch:'sample-'};
    assert.equal((await managePlans(actor,query)).templates.length,300);
    assert.equal((await managePlans(actor,{...query,templatePage:2})).templates[0].id,'search-301');
    assert.equal((await managePlans(actor,{op:'list',templateSearch:'sample-301'})).templates[0].id,'search-301');
    console.log('PASS M23 M24 edition 41, template 301 and search before pagination');
    {
    await change(actor,expanded,'publish');
    const grant=await create(expanded,1,added,ctx,cred);
    const transferred=await db.hotspotVoucher.findFirstOrThrow({where:{batchCode:grant.batchCode}});
    const lookup=()=>db.$queryRaw`SELECT voucherId,routerId FROM voucher_nas_access WHERE routerId='r3' ORDER BY voucherId`;
    const previous=await lookup();
    assert.equal(previous.length,1);
    assert.equal(previous[0].voucherId,transferred.id);
    const request={...move,sourceNetworkId:mukalla,routerIds:['r3']};
    const preview=await admin(request);
    assert.equal(preview.rights,1);
    const permit={...request,approval:{previewId:preview.previewId,confirm:true}};
    await assert.rejects(admin({...permit,reason:'تعديل بعد المعاينة'}));
    const result=await admin(permit);
    assert.equal(result.moved,1);
    await assert.rejects(admin(permit));
    assert.deepEqual(await lookup(),previous);
    assert.equal((await db.radiusMember.findFirstOrThrow({where:{routerId:'r3'}})).networkId,away);
    assert.equal((await db.voucherUsageScope.findUniqueOrThrow({where:{batchCode:grant.batchCode}})).ownerId,a);
    assert.ok(require('node:util').isDeepStrictEqual(
      await db.hotspotVoucher.findUniqueOrThrow({where:{id:transferred.id}}),transferred),'transferred commercial rights');
    await assert.rejects(authority(db,cred));
    const target=await staff('transferred',['r3'],undefined,b);
    const receiving=await authority(db,target);
    await assert.rejects(review(db,receiving,added,expanded.profileId,1));
    await assert.rejects(pdf(receiving,target,{batchCode:grant.batchCode,reprint:true}));
    console.log('PASS B07 reviewed transfer after issuance: immutable right kept, stale approval and original sessions denied, no commercial grant transferred');
    }
    console.log('PASS C05 edition, price and coverage changed, two stale attempts produced no cards, new reviewed batch issued once');
  }
  process.env.TENANT_PLANS_ENABLED='false';
  await assert.rejects(review(db,ctx,one,solo.profileId,1));
  assert.equal(await db.hotspotVoucher.count({where:{batchCode:lot.batchCode}}),10000);
  console.log('PASS C05 stale preview denied, publication kill switch preserves stock');
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();fs.rmSync(printDir,{recursive:true,force:true});});
