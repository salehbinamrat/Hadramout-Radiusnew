// Isolated, initially empty schema only. No customer data and no WAN traffic.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
async function main() {
  const uri = new URL(process.env.DATABASE_URL);
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  assert.equal(uri.hostname,'127.0.0.1');
  assert.equal(uri.pathname,'/phase_budget_lab');
  assert.equal(uri.protocol,'mysql:');
  assert.equal(uri.search+uri.hash,'');
  const {prisma:db} = require('@/server/db/client');
  const {readVoucherUsageSnapshot} = require('@/server/services/radius/radacct-retention');
  const username = 'lab-'+randomUUID();
  let ok = true;
  const baseline = async () => db.$transaction(async tx=>{
    const rows = await tx.radacct.findMany({where:{username}, select:{
      acctuniqueid:true, acctsessionid:true, acctinputoctets:true, acctoutputoctets:true,
      acctsessiontime:true, acctstoptime:true,
    }});
    const archived = await tx.$queryRaw`SELECT archived_total_bytes FROM radacct_usage_archive WHERE username=${username}`;
    assert.equal(archived.length,0);
    assert.equal(new Set(rows.map(s=>s.acctuniqueid)).size, rows.length);
    return [rows.length, rows.filter(r=>!r.acctstoptime).length,
      rows.reduce((v,s)=>v+s.acctinputoctets+s.acctoutputoctets,0n),rows.reduce((v,s)=>v+s.acctsessiontime,0)];
  },{isolationLevel:'RepeatableRead'});
  const aggregate = async () => {
    const r = await readVoucherUsageSnapshot(username);
    return [r.sessionCount,r.activeSessionCount,r.liveUsage.totalBytes,r.liveUsage.totalSessionTimeSeconds];
  };
  try {
    assert.equal(await db.radacct.count(),0);
    let installed=0;
    for (const size of [100,500,1000]) {
      await db.radacct.createMany({data:Array.from({length:size-installed},(_,i)=>({
        username, acctsessionid:String(installed+i), acctuniqueid:randomUUID().replaceAll('-',''),
        nasipaddress:'192.0.2.1',calledstationid:'',callingstationid:'',acctterminatecause:'',
        framedipaddress:'192.0.2.12',acctinputoctets:4294967298n,acctoutputoctets:2n,acctsessiontime:10,
        acctstoptime:i%2 ? null : new Date(),
      }))});
      installed=size;
      const expected=[size,size/2,BigInt(size)*4294967300n,10*size];
      for (const fn of [baseline,aggregate]) for(let i=0;i<4;i++) assert.deepEqual(await fn(),expected);
      for(let run=1;run<=3;run++) for(const fn of run%2 ? [baseline,aggregate] : [aggregate,baseline]){
        const cpu=process.cpuUsage(), samples=[];
        for(let i=0;i<20;i++){
          const start=performance.now();
          assert.deepEqual(await fn(),expected);
          samples.push(performance.now()-start);
        }
        const delta=process.cpuUsage(cpu);
        samples.sort((a,b)=>a-b);
        const ms=x=>Math.round(x*100)/100;
        const p95=ms(samples[18]);
        if(fn===aggregate && p95>=100) ok=false;
        console.log(JSON.stringify({size,run,method:fn.name,n:samples.length,p50:ms(samples[9]),p95,p99:ms(samples[19]),
          perSecond:ms(20000/samples.reduce((a,b)=>a+b)),cpuMs:ms((delta.user+delta.system)/1000),
          rssMiB:ms(process.memoryUsage().rss/1048576),errors:0}));
      }
    }
    assert.ok(ok,'p95 exceeds local budget');
  } finally {
    await db.radacct.deleteMany({where:{username}});
    await db.$disconnect();
  }
}
main().catch(e=>{ console.error(e.name,e.code,e.message.slice(0,110));process.exitCode=1; });
