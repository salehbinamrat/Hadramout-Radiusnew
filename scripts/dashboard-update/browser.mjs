import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { voucherCategories } from '../../backend/src/server/finance/voucher-categories.ts'

const app = '/var/www/salfanet-radius'
assert.equal(hostname(),'hr-update-lab')
assert.equal(process.cwd(),app)
assert.deepEqual(Object.keys(networkInterfaces()),['lo'])
assert.ok(process.getuid()!==0)
const mark = step => writeFileSync('/home/salfanet/step',step)
const mode=process.argv[2]
const account='/home/salfanet/login.json'
if(mode==='seed'){
  assert.ok(process.env.DATABASE_URL?.endsWith('@127.0.0.1:3306/update_lab'))
  const require=createRequire(app+'/backend/package.json')
  const {PrismaClient}=require('@prisma/client')
  const db=new PrismaClient()
  try {
    const password=randomBytes(32).toString('hex')
    const username='update-lab'
    await db.adminUser.create({data:{id:randomUUID(),username,password:await require('bcryptjs').hash(password,12),name:'Fixture',role:'SUPER_ADMIN'}})
    for(const c of voucherCategories) await db.transactionCategory.upsert({where:{id:c.id},create:c,update:{}})
    writeFileSync(account,JSON.stringify({username,password}),{mode:0o600,flag:'wx'})
  } finally { await db.$disconnect() }
} else {
  await exercise()
}

