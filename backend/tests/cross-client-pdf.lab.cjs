// Private stdin/stdout transport for the Flutter admin test. No HTTP listener,
// no production identity and no PDFs on disk. Use a fresh, disposable schema.
const {randomUUID,randomBytes}=require('node:crypto');
const {readFileSync,writeFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const {createInterface}=require('node:readline');
const ts=require('typescript');

async function run(){
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  const url=new URL(process.env.DATABASE_URL);
  assert.equal(url.host,'127.0.0.1:3306');
  assert.equal(url.pathname,'/phase2_issue');
  assert.equal(url.username,'fixture');
  assert.equal(url.search,'');
  const {PrismaClient}=require('@prisma/client');
  const db=globalThis.prisma=new PrismaClient(require('../prisma/lab-driver.ts').labDriver());
  const {issueVoucherRequest}=require('../src/server/services/voucher-issue-request.ts');
  const {issueVoucherParts}=require('../../frontend/src/lib/voucher-issuance.ts');
  const {readVoucherFile}=require('../../frontend/src/lib/voucher-print-preview.ts');
  const {extractText}=await import('unpdf');
  const file=process.env.V24_BRIDGE_RECEIPT;
  const reopen=process.env.V24_BRIDGE_REOPEN==='yes';
  const saved=reopen?JSON.parse(readFileSync(file,'utf8')):null;
  const id=reopen?saved.id:'bridge'+randomBytes(5).toString('hex');
  assert.match(id,/^bridge[a-f0-9]{10}$/);
  const session={user:{id,username:id,role:'SUPER_ADMIN'}};
  const root='/api/hotspot/voucher/';
  function load(route){
    const source=readFileSync('src/app'+root+route+'/route.ts','utf8');
    const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    const handler={};
    new Function('exports','require',js)(handler,k=>k==='@/server/middleware/api-auth'
      ? {requirePermission:async()=>({authorized:true,userId:id,session})}:require(k));
    return handler.POST;
  }
  const scope=load('scope'),pdf=load('issue/pdf');
  const server=async(path,data)=>{
    const r=new Request('http://localhost'+path,{method:'POST',body:JSON.stringify(data)});
    const response=path===root+'scope'?await scope(r):
      path===root+'issue/part'?await issueVoucherRequest(r,session,true):
        path===root+'issue/pdf'?await pdf(r):null;
    if(!response?.ok)throw Error('Rejected '+path+' '+response?.status);
    return response;
  };
  const system={kind:'system',ids:[]};
  const count=()=>db.hotspotVoucher.count({where:{profileId:id}});
  const verify=async(res,batch)=>{
    const blob=await readVoucherFile(res.clone(),'pdf');
    const parsed=await extractText(new Uint8Array(await blob.arrayBuffer()));
    assert.equal(parsed.totalPages,1);
    const rows=await db.hotspotVoucher.findMany({where:{profileId:id,batchCode:batch}});
    assert.equal(rows.length,2);
    for(const row of rows)assert.ok(parsed.text.join(' ').includes(row.code));
  };
  try{
    const salesBefore=await db.transaction.count();
    const recover=async batchCode=>server(root+'issue/pdf',{action:'recover',batchCode});
    const webBatch=reopen?saved.mobileBatch:'BATCH-'+randomBytes(12).toString('hex');
    assert.match(webBatch,/^BATCH-[a-f0-9]{24}$/);
    const open=async batch=>verify(await server(root+'issue/pdf',{batchCode:batch,profileId:id,totalQuantity:2,templateId:id}),batch);
    let options;
    if(!reopen){
      await db.adminUser.create({data:{id,username:id,name:'Fixture',role:'SUPER_ADMIN',password:'disabled-fixture'}});
      const image=await require('sharp')({create:{width:60,height:30,channels:3,background:'#fefefa'}}).png().toBuffer();
      const item={id:'code',field:'username',text:'',x:5,y:7,width:50,height:12,color:'#103355',align:'center',fontPt:14,bold:true};
      const visualConfig={size:{width:60,height:30},fit:'fill',mode:'same',items:[item],a4:{columns:3,rows:7,gapMm:3,marginMm:6}};
      await db.voucherTemplate.create({data:{id,name:id,htmlTemplate:'fixture',visualConfig,backgroundImage:'data:image/png;base64,'+image.toString('base64')}});
      await db.hotspotProfile.create({data:{id,name:id,costPrice:150,sellingPrice:200,resellerFee:50,speed:'1M/2M',
        validityUnit:'DAYS',validityValue:7,voucherTemplateId:id}});
      const checked=await (await server(root+'scope',system)).json();

      options={profileId:id,routerId:'',agentId:'',prefix:'',codeLength:10,voucherType:'same',codeType:'numeric',
        scopeIntent:{...system,confirmSystem:true},scopeDigest:checked.digest,allRadius:true,extraRouterIds:[]};
      await issueVoucherParts({operatorId:id,batchCode:webBatch,confirmed:0,totalQuantity:2,options},
        async data=>(await server(root+'issue/part',data)).json(),receipt=>assert.equal(receipt.confirmed,2));
      await open(webBatch);
      await assert.rejects(recover('APP-1234567890-0'));
      await assert.rejects(recover('BATCH-'+randomBytes(12).toString('hex')));
    }
    let mobileBatch=reopen?saved.webBatch:undefined,delivered=false,recovered=false;
    async function call(path,data){
      if(path===root+'issue/pdf'){
        assert.equal(data.batchCode,webBatch);
        if(data.action==='recover'){
          const response=await recover(webBatch);
          assert.deepEqual(await response.clone().json(),{
            batchCode:webBatch,profileId:id,totalQuantity:2,pages:1,reprint:true,
          });
          recovered=true;
          return response;
        }
        assert.equal(data.reprint,true);
        const response=await server(path,data);
        await verify(response,webBatch);
        delivered=true;
        return response;
      }
      if(path===root+'issue/part'){
        assert.ok(!data.batchCode&&data.issueKey&&data.profileId===id);
        const receipt=await server(path,data);
        const {batchCode}=await receipt.clone().json();
        assert.match(batchCode,/^BATCH-[a-f0-9]{24}$/);
        assert.notEqual(batchCode,webBatch);
        mobileBatch=batchCode;
        await open(batchCode);
        return receipt;
      }
      assert.equal(path,root+'scope');
      return server(path,data);
    }
    if(process.argv.includes('--self-test')){
      if(!reopen)await call(root+'issue/part',{...options,part:1,issueKey:randomUUID(),quantity:2,totalQuantity:2});
      await call(root+'issue/pdf',{batchCode:webBatch,action:'recover'});
      await call(root+'issue/pdf',{batchCode:webBatch,profileId:id,totalQuantity:2,templateId:'@original',reprint:true});
    }else{
      const write=data=>process.stdout.write('LAB:'+JSON.stringify(data)+'\n');
      write({id,webBatch});
      const lines=createInterface({input:process.stdin});
      for await(const line of lines){
        if(line==='done')break;
        const {path,data}=JSON.parse(line);
        const res=await call(path,data);
        write({status:res.status,headers:Object.fromEntries(res.headers),bytes:Buffer.from(await res.arrayBuffer()).toString('base64')});
      }
    }
    assert.ok(mobileBatch&&delivered&&recovered);
    assert.equal(await count(),4);
    for(const [batchCode,printCount] of [[mobileBatch,reopen?2:1],[webBatch,2]]){
      const batch=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
      assert.equal(batch.issued,2);
      assert.equal(batch.printCount,printCount);
      assert.ok(batch.printDesignId);
    }
    assert.equal(await db.transaction.count(),salesBefore);
    if(!reopen && file){
      // Only opaque references. The new process must recover the template,
      // scope and intact stock from the authenticated database lookup.
      writeFileSync(file,JSON.stringify({id,mobileBatch,webBatch}),{flag:'wx',mode:0o600});
    }
    const first=await db.hotspotVoucher.findFirstOrThrow({where:{batchCode:webBatch}});
    await db.hotspotVoucher.update({where:{id:first.id},data:{pausedAt:new Date()}});
    await assert.rejects(recover(webBatch));
    assert.equal(await count(),4);
  }finally{await db.$disconnect();}
}
run().then(()=>{process.exitCode=0;},error=>{
  const at=String(error.stack).match(/cross-client-pdf\.lab\.cjs:\d+/);
  console.error('Cross-client fixture stopped at',at?.[0]??'setup',error.name);
  process.exitCode=1;
});
