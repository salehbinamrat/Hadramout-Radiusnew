// Run only via scripts/central-failover.lab.sh with LAB_SCENARIO=removal.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
assert.equal(process.env.NODE_ENV,'test');
const {prisma:db} = require('../src/server/db/client.ts');
const {buildOperatorScope} = require('../src/server/auth/tenant-scope.ts');
const {listVouchers} = require('../src/server/services/hotspot.service.ts');
const {voucherRemoval} = require('../src/server/services/voucher-removal.ts');
const {codeDigest} = require('../src/server/services/voucher-issue.ts');
const {loginPolicy} = require('../src/server/services/radius/login-policy.ts');
const {changeVoucherAccess} = require('../src/server/services/voucher-access.ts');
const {readVoucherBalance} = require('../src/server/services/radius/voucher-balance.ts');
const ip='192.0.2.35';
// Compare the three list modules on the same driver, schema and fixtures.
function inventoryBaseline(ref) {
  const ts=require('typescript'), {createRequire}=require('node:module');

  function load(file,overrides={}) {
    const source=require('node:child_process').execFileSync('git',['show',ref+':backend/src/'+file],{encoding:'utf8'});
    const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    const get=createRequire(require('node:path').join(__dirname,'../src/',file));
    const exports={};
    Function('exports','require',js)(exports,name=>overrides[name]??get(name));
    return exports;
  }
  const rows=load('lib/voucher-list-row.ts');
  const filters=load('server/services/voucher-list-filters.ts',{'@/lib/voucher-list-row':rows});
  const old=load('server/services/hotspot.service.ts',{'@/server/services/voucher-list-filters':filters});
  return old;
}
async function compare(admin,current){
  const old=inventoryBaseline('013925a9af84ba382a09c82d35008035d280a904');
  const runs={before:[],after:[],originalLarge:[],large:[]};
  for(let i=0;i<34;i++){
    for(const key of (i%2?['before','after','originalLarge','large']:['large','originalLarge','after','before'])){
      const limit=key==='large'||key==='originalLarge'?1000:500;
      const t=performance.now();
      const result=await (key==='before'||key==='originalLarge'?old.listVouchers:current)({operatorScope:admin,page:1,limit});
      const elapsed=performance.now()-t;
      assert.equal(result.total,9950);assert.equal(result.vouchers.length,limit);
      if(i>=4)runs[key].push(+elapsed.toFixed(2));
    }
  }
  console.log('BENCH',JSON.stringify(runs));
}
async function main(){
  const admin=buildOperatorScope(await db.adminUser.create({data:{id:'root',username:'root',name:'test',role:'SUPER_ADMIN',password:randomUUID()}}));
  await db.router.create({data:{id:'r',name:'اختبار',shortname:'r',ipAddress:ip,nasname:ip,secret:randomUUID(),authMode:'radius'}});
  await db.radiusNetwork.create({data:{id:'n',name:'غيل بن يمين',createdBy:'root',ownerId:'root',members:{create:{routerId:'r',assignedBy:'root'}}}});
  await db.hotspotProfile.create({data:{id:'p',name:'Lab',sellingPrice:10,costPrice:4,speed:'2M/2M',validityValue:1,validityUnit:'DAYS',sharedUsers:1,usageQuota:1048576000n}});
  const start=new Date(Date.now()-60_000);
  const card=i=>({id:'v'+i,code:'sim'+i,profileId:'p',routerId:'r',batchCode:i<500?'a':'b',
    status:i<37?'EXPIRED':i<47?'ACTIVE':'WAITING',createdAt:new Date(+start-30000),
    firstLoginAt:i<47?start:null,snapshotSellingPrice:10});
  for(let i=0;i<9950;i+=500)await db.hotspotVoucher.createMany({data:Array.from({length:Math.min(500,9950-i)},(_,j)=>card(i+j))});
  const session=i=>({username:card(i).code,nasipaddress:ip,acctsessionid:'s'+i,acctuniqueid:'u'+i,acctstarttime:start,
    acctsessiontime:150,acctinputoctets:150n,acctoutputoctets:0n,calledstationid:'',callingstationid:'',acctterminatecause:'',framedipaddress:'',
    acctstoptime:i<37?new Date():null});
  await db.radacct.createMany({data:Array.from({length:47},(_,i)=>session(i))});
  await db.radacctUsageArchive.create({data:{username:card(500).code,archivedInputBytes:123n,archivedTotalBytes:123n,archivedSessionsCount:1}});
  await db.transactionCategory.create({data:{id:'lab',name:'lab',type:'INCOME'}});
  await db.transaction.createMany({data:[...Array.from({length:37},(_,i)=>i),501].map(i=>({id:'l'+i,categoryId:'lab',type:'INCOME',amount:10,description:'test',reference:'VOUCHER-'+card(i).code}))});
  await db.transaction.create({data:{id:'fee',categoryId:'lab',type:'EXPENSE',amount:2,description:'commission',reference:'COMMISSION-'+card(502).code}});
  const list=(q)=>listVouchers({operatorScope:admin,limit:1000,...q});
  if(process.env.VOUCHER_BENCHMARK==='yes')await compare(admin,listVouchers);
  const {Prisma}=require('@prisma/client');
  const {resolveVoucherFilters,voucherRows}=require('../src/server/services/voucher-list-filters.ts');
  for(const status of [null,'EXPIRED']){
    const inspect={$queryRaw:async(parts,...args)=>{
      const plan=await db.$queryRaw`EXPLAIN ${Prisma.sql(parts,...args)}`;
      assert.ok(plan.length);
      console.log('PLAN',status||'all',JSON.stringify(plan.map(({table,type,key,rows,Extra})=>
        ({table,type,key,rows:String(rows),Extra}))));
      return [];
    }};
    await voucherRows(inspect,resolveVoucherFilters({operatorScope:admin,status}),1000,0);
  }
  const page=await list({limit:500,batchCode:'a'});
  assert.equal(page.vouchers.length,500);
  assert.equal(page.vouchers.filter(x=>x.status==='WAITING').length,453);
  for(const limit of [50,100,200,500,1000]){
    const data=await list({page:1,limit});
    assert.equal(data.vouchers.length,limit);
  }
  const seen=new Set();
  for(let page=1;page<=10;page++){
    const data=await list({page});
    for(const row of data.vouchers){
      assert.ok(!seen.has(row.id));
      seen.add(row.id);
    }
  }
  assert.equal(seen.size,9950);
  console.log('PASS A01-A11 five page sizes and 9950 identical creation timestamps, no missing or repeated identifiers');
  const times=[];
  for(let n=0;n<12;n++){
    const t=performance.now();
    const data=await list({page:n%2?10:1});
    if(n>1)times.push(Math.round(performance.now()-t));
    assert.equal(data.total,9950);assert.equal(data.totalPages,10);
    assert.equal(data.vouchers.length,n%2?950:1000);
  }
  console.log('PASS 01/02 500/453 and 9950/1000/950, alternating pages ms',times.join(','));
  const execute=(data)=>voucherRemoval(db,{admin},data);
  const preview=(data)=>execute({...data,action:'preview'});
  const confirm=(data,p)=>execute({...data,action:'confirm',token:p.token});
  const selected=(...nums)=>({scope:'selected',filters:{},ids:nums.map(i=>card(i).id)});
  const stock=async()=>({
    ledger:await db.transaction.aggregate({_sum:{amount:true},_count:true}),
    sessions:await db.radacct.aggregate({_sum:{acctinputoctets:true,acctsessiontime:true},_count:true}),
    sales:await db.hotspotVoucher.aggregate({where:{firstLoginAt:{not:null}},_sum:{snapshotSellingPrice:true},_count:true}),
    commissions:await db.transaction.aggregate({where:{type:'EXPENSE'},_sum:{amount:true}}),
    archived:await db.radacctUsageArchive.aggregate({_sum:{archivedTotalBytes:true}}),
  });
  const before=await stock();
  const expired={scope:'expired',filters:{networkId:'n',profileId:'p',routerId:'r',batchCode:'a',search:'sim'}};
  // Supply a session at the NextAuth boundary only. Keep live middleware, route
  // guards, scopes, balance queries, preview and transaction on the real DB.
  let identity=null;
  for(const [file,exports] of [['next-auth',{getServerSession:async()=>identity}],
    ['../src/server/auth/config.ts',{authOptions:{}}]]) {
    const name=require.resolve(file);
    require.cache[name]={id:name,filename:name,loaded:true,exports};
  }
  const api=require('../src/app/api/hotspot/voucher/route.ts');
  const detail=require('../src/app/api/hotspot/voucher/[id]/route.ts');
  const remove=require('../src/app/api/hotspot/voucher/removal/route.ts');
  const route=data=>remove.POST(new Request('http://localhost/api/hotspot/voucher/removal',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}));
  const query={...selected(9504),action:'preview'};
  assert.equal((await route(query)).status,401);
  identity={user:{id:'root',role:'SUPER_ADMIN'}};
  assert.equal((await api.DELETE()).status,409);
  const plan=await route(query);
  assert.equal(plan.status,200);
  const submit={...query,action:'confirm',token:(await plan.json()).token};
  await db.adminUser.update({where:{id:'root'},data:{isActive:false}});
  assert.equal((await route(submit)).status,403);
  await db.adminUser.update({where:{id:'root'},data:{isActive:true}});
  assert.equal((await route({...submit,token:'0'.repeat(64)})).status,409);
  console.log('PASS live route middleware 401 anonymous, 403 disabled, 409 legacy DELETE and unknown confirmation');
  // Use the actual catalogue sync. A custom list permission must never grant balances.
  await require('../src/server/services/permission-sync.service.ts').syncPermissions();
  const viewer=await db.adminUser.create({data:{id:'reader',name:'Reader',username:'reader',
    role:'VIEWER',password:randomUUID(),collectorRouterIds:['r']}});
  const permission = key=>db.permission.findUniqueOrThrow({where:{key}});
  const view=await permission('vouchers.view'), readBalance=await permission('vouchers.balance.view');
  assert.equal(await db.rolePermission.count({where:{permissionId:readBalance.id,role:{not:'SUPER_ADMIN'}}}),0);
  await db.userPermission.create({data:{userId:viewer.id,permissionId:view.id}});
  identity={user:{id:viewer.id,role:'VIEWER'}};
  const inspectBalance=()=>detail.GET(new Request('http://localhost'),{params:Promise.resolve({id:'v37'})});
  assert.equal((await inspectBalance()).status,403);
  const added=await db.userPermission.create({data:{userId:viewer.id,permissionId:readBalance.id}});
  assert.equal((await inspectBalance()).status,200);
  await db.userPermission.delete({where:{id:added.id}});
  assert.equal((await inspectBalance()).status,403);
  identity={user:{id:'root',role:'SUPER_ADMIN'}};
  console.log('PASS C30 traditional voucher list reader 403, explicit balance grant 200, revoked 403, no role grants');
  if(process.env.VOUCHER_TEST_SHOTS) {
    async function read(response){
      const result=await response;
      assert.equal(result.status,200);
      return result.json();
    }
    await require('../../frontend/scripts/voucher-removal-browser.cjs')({
      list:q=>read(api.GET(new Request('http://localhost/api/hotspot/voucher?'+new URLSearchParams(q)))),
      execute:data=>read(route(data)),
      balance:async id=>(await read(detail.GET(new Request('http://localhost'),{params:Promise.resolve({id})}))).balance,
    });
  }
  const expiredLedger = () => db.transaction.findMany({
    where:{reference:{in:Array.from({length:37},(_,i)=>'VOUCHER-'+card(i).code)}},
    orderBy:{id:'asc'},
  });
  const financialRows=await expiredLedger();
  assert.equal(financialRows.length,37);
  assert.equal(new Set(financialRows.map(row=>row.reference)).size,37);
  const p=await preview(expired);
  assert.equal(p.hard,0); assert.equal(p.retired,37);
  assert.equal((await confirm(expired,p)).remaining,0);
  assert.equal((await list({status:'EXPIRED'})).total,0);
  assert.deepEqual(await expiredLedger(),financialRows);
  const audit=await db.activityLog.findMany({where:{module:'voucher',userId:'root',
    action:{in:['VOUCHER_REMOVAL_PREVIEW','VOUCHER_REMOVED']}}});
  const receipt=audit.find(row=>row.action==='VOUCHER_REMOVED' && JSON.parse(row.metadata).target===37);
  assert.ok(receipt);
  const meta=JSON.parse(receipt.metadata);
  assert.deepEqual([meta.target,meta.hard,meta.retired,meta.pending],[37,0,37,0]);
  assert.deepEqual(meta.networks,['n']);
  assert.deepEqual(meta.routerIds,['r']);
  assert.ok(audit.some(row=>row.action==='VOUCHER_REMOVAL_PREVIEW' &&
    JSON.parse(row.metadata).snapshot===meta.snapshot));
  assert.ok(!JSON.stringify(audit).includes(p.token));
  assert.ok(!JSON.stringify(audit).includes(card(0).code));
  console.log('PASS A24 A48 37 distinct income records unchanged, linked preview and confirmation, scoped audit without token or card');
  assert.deepEqual(await stock(),before);
  assert.equal((await loginPolicy(db,card(0).code,ip)).kind,'deny');
  await assert.rejects(changeVoucherAccess(admin,{id:'v0',revision:1,action:'resume',reason:'test'}));
  await assert.rejects(db.hotspotVoucher.update({where:{id:'v0'},data:{pausedAt:null,retiredAt:null}}));
  await assert.rejects(db.hotspotVoucher.delete({where:{id:'v0'}}));
  console.log('PASS 04/27 37/0/37/0 preserved',JSON.stringify(before,(_,v)=>typeof v==='bigint'?String(v):v));
  await assert.rejects(preview(expired));
  await assert.rejects(preview({scope:'batch',filters:{batchCode:'b'}}),/2000/);
  await assert.rejects(preview(selected(...Array.from({length:1001},(_,i)=>i))),/1000/);
  const mixed=selected(500,501,502,503);
  const pm=await preview(mixed);
  assert.equal(pm.hard,1);assert.equal(pm.retired,3);
  await db.$executeRawUnsafe("CREATE TRIGGER simulate_write_failure BEFORE INSERT ON voucher_retirements FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='lab'");
  await assert.rejects(confirm(mixed,pm));
  assert.equal(await db.hotspotVoucher.count({where:{id:{in:mixed.ids},retiredAt:null}}),4);
  await db.$executeRawUnsafe('DROP TRIGGER simulate_write_failure');
  const results=await Promise.allSettled([confirm(mixed,pm),confirm(mixed,pm)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  await assert.rejects(confirm(mixed,pm));
  assert.ok(await db.voucherCodeHistory.findUnique({where:{digest:codeDigest(card(503).code)}}));
  const {excludeOccupiedCodes,claimCodes}=require('../src/server/services/voucher-issue.ts');
  const removedCode=card(503).code;
  const choices=new Map([[removedCode,removedCode.toUpperCase()]]);
  await db.$transaction(tx=>excludeOccupiedCodes(tx,choices,[removedCode.toUpperCase()],'lab-'));
  assert.equal(choices.size,0);
  await assert.rejects(db.$transaction(tx=>claimCodes(tx,[removedCode])),{code:'P2002'});
  assert.equal(await db.hotspotVoucher.count({where:{code:removedCode}}),0);
  console.log('PASS A34 deleted code excluded case-insensitively and unique claim refused');
  const swap=selected(9501,9502);
  await db.voucherRadiusGrant.create({data:{voucherId:'v9501',ownerId:'root',routerId:'r'}});
  const allocation=await preview(swap);
  await db.voucherRadiusGrant.updateMany({where:{voucherId:'v9501'},data:{voucherId:'v9502'}});
  await assert.rejects(confirm(swap,allocation));
  const alias=card(9503).code;
  await db.pppoeUser.create({data:{id:'alias',username:alias,name:'test',phone:'test',password:randomUUID(),routerId:'r'}});
  await db.radcheck.create({data:{username:alias,attribute:'Auth-Type',op:':=',value:'Accept'}});
  const collision=selected(9503);
  const held=await confirm(collision,await preview(collision));
  assert.equal(held.hard,0);
  assert.equal(held.retired,1);
  assert.equal(await db.radcheck.count({where:{username:alias}}),1);
  assert.equal(await db.radcheck.count({where:{username:alias,value:'Accept'}}),1);
  assert.equal(await db.pppoeUser.count({where:{username:alias}}),1);
  console.log('PASS grant change without changing union invalidates preview, PPPoE collision retained auth');
  const changed=selected(505);
  const pc=await preview(changed);
  await db.hotspotVoucher.update({where:{id:'v505'},data:{status:'SOLD'}});
  await assert.rejects(confirm(changed,pc));
  const revoked=await preview(changed);
  await db.adminUser.update({where:{id:'root'},data:{isActive:false}});
  await assert.rejects(confirm(changed,revoked));
  await db.adminUser.update({where:{id:'root'},data:{isActive:true}});
  await db.voucherRemovalPreview.updateMany({data:{expiresAt:new Date(0)}});
  await assert.rejects(confirm(changed,revoked));
  console.log('PASS 05/06/07/12/13/14/15/26 ledger, commission, archive, rollback, concurrency, drift, expiry, role');
  await db.hotspotVoucher.update({where:{id:'v510'},data:{agentPrintedAt:start}});
  await db.hotspotVoucher.update({where:{id:'v511'},data:{pausedAt:start}});
  await db.radpostauth.create({data:{username:card(512).code,pass:'',reply:'Access-Reject'}});
  const {protectOutput,purgeAttempts}=require('../src/server/services/voucher-protection.ts');
  const {retryRetiredVouchers}=require('../src/server/services/voucher-access.ts');
  const printed=await db.hotspotVoucher.findUniqueOrThrow({where:{id:'v513'}});
  const oldPlan=await preview(selected(513));
  await db.$transaction(tx=>protectOutput(tx,[printed]));
  await assert.rejects(confirm(selected(513),oldPlan));
  assert.equal((await preview(selected(513))).retired,1);
  await db.radiusAttempt.create({data:{id:'e'.repeat(32),voucherId:'v514',routerId:'r',sourceIp:ip,
    createdAt:new Date(Date.now()-172800000),outcome:'REJECT'}});
  await db.$transaction(purgeAttempts);
  assert.equal(await db.radiusAttempt.count(),0);
  assert.equal((await preview(selected(514))).retired,1);
  const many=selected(...Array.from({length:1004},(_,i)=>i+37).filter(i=>i<500||i>503));
  const t=performance.now();
  const pmany=await preview(many);
  const t2=performance.now();
  assert.equal(pmany.active,10); assert.equal(pmany.retired,16);
  const result=await confirm(many,pmany);
  assert.equal(result.pending,10);assert.equal(result.target,1000);
  console.log('PASS 03/11 1000 mixed preview/commit ms',Math.round(t2-t),Math.round(performance.now()-t2));
  assert.deepEqual(await stock(),before);
  assert.equal(await db.radacct.count({where:{acctstoptime:null}}),10);
  assert.equal(await db.hotspotVoucher.count({where:{retirementRetryAt:{not:null}}}),10);
  await assert.rejects(db.$transaction(tx=>protectOutput(tx,[printed])));
  await db.router.update({where:{id:'r'},data:{isActive:false}});
  await Promise.all([retryRetiredVouchers(),retryRetiredVouchers()]);
  const {observeRetirement,retirementDashboard,advanceRetirement}=require('../src/server/services/retirement-queue.ts');
  const task=id=>db.externalTask.findFirstOrThrow({where:{entityType:'retired_voucher',entityId:id}});
  assert.equal(await db.externalTask.count({where:{entityType:'retired_voucher',retryCount:1}}),10);
  assert.equal((await task('v37')).status,'DC_RETRY');
  await assert.rejects(retirementDashboard({...admin,role:'ADMIN'}),{code:'FORBIDDEN'});
  const due=async id=>{
    const at=new Date(Date.now()-1000);
    await db.hotspotVoucher.update({where:{id},data:{retirementRetryAt:at}});
    return at;
  };
  const at=await due('v39');
  assert.equal(await db.$transaction(tx=>advanceRetirement(tx,'v39','claim',at)),true);
  assert.equal(await db.$transaction(tx=>advanceRetirement(tx,'v39','claim',at)),false);
  assert.equal((await task('v39')).status,'DC_CLAIMED');
  for(let i=0;i<3;i++) {
    await due('v39');
    await retryRetiredVouchers();
  }
  const review=await task('v39');
  assert.equal(review.retryCount,5);
  assert.equal(review.status,'DC_REVIEW');
  assert.equal(review.nextRetryAt,null);
  await observeRetirement('v39');
  assert.equal((await task('v39')).status,'DC_REVIEW');
  assert.equal((await retirementDashboard(admin)).tasks.length,10);
  await retirementDashboard(admin,review.id);
  await assert.rejects(retirementDashboard(admin,review.id),{code:'CONFLICT'});
  assert.equal((await task('v39')).status,'DC_PENDING');
  console.log('PASS D30-D34 two workers, abandoned claim, bounded retry to review, audited requeue');
  assert.equal(await db.radacct.count({where:{acctstoptime:null}}),10);
  assert.equal(await db.hotspotVoucher.count({where:{retirementRetryAt:{not:null}}}),10);
  console.log('PASS disconnected NAS simulated, pending queue, no invented accounting; protected output and attempts');
  await db.router.update({where:{id:'r'},data:{isActive:true}});
  const sent=[];
  const retry=(i,send)=>changeVoucherAccess(admin,{id:card(i).id,revision:1,action:'retry',reason:'test'},send);
  const ack=await retry(37,async request=>{sent.push(request.acctSessionId); return {success:true}});
  assert.equal(ack.disconnectState,'awaiting_stop');
  assert.equal((await task('v37')).status,'DC_WAIT_STOP');
  assert.equal(await db.radacct.count({where:{acctstoptime:null}}),10);
  const nak=await retry(38,async request=>{sent.push(request.acctSessionId);return {success:false,rejected:true}});
  assert.equal(nak.disconnectState,'pending');
  assert.deepEqual(sent,['s37','s38']);
  assert.equal(await db.radacct.count({where:{acctstoptime:null}}),10);
  console.log('PASS 08/09 simulated reconnected NAS, targeted ACK awaits Stop, NAK remains pending');
  await observeRetirement('v37');
  assert.notEqual((await task('v37')).status,'DC_CONFIRMED');
  for(let i=0;i<2;i++)await db.radacct.update({where:{acctuniqueid:'u37'},data:{acctinputoctets:180n,acctterminatecause:'Admin-Reset',acctstoptime:new Date()}});
  assert.equal((await db.radacct.aggregate({_sum:{acctinputoctets:true}}))._sum.acctinputoctets,47n*150n+30n);
  assert.equal(await readVoucherBalance(db,admin,'v37'),null);
  await db.radacct.update({where:{acctuniqueid:'u38'},data:{acctstoptime:new Date(),acctterminatecause:'Stale-Session-Cleanup'}});
  await observeRetirement('v38');
  assert.notEqual((await task('v38')).status,'DC_CONFIRMED');
  for(let i=0;i<4;i++) { await due('v38'); await retryRetiredVouchers(async()=>({success:false})); }
  assert.equal((await task('v38')).status,'DC_REVIEW');
  assert.equal((await task('v38')).nextRetryAt,null);
  await observeRetirement('v37');
  await observeRetirement('v37');
  assert.equal((await task('v37')).status,'DC_CONFIRMED');
  assert.equal((await task('v37')).nextRetryAt,null);
  console.log('PASS 10 SQL late stop 150 -> 180 twice, delta 30, no synthetic Stop');
  // The NAS session changed after withdrawal, before any network call.
  await db.radacct.update({where:{acctuniqueid:'u40'},data:{acctsessionid:'replacement'}});
  await due('v40');
  const dispatches=[];
  await retryRetiredVouchers(async r=>{dispatches.push(r.acctSessionId);return {success:true}});
  assert.ok(!dispatches.includes('replacement'));
  assert.equal((await task('v40')).lastError,'TARGET_CHANGED');
  assert.equal((await task('v40')).status,'DC_REVIEW');
  assert.equal((await task('v40')).nextRetryAt,null);
  console.log('PASS retirement changed session id held for review without dispatch');
  const batchCode='inventory-split';
  await db.hotspotVoucher.createMany({data:[
    {...card(11000),batchCode,status:'SOLD',soldAt:start},
    {...card(11001),batchCode,agentPrintedAt:start},
    {...card(11002),batchCode,status:'EXPIRED',firstLoginAt:start},
    {...card(11003),batchCode,pausedAt:start},
    {...card(11004),batchCode},
  ]});
  const batch={scope:'batch',filters:{batchCode}};
  const batchResult=await confirm(batch,await preview(batch));
  assert.deepEqual([batchResult.target,batchResult.hard,batchResult.retired,batchResult.remaining],[5,1,4,0]);
  await db.agent.createMany({data:['distribution','external'].map(id=>({id,name:id,phone:id}))});
  await db.hotspotVoucher.createMany({data:['distribution','external'].map((agentId,i)=>({
    ...card(12000+i),batchCode:'date',agentId,createdAt:new Date('2028-02-28T21:00:00Z'),
  }))});
  const date={scope:'filtered',filters:{createdOn:'2028-02-29',agentId:'distribution',routerId:'r',networkId:'n',profileId:'p',batchCode:'date',search:'sim12'}};
  for(const [filter,value] of Object.entries({...date.filters,status:'WAITING'})) {
    const denied={scope:'filtered',filters:{...date.filters,[filter]:filter==='createdOn'?'2028-02-28':
      filter==='status'?'EXPIRED':'no-match'}};
    await assert.rejects(preview(denied));
    assert.ok(value);
  }
  const dated=await confirm(date,await preview(date));
  assert.equal(dated.retired,1);
  assert.equal(dated.target,1);
  assert.equal(await db.hotspotVoucher.count({where:{batchCode:'date',agentId:'external',retiredAt:null}}),1);
  console.log('PASS A49 each filter independently restricts the intersection, only one eligible in Aden window');
  console.log('PASS 11 whole batch 5/1/4/0 including sold, printed, expired, paused and unused. Aden date and distributor filter excluded the other agent');
  const historic=selected(9520);
  const detailRow={...session(9520),radacctid:99999n,acctstoptime:new Date(),acctupdatetime:start};
  await db.radacctArchive.create({data:detailRow});
  const protectedPlan=await preview(historic);
  assert.equal(protectedPlan.hard,0,'B02 detailed history alone must block hard delete');
  assert.equal(protectedPlan.retired,1);
  assert.equal((await list({search:card(9520).code})).vouchers[0].available,false);
  const historicalBalance=await readVoucherBalance(db,admin,'v9520');
  assert.equal(historicalBalance.usedBytes,'150');
  await confirm(historic,protectedPlan);
  assert.equal(await db.radacctArchive.count({where:{username:detailRow.username}}),1);
  console.log('PASS B02 historical detail alone protects unmarked stock and survives retirement');
  assert.ok(historicalBalance.lastArchivedEvent);
  assert.equal(historicalBalance.lastReceipt,null);
  const evidenceCard=card(9521);
  const duplicate={...session(9521),acctstoptime:new Date()};
  const mirror=await db.radacct.create({data:duplicate});
  await db.radacctArchive.create({data:{...duplicate,radacctid:mirror.radacctid}});
  const balance=()=>readVoucherBalance(db,admin,evidenceCard.id);
  assert.equal((await balance()).usedBytes,'150');
  await db.radacctUsageArchive.create({data:{username:evidenceCard.code,archivedSessionsCount:1,
    archivedInputBytes:150n,archivedTotalBytes:150n,archivedSessionTime:150,lastArchivedRadacctId:mirror.radacctid}});
  assert.equal((await balance()).usedBytes,'150');
  await db.radacctUsageArchive.update({where:{username:evidenceCard.code},data:{archivedSessionsCount:2}});
  await assert.rejects(balance,/coverage requires review/);
  await db.radacctArchive.update({where:{radacctid:mirror.radacctid},data:{acctoutputoctets:null}});
  await assert.rejects(balance,/coverage requires review/);
  console.log('PASS B04-B09 one session counted once across three stores, incomplete or inconsistent evidence held for review');
  // Imported rows may be WAITING even after a transfer or settlement.
  const legacy=[9530,9531,9532,9533];
  await db.hotspotVoucher.update({where:{id:'v9530'},data:{pausedAt:new Date(),pauseFreeze:true,pauseRevision:1}});
  await db.voucherOrder.create({data:{id:'legacy-order',orderNumber:'synthetic',profileId:'p',
    totalAmount:10,customerName:'test',customerPhone:'fixture'}});
  await db.hotspotVoucher.update({where:{id:'v9531'},data:{orderId:'legacy-order'}});
  const transferId='transfer-'+require('node:crypto').createHash('sha256').update('v9532').digest('hex')+'-1';
  await db.activityLog.create({data:{id:transferId,userId:'root',username:'root',userRole:'SUPER_ADMIN',
    module:'voucher',action:'VOUCHER_STOCK_TRANSFER',description:'historical transfer'}});
  await db.hotspotVoucher.update({where:{id:'v9533'},data:{settledAt:new Date()}});
  const block=selected(...legacy);
  const keep=await preview(block);
  assert.deepEqual([keep.hard,keep.retired],[0,4]);
  await confirm(block,keep);
  assert.equal(await db.hotspotVoucher.count({where:{id:{in:block.ids},retiredAt:{not:null}}}),4);
  assert.equal(await db.voucherOrder.count({where:{id:'legacy-order',vouchers:{some:{id:'v9531'}}}}),1);
  assert.equal(await db.activityLog.count({where:{id:transferId}}),1);
  const race=selected(9534);
  const pre=await preview(race);
  assert.equal(pre.hard,1);
  await db.radacct.create({data:session(9534)});
  await assert.rejects(confirm(race,pre),{code:'CONFLICT'});
  assert.equal((await preview(race)).active,1);
  assert.equal(await db.hotspotVoucher.count({where:{id:'v9534',retiredAt:null}}),1);
  console.log('PASS A22 A29 A31 A32 A42 retained frozen, order, transfer and settlement, new session invalidates hard delete');
  const unmeasured=await readVoucherBalance(db,admin,'v9560');
  assert.deepEqual([unmeasured.usedBytes,unmeasured.remainingBytes,unmeasured.usedSeconds],[null,null,null]);
  await db.radacct.create({data:{...session(9560),acctinputoctets:0n,acctoutputoctets:0n,acctsessiontime:0}});
  const zero=await readVoucherBalance(db,admin,'v9560');
  assert.deepEqual([zero.usedBytes,zero.remainingBytes,zero.usedSeconds],['0','1048576000',0]);
  await db.radacct.create({data:{...session(9561),acctoutputoctets:null,acctsessiontime:null}});
  const partial=await readVoucherBalance(db,admin,'v9561');
  assert.deepEqual([partial.partialBytes,partial.remainingBytes,partial.partialTime,partial.usedSeconds],[true,null,true,null]);
  await db.hotspotProfile.create({data:{id:'unlimited',name:'unlimited',sellingPrice:10,costPrice:4,speed:'2M/2M',
    validityValue:1,validityUnit:'DAYS',sharedUsers:1,usageQuota:null,usageDuration:null}});
  await db.hotspotVoucher.update({where:{id:'v9562'},data:{profileId:'unlimited'}});
  await db.radacct.create({data:session(9562)});
  const unlimited=await readVoucherBalance(db,admin,'v9562');
  assert.deepEqual([unlimited.usedBytes,unlimited.limitBytes,unlimited.remainingBytes,unlimited.limitSeconds,
    unlimited.remainingSeconds],['150',null,null,null,null]);
  console.log('PASS B12 B13 B14 confirmed zero, absent, incomplete and unlimited counters are distinct');
  await db.radacctUsageArchive.create({data:{username:card(9560).code,archivedSessionsCount:1,
    archivedInputBytes:50n,archivedTotalBytes:50n,lastArchivedRadacctId:999999n}});
  await assert.rejects(readVoucherBalance(db,admin,'v9560'),/coverage requires review/);
  console.log('PASS summary-only high water overlaps live rows, review required');
  const {currentPrintStock,readPrintStock}=require('../src/server/services/voucher-print-stock.ts');
  const printable=card(9563);
  const output={codes:[printable.code],voucherIds:[printable.id],profileId:'p',batchCode:'b',networkId:'n'};
  assert.equal((await currentPrintStock(admin,'r',output.codes)).length,1);
  await readPrintStock(output,admin,'r');
  const preservePrint={...selected(9563),mode:'RETIRE_ONLY'};
  await confirm(preservePrint,await preview(preservePrint));
  await assert.rejects(currentPrintStock(admin,'r',output.codes),{code:'CONFLICT'});
  await assert.rejects(readPrintStock(output,admin,'r'),{code:'CONFLICT'});
  console.log('PASS E29 retired unused voucher denied at both print preparation and final revalidation');
  const tie='equal-1005';
  await db.hotspotVoucher.createMany({data:Array.from({length:1005},(_,i)=>({...card(20000+i),batchCode:tie}))});
  const tied=await Promise.all([list({page:1,batchCode:tie}),list({page:2,batchCode:tie})]);
  assert.deepEqual(tied.map(p=>p.vouchers.length),[1000,5]);
  assert.equal(new Set(tied.flatMap(p=>p.vouchers.map(v=>v.id))).size,1005);
  console.log('PASS A11 1005 equal timestamps, two disjoint pages');
  if(process.env.V24_RECOVERY==='yes') {
    await require('./retirement-recovery.lab.cjs')({card,session,preview,confirm,admin});
  }
  if(process.env.VOUCHER_SCALE==='yes'){
    // Additional opt-in cost samples use the same MariaDB instance. Leave all
    // accounting fixtures intact. Record server-side reads, not browser time.
    const status=async()=>Object.fromEntries((await db.$queryRawUnsafe(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_row_lock_waits','Innodb_row_lock_time','Slow_queries','Threads_connected','Max_used_connections','Innodb_buffer_pool_reads','Queries')"
    )).map(row=>[row.Variable_name, Number(row.Value)]));
    const baseline=process.env.VOUCHER_COMPARE==='yes'?inventoryBaseline('7fc99f05ede7aeb2f23cdc305352144afb9ed9a1'):null;
    let done=0;
    for(const count of [1000,10000,50000,100000]){
      while(done<count){
        const n=Math.min(500,count-done);
        await db.hotspotVoucher.createMany({data:Array.from({length:n},(_,i)=>({...card(100000+done+i),batchCode:'volume'}))});
        done+=n;
      }
      const before=await status();
      const cpu=process.cpuUsage(),times=[],prior=[];
      const delay=require('node:perf_hooks').monitorEventLoopDelay({resolution:10});
      delay.enable();
      let peakRss=0;
      for(let i=0;i<31;i++){
        for(const old of baseline?(i%2?[true,false]:[false,true]):[false]){
          const t=performance.now();
          const query={page:1,limit:1000,batchCode:'volume'};
          const got=await (old?baseline.listVouchers({operatorScope:admin,...query}):list(query));
          peakRss=Math.max(peakRss,process.memoryUsage().rss);
          if(i>0)(old?prior:times).push(+(performance.now()-t).toFixed(2));
          assert.equal(got.total,count);
          assert.equal(got.vouchers.length,1000);
        }
      }
      delay.disable();
      console.log('SCALE',JSON.stringify({count,times,prior,loop95ms:delay.percentile(95)/1e6,cpu:process.cpuUsage(cpu),peakRss,before,after:await status()}));
    }
  }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
