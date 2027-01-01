// Run via transfer.py after the disposable remediation fixture. No external clients.
const load = require('node:module').createRequire(process.cwd()+'/tests/remediation.lab.cjs');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const url=new URL(process.env.DATABASE_URL);
assert.equal(url.host,'127.0.0.1:33953');
assert.equal(url.pathname,'/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
process.env.NETWORK_MANAGER_ENABLED='true';
process.env.NEXTAUTH_SECRET=randomUUID();
process.env.REDIS_URL='redis://127.0.0.1:1';
const {prisma:db}=load('../src/server/db/client.ts');
const {administer}=load('../src/server/owners/directory.ts');
const {authority,newSession}=load('../src/server/owners/authority.ts');
const {NextRequest}=load('next/server');
const {POST}=load('../src/app/api/network-manager/route.ts');
const {loginPolicy}=load('../src/server/services/radius/login-policy.ts');
const admin=x=>administer('root',x);
const rule=(operation,...routers)=>({operation,routers,networks:[],all:routers.length===0});
async function staff(organizationId,username,grants){
 const member=await admin({action:'save',organizationId,person:{username,name:username,password:randomUUID()},
  policy:{startsAt:'2020-01-01T00:00:00.000Z',endsAt:null,active:true,app:true,web:false,grants},futureConfirmed:true});
 return db.$transaction(tx=>newSession(tx,member.userId,member.id,'app'));
}
async function call(token,action,data,expected=200){
 const response=await POST(new NextRequest('https://lab.invalid/api/network-manager',{
  method:'POST',headers:{'X-HR-Channel':'app',authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:JSON.stringify({action,data})}));
 assert.equal(response.status,expected);
 return response.json();
}
async function add(n,organizationId){
 const id='r'+n,ip='192.0.2.'+n;
 await db.router.create({data:{id,name:id,shortname:id,nasname:ip,ipAddress:ip,secret:randomUUID(),authMode:'radius'}});
 await admin({action:'network',name:'Site '+n,organizationId,routerIds:[id],confirm:true});
}
async function test(){
 const a=(await db.radiusNetwork.findUniqueOrThrow({where:{id:'legacy'}})).organizationId;
 const b=(await admin({action:'createOrg',name:'Company B'})).id;
 const old=await staff(a,'mixed',[rule('routers'),rule('finance.receipts','r1','r2'),rule('presence','r2')]);
 const issuer=await staff(a,'issueronly',[rule('vouchers.issue','r2')]);
 const input={intent:{kind:'routers',ids:['r2']},total:1,profileId:'plan'};
 const preview=await call(issuer,'preview',input);
 const batchCode='BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
 const receipt=await call(issuer,'issue',{...input,part:1,digest:preview.digest,batchCode});
 const issued=await db.hotspotVoucher.findFirstOrThrow({where:{batchCode}});
 assert.equal(receipt.issued,1);
 assert.ok(!JSON.stringify(receipt).includes(issued.code));
 await call(issuer,'pdf',{batchCode,reprint:false},403);
 await call(issuer,'stock',{batchCode,page:1},403);
 console.log('PASS R21 issue-only HTTP preview and issuance, one voucher, no code, no stock or PDF');
 const grants=async()=> (await authority(db,{token:old,channel:'app'})).rights;
 assert.equal((await grants()).get('routers').length,3);
 await add(5,a);
 await db.sessionObservation.create({data:{kind:'acct-stop',readAt:new Date(),routerId:'r5'}});
 assert.equal((await grants()).get('routers').length,4);
 assert.deepEqual((await grants()).get('presence'),['r2']);
 assert.equal((await loginPolicy(db,issued.code,'192.0.2.5')).kind,'deny');
 console.log('PASS R38 dynamic sites 3 to 4, fixed presence 1, previous voucher denied on fourth router');
 await add(6,b);
 await add(7,b);
 let next=await staff(b,'receiptsb',[rule('finance.receipts'),rule('presence')]);
 const read=t=>call(t,'read',{month:'2026-01'});
 const initial=(await read(next)).values;
 assert.equal(initial.presence.waiting,2);
 assert.equal(initial.presence.state,'waiting');
 assert.equal(initial.presence.linked,0);
 assert.equal(initial.presence.hotspot.accounts,null);
 assert.equal(initial.presence.pppoe.sessions,null);
 console.log('PASS R37 all waiting, no linked networks, both services null in HTTP payload');
 await db.pppoeUser.update({where:{id:'u'},data:{routerId:'r6'}});
 assert.equal((await read(next)).values['finance.receipts'].amount,'0');
 assert.equal((await read(old)).values['finance.receipts'].amount,'1500');
 await call(next,'read',{month:'2026-01',routerId:'r1'},403);
 const at=new Date('2026-01-03T12:00:00Z');
 await db.invoice.create({data:{id:'new',invoiceNumber:'new',userId:'u',amount:70,dueDate:at}});
 await db.payment.create({data:{id:'new',invoiceId:'new',method:'cash',amount:70,status:'paid',paidAt:at}});
 assert.equal((await read(next)).values['finance.receipts'].amount,'70');
 assert.equal((await read(old)).values['finance.receipts'].amount,'1500');
 console.log('PASS R18 prior receipts 1500 retained by A, B saw 0 then 70, foreign filter rejected');
 // Transfer only through the authenticated administrator command on this disposable fixture.
 const previous=await db.radiusMember.findUniqueOrThrow({where:{routerId:'r6'}});
 const target=await db.radiusMember.findUniqueOrThrow({where:{routerId:'r5'}});
 const origin=()=>db.managementOrigin.findUniqueOrThrow({where:{kind_recordId:{kind:'receipt',recordId:'new'}}});
 const captured=await origin();
 assert.equal(captured.organizationId,b);
 assert.equal(captured.networkId,previous.networkId);
 let onlyA=await staff(a,'ownera',[rule('finance.receipts'),rule('reports.csv')]);
 await call(onlyA,'read',{routerId:'r6',month:'2026-01'},403);
 const authorize=async token=>(await authority(db,{channel:'app',token})).member;
 const credentials=await Promise.all([next,onlyA].map(authorize));
 async function renew(m){return db.$transaction(tx=>newSession(tx,m.userId,m.id,'app'))}
 const request={action:'transfer',organizationId:b,sourceNetworkId:previous.networkId,
   targetNetworkId:target.networkId,routerIds:['r6'],reason:'approved laboratory relocation'};
 await assert.rejects(admin({...request,routerIds:['r6','r2']}));
 await assert.rejects(admin({...request,organizationId:a}));
 await assert.rejects(administer(credentials[0].userId,request));
 await call(next,'transfer',request,400);
 const plan=await admin(request);
 assert.equal(plan.subscribers,1);
 const finalize={...request,approval:{previewId:plan.previewId,confirm:true}};
 await assert.rejects(admin({...finalize,reason:'changed after preview'}));
 const fixed=await staff(b,'fixedbefore',[rule('routers','r6')]);
 const fixedMember=await authorize(fixed);
 await assert.rejects(admin(finalize));
 assert.equal((await db.radiusMember.findUniqueOrThrow({where:{routerId:'r6'}})).networkId,previous.networkId);
 const preview2=await admin(request);
 const accepted={...finalize,approval:{previewId:preview2.previewId,confirm:true}};
 const results=await Promise.allSettled([admin(accepted),admin(accepted)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 await assert.rejects(admin(accepted));
 for(const t of [onlyA,next,fixed])await call(t,'read',{},403);
 next=await renew(credentials[0]); onlyA=await renew(credentials[1]);
 assert.equal((await read(await renew(fixedMember))).info.routers.length,0);
 const events=await db.managementEvent.findMany({where:{action:{in:['ROUTER_TRANSFER_OUT','ROUTER_TRANSFER_IN']}}});
 assert.equal(events.length,2);
 assert.deepEqual(events.map(e=>e.organizationId).sort(),[a,b].sort());
 console.log('PASS T14 two concurrent requests, exactly one transfer, two audits, old credentials revoked and static rule removed');
 assert.deepEqual(await origin(),captured);
 const totalsA=async()=> (await call(onlyA,'read',{routerId:'r6',month:'2026-01'})).values['finance.receipts'].amount;
 assert.equal(await totalsA(),'0');
 await call(next,'read',{routerId:'r6'},403);
 await db.invoice.create({data:{id:'after-router',invoiceNumber:'after-router',userId:'u',amount:30,dueDate:at}});
 await db.payment.create({data:{id:'after-router',invoiceId:'after-router',method:'cash',amount:30,status:'paid',paidAt:at}});
 assert.equal(await totalsA(),'30');
 assert.deepEqual(await origin(),captured);
 assert.equal((await read(next)).values['finance.receipts'].amount,'0');
 const auditor=await staff(b,'auditor',[{operation:'finance.history',routers:[],networks:[previous.networkId],all:false}]);
 const history=await read(auditor);
 assert.deepEqual(Object.keys(history.values),['finance.history']);
 assert.equal(history.info.routers.length,0);
 assert.equal(history.values['finance.history'].sites[0].receipts,'70');
 assert.equal((await read(next)).values['finance.history'],undefined);
 await call(auditor,'read',{networkId:target.networkId},403);
 await call(auditor,'read',{routerId:'r6'},403);
 console.log('PASS T23 transferred NAS, explicit history only 70 for B without live access, A saw 0 then 30, old filter denied');
 const outsider=await staff(b,'differentowner',[rule('vouchers.view'),rule('vouchers.batch_history'),
   rule('vouchers.print'),rule('vouchers.codes'),rule('vouchers.qr')]);
 assert.equal((await call(outsider,'batches',{page:1})).batches.length,0);
 for(const [action,data] of [['pdf',{batchCode,reprint:false}],['stock',{batchCode,page:1}],
    ['export',{month:'2026-01',routerId:'r2'}],['read',{routerId:'r2'}]]){
   const failure=await call(outsider,action,data,403);
   assert.deepEqual(Object.keys(failure),['error']);
   assert.ok(!JSON.stringify(failure).includes(issued.code));
 }
 console.log('PASS T11 V03 foreign batch and site, empty history, stock/PDF/CSV/filter refused with no payload');
}
test().catch(e=>{console.error(e.name,e.code,e.stack.split('\n').filter(l=>l.includes('transfer.cjs')).join(' '));process.exitCode=1})
.finally(async()=>{await db.$disconnect();await load('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore()});
