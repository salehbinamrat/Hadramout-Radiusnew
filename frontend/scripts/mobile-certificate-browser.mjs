// Bundle the actual React component and API client. All requests terminate in this browser fixture.
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root=path.resolve(process.argv[2]||'.')
const qr=createRequire(path.join(root,'backend/package.json'))('qrcode')
const frontend=path.join(root,'frontend')
const chunks=path.join(frontend,'.next/static/chunks')
const css=readdirSync(chunks,{recursive:true}).filter(file=>file.endsWith('.css')).map(file=>readFileSync(path.join(chunks,file),'utf8')).join('\n')
assert.ok(css.length>1000)
const bundle=await build({stdin:{contents:`
  import {createRoot} from 'react-dom/client'
  import {MobileCertificate} from './src/components/admin/MobileCertificate'
  createRoot(document.querySelector('main')).render(<MobileCertificate/>)
`,resolveDir:frontend,loader:'tsx'},bundle:true,write:false,jsx:'automatic',platform:'browser',
  define:{'process.env':'{}','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_API_URL':'""'},
  tsconfig:path.join(frontend,'tsconfig.json')})
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined})
const origin='https://admin.example.org'
const ip='192.168.50.9'
const localCa=readFileSync(path.join(root,'mobile/shared_ui/test/hadramout_connection_test.dart'),'utf8').match(/const authority = '([^']+)'/)[1]
const pin=createHash('sha256').update('https://'+ip+'\n'+localCa).digest('hex').slice(0,16).toUpperCase()
const roles=['admin','customer','technician','collector','agent']
try{
  for(const [width,theme] of [[390,'dark'],[1280,'light']]){
    const page=await browser.newPage({viewport:{width,height:920},colorScheme:theme,serviceWorkers:'block',permissions:['clipboard-read','clipboard-write']})
    page.setDefaultTimeout(7000)
    const errors=[]
    let status={addresses:[ip],state:'UNCONFIGURED',https:false,version:readFileSync(path.join(root,'VERSION'),'utf8').trim(),count:5,revision:'a'.repeat(64),twoFactor:true}
    page.on('pageerror',e=>errors.push(e.message))
    const paired=[]
    await page.route('**/*', async route=>{
      const r=route.request(),url=new URL(r.url())
      if(url.origin!==origin){errors.push(url.origin);return route.abort()}
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ar" dir="rtl" class="'+theme+'"><meta charset="utf-8"><body class="bg-background text-foreground"><main class="mx-auto max-w-5xl p-3"></main></body></html>'})
      if(url.pathname.startsWith('/media/'))return route.fulfill({path:path.join(frontend,'.next/static/media',path.basename(url.pathname))})
      if(url.pathname==='/api/admin/mobile-connection'){
        const args=r.postDataJSON()
        assert.ok(args.local&&roles.includes(args.role))
        paired.push(args.role)
        const payload=JSON.stringify({product:'hadramout-radius',apiVersion:1,role:args.role,origin:args.origin,localCa})
        return route.fulfill({json:{payload,qr:await qr.toDataURL(payload,{width:650,margin:4}),revision:status.revision}})
      }
      const action=url.pathname.split('/').at(-1)
      if(action==='fingerprint')return route.fulfill({json:{fingerprint:pin,revision:status.revision}})
      if(action==='install'){
        const args=r.postDataJSON()
        assert.equal(args.address,ip);assert.equal(args.otp,'123456')
        assert.equal(r.headers()['x-hadramout-operation'],'mobile-certificate')
        const now=Math.floor(Date.now()/1000)
        status={...status,state:'VALID',revision:'b'.repeat(64),ip,https:true,starts:now,expires:now+365*86400,days:365,
          lastCheck:now,roles:Object.fromEntries(roles.map(role=>[role,true])),rollback:true,
          operation:{id:args.id,action,finished:now,state:'SUCCESS'}}
        return route.fulfill({status:202,json:{operation:{id:args.id,state:'RUNNING'}}})
      }
      assert.ok(['status','verify','preflight'].includes(action),url.pathname)
      return route.fulfill({json:status})
    })
    await page.goto(origin)
    await page.addStyleTag({content:css})
    await page.addScriptTag({content:bundle.outputFiles[0].text})
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('تجهيز شهادة الربط المحلي').click()
    await page.getByRole('checkbox').check()
    await page.getByLabel('كلمة مرور المشرف').fill('fixture')
    await page.getByLabel('رمز تطبيق التحقق').fill('123456')
    await button('تأكيد العملية').click()
    await button('فحص جاهزية الربط').click()
    for(const role of roles){
      await page.getByRole('combobox').selectOption(role)
      await page.getByRole('img').waitFor()
      assert.equal(await page.locator('output').textContent(),'****************')
    }
    assert.deepEqual(paired,roles)
    assert.equal(await button('إظهار البصمة').isDisabled(),true)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    if(process.argv[3])await page.screenshot({path:path.join(process.argv[3],'mobile-tls-'+width+'.png'),fullPage:true})
    await page.getByRole('checkbox').check()
    await button('إظهار البصمة').click()
    await page.getByText(pin,{exact:true}).waitFor()
    await button('نسخ البصمة').click()
    await page.getByText('تم نسخ بصمة الربط المحلي.').waitFor()
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),pin)
    await button('إخفاء البصمة').click()
    assert.equal(await page.locator('output').textContent(),'****************')
    const download=page.waitForEvent('download')
    await page.getByRole('link',{name:'تنزيل صورة QR'}).click()
    assert.equal((await download).suggestedFilename(),'hadramout-agent.png')
    await page.locator('summary').click()
    await button('تجديد شهادة الربط المحلي').click()
    await button('إلغاء').waitFor()
    assert.equal(await page.getByRole('img').count(),0)
    await button('إلغاء').click()
    status={...status,addresses:['172.20.0.1'],state:'IP_CHANGED',https:false}
    await button('تحديث الحالة').click()
    await button('تحديث شهادة الربط').waitFor()
    assert.deepEqual(errors,[])
    console.log('PASS',width,theme,'install, 5 QR roles, trust prompt, reveal, clipboard, download, renewal preview, IP change')
    await page.close()
  }
}finally{await browser.close()}
