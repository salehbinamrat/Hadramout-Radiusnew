// Only invoked by the isolated removal fixture. No external transport.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const url=new URL(process.env.DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'33953');
assert.equal(url.pathname,'/phase_radsql');
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
assert.equal(process.env.NODE_ENV,'test');
const {prisma:db}=require('../src/server/db/client.ts');
const {advanceRetirement,retirementDashboard}=require('../src/server/services/retirement-queue.ts');
const {retryRetiredVouchers}=require('../src/server/services/voucher-access.ts');

const id = 'v40000';
if (require.main===module) {
  // Parent will terminate only this isolated child, after the claim commits.
  assert.ok(process.send);
  db.$transaction(tx=>advanceRetirement(tx,id,'claim')).then(claimed=>process.send({claimed})).catch(()=>process.exit(1));
}

module.exports=async function run({card,session,preview,confirm,admin}) {
  const indices=Array.from({length:121},(_,i)=>40000+i);
  const ids=indices.map(i=>card(i).id);
  const now=new Date();
  await db.hotspotVoucher.createMany({data:indices.map(i=>({...card(i),status:'ACTIVE',
    batchCode:'recovery',firstLoginAt:now,createdAt:new Date(+now-5000)}))});
  await db.radacct.createMany({data:indices.map(i=>({...session(i),acctstarttime:now,receivedAt:now}))});
  const req={scope:'selected',ids,filters:{batchCode:'recovery'},mode:'RETIRE_ONLY'};
  assert.equal((await confirm(req,await preview(req))).pending,121);
  const group={entityType:'retired_voucher',entityId:{in:ids}};
  const tasks=()=>db.externalTask.findMany({where:group,orderBy:{entityId:'asc'}});
  const worker=fork(__filename,[],{stdio:['ignore','ignore','inherit','ipc']});
  const exited=once(worker,'exit');
  try {
    const [result]=await once(worker,'message',{signal:AbortSignal.timeout(15000)});
    assert.equal(result.claimed,true);
  } finally {
    worker.kill('SIGKILL');
    const [,signal]=await exited;
    assert.equal(signal,'SIGKILL');
  }
  const [claim]=await tasks();
  assert.equal(claim.status,'DC_CLAIMED');
  assert.equal(claim.retryCount,1);
  assert.equal(+claim.nextRetryAt - +claim.lastAttemptAt,120000);
  await db.externalTask.update({where:{id:claim.id},data:{createdAt:new Date(Date.now()-7200000)}});
  const dashboard=await retirementDashboard(admin);
  assert.equal(dashboard.tasks.length,100);
  assert.equal(dashboard.tasks[0].id,claim.id);
  assert.ok(dashboard.oldestOpenAgeSeconds>=7200 && dashboard.oldestOpenAgeSeconds<7215);
  assert.ok(dashboard.counts.reduce((n,x)=>n+x.count,0)>=121);
  const originals=await db.radacct.aggregate({where:{username:{in:indices.map(i=>card(i).code)}},
    _count:true,_sum:{acctinputoctets:true,acctsessiontime:true}});
  // While the lease is valid the replacement worker must leave this task untouched.
  const calls=[];
  const transport=async r=>{calls.push(r.acctSessionId);return {success:false,rejected:true}};
  const t=performance.now();
  for(let i=0;i<20;i++){
    await retryRetiredVouchers(transport);
    if(!(await db.externalTask.count({where:{...group,status:'DC_PENDING'}}))) break;
  }
  const drained=await tasks();
  assert.equal(drained[0].status,'DC_CLAIMED');
  assert.ok(drained.slice(1).every(x=>x.retryCount===1 && x.status==='DC_RETRY'));
  assert.equal(calls.filter(x=>x==='s40000').length,0);
  assert.equal(calls.filter(x=>/^s40\d{3}$/.test(x)).length,120);
  assert.equal(new Set(calls).size,calls.length);
  console.log('PASS D33 D34 121 tasks, oldest 7200s, 100 visible, 120 distinct simulated NAKs, one leased. drain ms',Math.round(performance.now()-t));
  // Keep unrelated jobs out of the deadline experiment. No accounting row is changed.
  await db.hotspotVoucher.updateMany({where:{retiredAt:{not:null},id:{not:id},retirementRetryAt:{not:null}},
    data:{retirementRetryAt:new Date(Date.now()+300000)}});
  if(process.env.V24_REAL_LEASE==='yes') {
    await wait(Math.max(0,+claim.nextRetryAt-Date.now()+100));
  } else {
    await db.hotspotVoucher.update({where:{id},data:{retirementRetryAt:new Date(Date.now()-5)}});
  }
  await Promise.all([retryRetiredVouchers(transport),retryRetiredVouchers(transport)]);
  const [restored]=await tasks();
  assert.equal(restored.status,'DC_RETRY');
  assert.equal(restored.retryCount,2);
  assert.equal(calls.filter(x=>x==='s40000').length,1);
  const after=await retirementDashboard(admin);
  assert.ok(after.recurringRouters.some(x=>x.router==='r'&&x.count>0));
  assert.deepEqual(await db.radacct.aggregate({where:{username:{in:indices.map(i=>card(i).code)}},_count:true,
    _sum:{acctinputoctets:true,acctsessiontime:true}}),originals);
  assert.equal(await db.radacct.count({where:{username:{in:indices.map(i=>card(i).code)},acctstoptime:null}}),121);
  console.log('PASS D30 D31 D32 child killed after claim, lease',process.env.V24_REAL_LEASE==='yes'?'120 real seconds':'simulated expiry',
    'two workers, one resend, no accounting changes');
};