async function exercise(){
  assert.ok(['healthy','unhealthy','interrupted','restricted'].includes(mode))
  const mobile=mode==='healthy'||mode==='interrupted'
  const {chromium}=createRequire(app+'/frontend/package.json')('playwright')
  const origin='http://127.0.0.1'
  const endpoint=origin+'/api/admin/system/changelog'
  const release=JSON.parse(readFileSync('/opt/release.json','utf8'))
  const expected=JSON.parse(readFileSync('/opt/healthy.json','utf8'))
  mark('chromium')
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']})
  try {
    const page=await browser.newPage({isMobile:mobile,hasTouch:mobile,viewport:mobile?{width:390,height:844}:{width:1366,height:850}})
    mark('login')
    const {csrfToken}=await (await page.request.get(origin+'/api/auth/csrf')).json()
    const auth=await page.request.post(origin+'/api/auth/callback/credentials',{
      form:{...JSON.parse(readFileSync(account,'utf8')),csrfToken,callbackUrl:origin+'/admin',json:'true'},
    })
    assert.ok(auth.ok())
    const session=await (await page.request.get(origin+'/api/auth/session')).json()
    assert.equal(session.user.role,'SUPER_ADMIN')
    if(mode==='restricted'){
      // The authenticated admin loses its role between login and confirmation.
      // No new session and no change to production authentication or capacity checks.
      assert.ok(process.env.DATABASE_URL?.endsWith('@127.0.0.1:3306/update_lab'))
      const {PrismaClient}=createRequire(app+'/backend/package.json')('@prisma/client')
      const db=new PrismaClient()
      const where={username:'update-lab'}
      const submit=()=>page.request.post(endpoint,{
        headers:{'sec-fetch-site':'same-origin'},
        data:{action:'update',confirmed:true,operationId:randomBytes(16).toString('hex'),
          targetCommit:release.commit,archiveSha256:release.archiveSha256},
      })
      mark('role')
      try {
        await db.adminUser.update({where,data:{role:'VIEWER'}})
        assert.equal((await submit()).status(),403)
      } finally {
        await db.adminUser.update({where,data:{role:'SUPER_ADMIN'}})
        await db.$disconnect()
      }
      mark('space')
      const rejected=await submit()
      assert.equal(rejected.status(),503)
      assert.match((await rejected.json()).error,/المساحة/)
      return
    }
    mark('navigate')
    const offerResponse=page.waitForResponse(r=>r.url()===endpoint && r.request().method()==='GET',{timeout:65000})
    await page.goto(origin+'/admin/system')
    const offer=await (await offerResponse).json()
    const failed=Object.keys(offer.checks||{}).filter(k=>!offer.checks[k])
    const reasons=['توقيع','وسم','جلب','تاريخ','مخطط','متوافق','الترقية','تغيير','بصمة','الإصدار','التغييرات']
    const reason=reasons.findIndex(key=>offer.reason?.includes(key))
    mark('preflight.'+failed.join('.')+'.tag'+offer.tagPresent+'.offer'+offer.hasUpdate+'.reason'+reason)
    assert.equal(offer.approval?.commit,release.commit)
    assert.equal(offer.ready,true)
    assert.equal(offer.installedVersion,release.fromVersion)
    const click = name=>page.getByRole('button',{name,exact:true}).click({timeout:30000})
    mark('review')
    await click('تحديث الآن')
    if(mode==='interrupted'){
      // Let Chromium send the original authenticated same-origin request. Drop
      // only its response at the browser boundary, after the real server replies.
      mark('intercept')
      const cdp=await page.context().newCDPSession(page)
      const {promise,resolve,reject}=Promise.withResolvers()
      cdp.on('Fetch.requestPaused',async event=>{
        try {
          const {requestId,request,responseStatusCode}=event
          if(request.method!=='POST'||request.url!==endpoint){
            await cdp.send('Fetch.continueRequest',{requestId})
            return
          }
          mark('response.'+responseStatusCode)
          await cdp.send('Fetch.failRequest',{requestId,errorReason:'ConnectionReset'})
          resolve(responseStatusCode)
        } catch(error){reject(error)}
      })
      await cdp.send('Fetch.enable',{patterns:[{urlPattern:endpoint,requestStage:'Response'}]})
      mark('dispatch-lost')
      const [status,post]=await Promise.all([
        Promise.race([promise,page.waitForTimeout(70000).then(()=>{throw Error('No dispatch')})]),
        page.waitForRequest(r=>r.url()===endpoint && r.method()==='POST',{timeout:35000}),
        click('نعم، حدّث الآن'),
      ])
      assert.equal(status,202)
      const sent=post.postDataJSON()
      assert.equal(sent.targetCommit,release.commit)
      mark('lost-confirmation')
      await cdp.detach()
      await page.reload()
      mark('reload-status')
      const resumed=await (await page.request.get(endpoint+'?action=status')).json()
      assert.equal(resumed.status.operationId,sent.operationId)
      assert.equal(resumed.status.phase,'running')
      return
    }
    const post=page.waitForResponse(r=>r.url()===endpoint && r.request().method()==='POST',{timeout:65000})
    await click('نعم، حدّث الآن')
    mark('dispatch')
    const response=await post
    const request=response.request().postDataJSON()
    assert.equal(request.targetCommit,release.commit)
    assert.equal(response.status(),202)
    // Reload with a new React instance. Replaying the same confirmation cannot start a second worker.
    await page.reload()
    mark('duplicate')
    assert.equal(await page.evaluate(async ({endpoint,request})=>(await fetch(endpoint,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),
    })).status,{endpoint,request}),409)
    let result
    const stages=new Set()
    for(let i=0;i<600;i++){
      await page.waitForTimeout(2000)
      try {
        const current=await (await page.request.get(endpoint+'?action=status',{timeout:2500})).json()
        if(current?.status?.operationId!==request.operationId)continue
        const {step,phase}=current.status
        stages.add(step)
        mark(phase+'.'+step)
        if(phase!=='running'){result=current;break}
      } catch { /* PM2 is offline during the coordinated backup and swap. */ }
    }
    assert.ok(stages.has('stage'))
    assert.equal(result.status.phase,mobile?'done':'error')
    if(!mobile) assert.equal(result.status.recovered,true)
    mark('live')
    assert.equal(result.liveCommit,expected.commit)
    assert.equal(result.installedVersion,expected.version)
    await page.getByText(mobile?'اكتمل التحديث وفحص الصحة':'لم يكتمل التحديث',{exact:true}).first().waitFor({timeout:30000})
    mark('verified')
  } finally { await browser.close() }
}
