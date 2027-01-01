// Called exclusively from the disposable loopback cohort after its environment checks.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {setTimeout:wait}=require('node:timers/promises')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
module.exports=async function mixed(db,exercise){
  assert.equal(new URL(process.env.DATABASE_URL).host,'127.0.0.1:33953')
  assert.equal(new URL(process.env.DATABASE_URL).pathname,'/phase_radsql')
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes')
  assert.equal(process.env.LAB_SCENARIO,'cohort')
  process.env.NETWORK_MANAGER_ENABLED='true'
  process.env.REDIS_URL='redis://127.0.0.1:1'
  process.env.NEXTAUTH_SECRET=randomUUID()
  const {NextRequest}=require('next/server')
  const {POST}=require('../src/app/api/network-manager/route.ts')
  const {administer}=require('../src/server/owners/directory.ts')
  const {newSession}=require('../src/server/owners/authority.ts')
  const root='cohort-root'
  await db.adminUser.create({data:{id:root,name:root,username:root,password:randomUUID(),role:'SUPER_ADMIN'}})
  const admin=x=>administer(root,x)
  const requests=[]
  const at=new Date('2026-01-15T10:00:00Z')
  for(const n of [0,1]){
    const name='owner'+n
    const organizationId=(await admin({action:'createOrg',name})).id
    const routers=Array.from({length:43},(_,i)=>'lab-'+(n*43+i))
    const {id}=await admin({action:'network',organizationId,name,routerIds:routers,confirm:true})
    const member=await admin({action:'save',organizationId,person:{name,username:name,password:randomUUID()},
      policy:{active:true,web:false,app:true,startsAt:'2020-01-01T00:00:00Z',endsAt:null,
        grants:['finance.receipts','finance.history','routers'].map(operation=>({operation,routers:[],networks:[id],all:false}))},
      futureConfirmed:true})
    const ticket=await db.$transaction(tx=>newSession(tx,member.userId,member.id,'app'))
    const amount=n===0?1000:500
    await db.pppoeUser.create({data:{id:name,username:name,name,phone:'hidden',password:randomUUID(),routerId:routers[0]}})
    await db.invoice.create({data:{id:name,invoiceNumber:name,userId:name,amount,dueDate:at}})
    await db.payment.create({data:{id:name,invoiceId:name,amount,method:'cash',status:'paid',paidAt:at}})
    requests.push(async()=>{
      const started=performance.now()
      const response=await POST(new NextRequest('https://local.invalid/api/network-manager',{method:'POST',
        headers:{'content-type':'application/json','x-hr-channel':'app',authorization:'Bearer '+ticket},
        body:JSON.stringify({action:'read',data:{month:'2026-01'}})}))
      assert.equal(response.status,200)
      const {values}=await response.json()
      const receipts=values['finance.receipts']
      assert.equal(receipts.amount,String(amount))
      assert.deepEqual(receipts.sites.map(s=>s.id).sort(),[...routers].sort())
      assert.ok(receipts.sites.every(r=>r.network===name))
      const historic=values['finance.history'].sites
      assert.equal(historic.length,1)
      assert.equal(historic[0].id,id)
      assert.equal(historic[0].receipts,String(amount))
      assert.equal(values.routers.length,43)
      return performance.now()-started
    })
  }
  const counters=async()=>{
    const rows=await db.$queryRaw`SELECT VARIABLE_NAME name, VARIABLE_VALUE n FROM information_schema.GLOBAL_STATUS
      WHERE VARIABLE_NAME IN ('INNODB_DEADLOCKS','INNODB_ROW_LOCK_WAITS','INNODB_ROW_LOCK_TIME',
        'SLOW_QUERIES','THREADS_CONNECTED','THREADS_RUNNING','INNODB_ROW_LOCK_CURRENT_WAITS')`
    return Object.fromEntries(rows.map(r=>[r.name,Number(r.n)]))
  }
  for(const read of requests) await read()
  const billing=spawn(process.execPath,['--conditions=react-server','--import','tsx','tests/starlink-pressure.lab.cjs'],
    {env:{...process.env,LAB_SCENARIO:'starlink-pressure'},stdio:['ignore','pipe','inherit']})
  const closed=once(billing,'exit')
  let ready=false, stop=false, error
  billing.stdout.on('data',data=>{
    for(const line of data.toString().trim().split('\n')){
      if(line==='pressure_ready')ready=true
      if(line.startsWith('{"cycles":'))console.log(line)
    }
  })
  const values=[],samples=[],readCounts=[0,0]
  const before=await counters()
  const started=performance.now()
  const tasks=[]
  try{
    for(let i=0;i<120&&!ready;i++)await wait(150)
    assert.ok(ready)
    const background=async (run,interval)=>{
      try{
        while(!stop){await run(); await wait(interval)}
      }catch(e){error=e;stop=true}
    }
    for(let r=0;r<4;r++) tasks.push(background(async()=>{
      values.push(await requests[r%2]()); readCounts[r%2]++
    },250))
    tasks.push(background(async()=>{
      const c=await counters()
      const queue=await db.starlinkTask.count({where:{state:{in:['PENDING','RUNNING']}}})
      samples.push({connections:c.THREADS_CONNECTED,active:c.THREADS_RUNNING,queue,
        waiters:c.INNODB_ROW_LOCK_CURRENT_WAITS,heapMiB:Math.round(process.memoryUsage().heapUsed/1048576)})
    },1000))
    for(let round=1;round<=3;round++){
      const stats=await exercise(500,'-round'+round)
      assert.ok(stats.auth.p95<=500 && stats.acct.p95<=500)
      if(error)throw error
    }
  } finally {
    stop=true
    billing.kill('SIGUSR2')
    await Promise.all(tasks)
    const ended=await closed
    await require('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore()
    assert.deepEqual(ended,[0,null])
  }
  if(error)throw error
  const after=await counters()
  const diff=k=>after[k]-before[k]
  values.sort((a,b)=>a-b)
  const p=x=>Math.round(values[Math.ceil(values.length*x)-1])
  const peak=k=>Math.max(...samples.map(v=>v[k]))
  console.log('MEASURE mixed',JSON.stringify({readCounts,ms:Math.round(performance.now()-started),
    p50:p(.5),p95:p(.95),p99:p(.99),samples:samples.length,maxConnections:peak('connections'),
    active:peak('active'),peakWaiters:peak('waiters'),peakHeapMiB:peak('heapMiB'),queue:peak('queue'),
    waits:diff('INNODB_ROW_LOCK_WAITS'),lockMs:diff('INNODB_ROW_LOCK_TIME'),deadlocks:diff('INNODB_DEADLOCKS'),slow:diff('SLOW_QUERIES')}))
  assert.equal(diff('INNODB_DEADLOCKS'),0)
  assert.equal(peak('queue'),0)
  assert.ok(readCounts.every(n=>n>=100) && p(.95)<=1000)
  console.log('PASS T78 lab 2 owners, 43 NAS each, 4 API readers, 3 x 500 logins, matched receipts, no rejected or repeated messages')
}
