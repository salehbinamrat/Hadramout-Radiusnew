// Called only by the existing disposable central-failover fixture. Never log
// usernames, QR payloads, packets or generated PDFs. No retained DB.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');

function distribution(samples) {
  const sorted = samples.slice().sort((a,b)=>a-b);
  const q = p => Math.round(sorted[Math.ceil(p*sorted.length)-1]);
  return {n:sorted.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
}

module.exports = async function sustained({db,scope,actor,generate,print,request,prepare,exchange}) {
  const url=new URL(process.env.DATABASE_URL);
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  assert.equal(process.env.LAB_SCENARIO,'plan-pressure');
  assert.equal(process.env.V24_CONCURRENT,'yes');
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.port,'33953');
  assert.equal(url.pathname,'/phase_radsql');
  const smoke=process.env.PLAN_SUSTAINED==='smoke';
  const paired=process.env.PLAN_SUSTAINED==='paired';
  assert.ok(paired||smoke||process.env.PLAN_SUSTAINED==='yes');
  const {importStock}=require('../src/server/services/radius/import-stock.ts');
  const {readVoucherFile}=require('../src/server/services/radius/voucher-file.ts');
  const status=async()=>Object.fromEntries((await db.$queryRawUnsafe(
    "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_row_lock_waits','Innodb_row_lock_time','Innodb_deadlocks','Slow_queries','Threads_connected','Max_used_connections','Queries')"
  )).map(row=>[row.Variable_name,Number(row.Value)]));
  const delay=monitorEventLoopDelay({resolution:20});
  // One RADIUS session per five seconds alternating between two NASes.
  // Two independent issuance requests plus a replay, one legacy import and
  // one 1000-card PDF per 30 seconds. No private import policy is implied.
  const period=smoke?1200:5000;
  const budget={auth:1500,accounting:1200,cycle:5000,print:4500,errors:0};
  const reference=()=> 'BATCH-'+randomUUID().replaceAll('-','').slice(0,24);
  const report=(v)=>console.log('SUSTAINED '+JSON.stringify(v));
  report({smoke,paired,period,budget,profile:'two NAS, two listeners, two issue requests, one replay, import five public cards, print 1000'});
  const retries=require('node:diagnostics_channel').channel('hadramout.voucher.transaction.retry');
  let count=0, totalErrors=0;
  const phase=async(name,seconds,pdf)=>{
    const baseline=await status();
    const cpu=process.cpuUsage();
    const started=performance.now();
    const times={};
    let peakRSS=0, cycles=0, issued=0, imported=0, documents=0, bytes=0, errors=0, retransmits=0;
    let retryCount=0;
    const countRetry=()=>{retryCount++;};
    retries.subscribe(countRetry);
    delay.enable();
    const timed=async(key,fn)=>{
      const start=performance.now();
      try{return await fn();}
      finally{(times[key]??=[]).push(performance.now()-start);}
    };
    const batches=async()=>{
      const first={...request,batchCode:reference(),quantity:10,totalQuantity:10,part:1};
      const second={...first,batchCode:reference()};
      const results=await Promise.all([first,first,second].map(data=>generate(data,{user:actor})));
      assert.deepEqual(results.map(r=>!!r.replayed).sort(),[false,false,true]);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode:{in:[first.batchCode,second.batchCode]}}}),20);
      issued+=20;
    };
    const ingest=async()=>{
      // A bare hex digest can look like an exponential spreadsheet value.
      // Keep the importer's rejection of ambiguous numeric notation intact.
      const cards=Array.from({length:5},()=>'L'+randomUUID().replaceAll('-','').slice(0,14));
      const source=await readVoucherFile('fixture.txt',Buffer.from(cards.join('\n')),'username_only');
      const req={profileId:'test-profile',routerId:'loopback-lab',batchCode:'IMPORT-'+randomUUID(),action:'preview'};
      const preview=await importStock(scope,req,source);
      const commit={...req,action:'commit',snapshot:preview.snapshot};
      const receipt=await importStock(scope,commit,source);
      assert.equal(receipt.count,5);
      assert.equal((await importStock(scope,commit,source)).replayed,true);
      assert.equal(await db.hotspotVoucher.count({where:{batchCode:req.batchCode}}),5);
      imported+=5;
    };
    try{
      while(cycles*period<seconds*1000){
        const heavy=cycles%6===0;
        const peer=count%2+1;
        const identity=await prepare(count++);
        const all=await Promise.allSettled([
          timed('session',async()=>{
            const tag=await timed('auth',()=>exchange(peer,'auth'));
            assert.ok(tag);
            for(const [kind,amount] of [['Start',0],['Interim-Update',1048576],['Stop',2097152],['Stop',2097152]]){
              await timed('accounting',async()=>{
                try { await exchange(peer,kind,amount,tag); }
                catch(error) {
                  if(error.code!=='NO_ACCOUNTING_RECEIPT')throw error;
                  // No acknowledgement is inferred. Retransmit the identical
                  // cumulative counters, session and Class to both listeners.
                  retransmits++;
                  await wait(250);
                  await exchange(peer,kind,amount,tag);
                }
              });
            }
            const stats=await db.radacct.aggregate({where:{username:identity,acctstoptime:{not:null}},_sum:{acctinputoctets:true,acctoutputoctets:true},_count:true});
            assert.equal(stats._count,1);
            assert.equal(stats._sum.acctinputoctets,2097152n);
            assert.equal(stats._sum.acctoutputoctets,0n);
            assert.equal(await db.transaction.count({where:{reference:'VOUCHER-'+identity}}),1);
          }),
          ...(heavy?[timed('issuance',batches),timed('import',ingest)]:[]),
          ...(heavy&&pdf?[timed('print',async()=>{
            const file=await print();
            assert.equal(file.subarray(0,5).toString(),'%PDF-');
            bytes+=file.length;
            documents++;
          })]:[]),
        ]);
        const failed=all.filter(v=>v.status==='rejected');
        errors+=failed.length;
        if(failed.length){
          report({name,cycles,errors,failures:all.flatMap((r,i)=>r.status==='rejected'?[{slot:i,sql:r.reason?.meta?.driverAdapterError?.cause?.originalCode??r.reason?.meta?.code,code:r.reason?.code??'error',type:r.reason?.constructor?.name,importLine:r.reason?.stack?.match(/import-stock.ts:(\d+)/)?.[1],line:r.reason?.stack?.match(/sustained.lab.cjs:(\d+)/)?.[1]}]:[])});
          totalErrors+=failed.length;
        }
        peakRSS=Math.max(peakRSS,process.memoryUsage().rss);
        cycles++;
        if(cycles%12===0)report({name,cycles,issued,imported,documents,errors});
        await wait(Math.max(0,Math.min(seconds*1000,cycles*period)-(performance.now()-started)));
      }
      // Timers can wake just before the scheduled deadline.
      while(performance.now()-started<seconds*1000)await wait(1);
    }finally{delay.disable();retries.unsubscribe(countRetry);}
    const elapsed=performance.now()-started;
    const stats=Object.fromEntries(Object.entries(times).map(([t,values])=>[t,distribution(values)]));
    report({name,smoke,elapsedMs:Math.round(elapsed),cycles,issued,imported,documents,bytes,errors,retransmits,retryCount,stats,
      eventLoopP95ms:delay.percentile(95)/1e6,cpu:process.cpuUsage(cpu),peakRSS,before:baseline,after:await status()});
    delay.reset();
    return stats;
  };
  await phase('warmup',smoke?1:30,true);
  const normal=await phase('baseline',smoke?1:paired?1800:180,false);
  const loaded=await phase('with-pdf',smoke?1:1800,true);
  await phase('recovery',smoke?1:60,false);
  // Complete all measurement windows even on failed cycles. Losing a
  // receipt or a ledger mismatch always fails the entire qualification.
  assert.equal(totalErrors,0,'failed cycles in the sustained lab');
  if(!smoke){
    for(const result of [normal,loaded]){
      assert.ok(result.auth.p95<=budget.auth && result.accounting.p95<=budget.accounting);
      assert.ok(result.session.p95<=budget.cycle);
    }
    assert.ok(loaded.print.p95<=budget.print);
    assert.ok(loaded.auth.n>=360);
    if(paired) {
      for(const side of [normal,loaded]){
        assert.equal(side.auth.n,360);
        assert.equal(side.accounting.n,1440);
        assert.equal(side.issuance.n,60);
        assert.equal(side.import.n,60);
      }
      assert.equal(normal.print,undefined);
      assert.equal(loaded.print.n,60);
    }
  }
  report({completed:true,smoke,count});
};
