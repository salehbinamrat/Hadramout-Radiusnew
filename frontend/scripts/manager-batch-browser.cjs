// Called only by the isolated plan-editions lab. Serve the actual Next handler,
// using a synthetic web session, and observe generated pages and inventory.
const {build}=require('esbuild');
const {chromium}=require('playwright');
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
module.exports=async function check({handler,adjustPermission,revoke,checkStock,first,second,unprinted}){
  const frontend=path.resolve(__dirname,'..');
  const bundle=await build({
    stdin:{contents:`import {createRoot} from 'react-dom/client';
      import Page from './src/app/network-manager/page';
      createRoot(document.getElementById('root')).render(<Page/>);`,loader:'tsx',resolveDir:frontend},
    bundle:true,jsx:'automatic',write:false,tsconfig:path.join(frontend,'tsconfig.json'),
    define:{'process.env.NODE_ENV':'"production"'},
  });
  const css=fs.readFileSync(process.env.OWNERS_CSS,'utf8');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{
    for(const mode of ['initial','plans.view','plans.create','plans.edit','plans.publish','restored','ready','mixed','closed','blocked','stock','revoked']){
      const policy=mode==='initial'||mode==='restored'||mode.startsWith('plans.');
      if(policy)await adjustPermission(mode);
      const mixed=mode==='mixed';
      const context=await browser.newContext({viewport:{width:360,height:850}});
      const page=await context.newPage();
      page.setDefaultTimeout(9500);
      const errors=[],pdfs=[],batches=[],checks=[];
      let writes=0,resolvePopup;
      const opened=new Promise(resolve=>{resolvePopup=resolve;});
      page.once('popup',async child=>{
        if(mode==='closed')await child.close();
        resolvePopup(child);
      });
      page.on('pageerror',err=>errors.push(err.name));
      await page.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin!=='https://lab.invalid')return route.abort();
        if(url.pathname==='/api/network-manager'){
          const {action,data}=req.postDataJSON();
          if(action==='issueSplit')writes++;
          if(mode==='closed'&&action==='pdf')await opened;
          const response=await handler(req);
          if(mode==='stock'&&action==='issue'&&response.ok){
            writes++;
            batches.push(data);
            if(writes===1)return route.abort('failed'); // Commit, lose the receipt.
          }
          if(action==='pdfAccess')checks.push([data.purpose,response.status]);
          if(!response.ok)errors.push([action,response.status]);
          if(action==='issueSplit'&&response.ok)batches.push(...(await response.clone().json()).batches);
          if(action==='pdf'&&response.ok)pdfs.push(data.batchCode);
          return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),
            body:Buffer.from(await response.arrayBuffer())});
        }
        return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="UTF-8"><style>'+css+'</style><div id="root"></div></html>'});
      });
      await page.goto('https://lab.invalid/network-manager');
      await page.evaluate(blocked=>{
        const open=window.open.bind(window);
        window.opens=0;
        window.permit=()=>{window.open=open;};
        const make=URL.createObjectURL.bind(URL);
        window.proofs=[];
        URL.createObjectURL=blob=>{
          const url=make(blob);
          if(blob.type==='application/pdf')window.proofs.push(url);
          return url;
        };
        window.open=(...args)=>{window.opens++;return blocked?null:open(...args);};
      },mode==='blocked');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const form=page.locator('fieldset').filter({hasText:'إصدار كروت مركزية'}).last();
      if(policy){
        await form.waitFor();
        const plans=page.locator('#owner-plans');
        if(mode==='plans.view')assert.equal(await plans.count(),0);
        else{
          const button=name=>plans.getByRole('button',{name,exact:true});
          await button('عرض الباقات').click();
          await button('تحديث').first().waitFor();
          for(const [op,name] of [['plans.create','إنشاء باقة'],['plans.edit','إصدار جديد'],['plans.publish','نشر']]){
            assert.equal((await button(name).count())>0,mode!==op,mode+' / '+op);
          }
        }
        assert.deepEqual(errors,[]);
        await context.close();
        console.log('PASS A02 manager browser 360, verified action visibility after server policy change',mode);
        continue;
      }
      const click=name=>form.getByRole('button',{name,exact:true}).click();
      await click('تحميل الباقات والوجهات');
      if(mode==='stock'){
        page.setDefaultTimeout(90000);
        await form.getByRole('checkbox',{name:/محطة r1/}).check();
        await form.getByLabel('الباقة',{exact:true}).selectOption(first);
        const quantity=form.getByRole('spinbutton');
        const review=form.getByRole('button',{name:'معاينة النطاق'});
        for(const n of [1999,2000,2001,5000,10000,25000,25001]){
          await quantity.fill(String(n));
          assert.equal(await review.isEnabled(),n<=25000);
        }
        await quantity.fill('2001');
        await click('معاينة النطاق');
        const issue='تأكيد إصدار المخزون فقط';
        await click(issue);
        await page.getByText(/تعذر تأكيد اكتمال الدفعة/).first().waitFor();
        assert.equal(writes,1);
        await click(issue);
        await form.getByRole('button',{name:'دفعة جديدة'}).waitFor();
        assert.deepEqual(errors,[]);
        assert.deepEqual(batches.map(b=>b.part),[1,1,2]);
        assert.equal(new Set(batches.map(b=>b.batchCode)).size,1);
        assert.ok(batches.every(b=>b.stockOnly && b.total===2001));
        await checkStock([batches[0]],true,2001);
        assert.equal(await page.evaluate(()=>window.opens),0);
        assert.equal(pdfs.length,0);
        await context.close();
        console.log('PASS M37 M38 Chromium 360 through real API, bounds 1999..25001, explicit stock 2001, first receipt lost, parts 1/1/2, one batch, no PDF');
        continue;
      }
      await form.getByLabel('نوع الإصدار').selectOption('split');
      await form.getByRole('checkbox',{name:/محطة r1/}).check();
      await form.getByRole('checkbox',{name:/محطة r2/}).check();
      const plans=form.getByLabel('باقة الوجهة');
      await plans.nth(0).selectOption(mixed?unprinted:first);
      await plans.nth(1).selectOption(second);
      await click('معاينة النطاق');
      if(mixed){
        await form.getByText(/لا يوجد تصميم مثبت للإصدار/).waitFor();
        await form.getByRole('alert').waitFor();
        assert.equal(writes,0);
      }
      await click(mixed?'تأكيد إصدار الجميع وفتح الملفات المؤهلة فقط':'تأكيد الإصدار وفتح PDF');
      const links=form.getByRole('button',{name:'فتح PDF',exact:true});
      const expected=mixed?1:2;
      await links.nth(expected-1).waitFor();
      assert.deepEqual(errors,[]);
      assert.equal(writes,1);
      assert.equal(batches.length,2);
      assert.deepEqual(pdfs,batches.slice(mixed?1:0).map(b=>b.batchCode));
      assert.equal(await page.evaluate(()=>window.opens),1);
      const downloads=form.getByRole('button',{name:'تنزيل الملف',exact:true});
      assert.equal(await form.locator('a[href^="blob:"]').count(),0);
      const urls=await page.evaluate(()=>window.proofs);
      assert.equal(urls.length,expected);
      for(const href of urls){
        assert.equal(await page.evaluate(async url=>(await (await fetch(url)).text()).slice(0,5),href),'%PDF-');
      }
      if(mode==='ready'||mixed||mode==='revoked'){
        const child=await opened;
        await child.waitForURL(/^blob:/,{waitUntil:'commit',timeout:8000});
        assert.equal(child.url(),urls[0]);
        await child.close();
      }else{
        const [download]=await Promise.all([page.waitForEvent('download'),downloads.first().click()]);
        assert.equal(fs.readFileSync(await download.path()).subarray(0,5).toString(),'%PDF-');
        await page.evaluate(()=>window.permit());
        const [reopened]=await Promise.all([page.waitForEvent('popup'),links.first().click()]);
        await reopened.waitForURL(/^blob:/,{waitUntil:'commit',timeout:8000});
        assert.equal(reopened.url(),urls[0]);
        await reopened.close();
        assert.deepEqual(checks,[['download',200],['open',200]]);
      }
      assert.equal(writes,1);
      await checkStock(batches,mixed);
      await form.screenshot({path:path.join(process.env.PLAN_SHOTS,'batches-'+mode+'.png')});
      if(mode==='revoked'){
        await revoke();
        await downloads.first().click();
        await page.getByText(/تعذّر التحقق من التفويض/).first().waitFor();
        assert.deepEqual(checks,[['download',403]]);
        assert.equal(await downloads.count(),0);
      }else{
        // Use an actual second tab to signal a changed HttpOnly web session.
        const other=await page.context().newPage();
        await other.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
        await other.goto('https://lab.invalid/switch');
        await other.evaluate(()=>localStorage.setItem('hr-network-manager-session-changed','changed'));
        await form.waitFor({state:'detached'});
        await other.close();
      }
      await page.waitForFunction(async()=> (await Promise.all(window.proofs.map(
        url=>fetch(url).then(()=>false,()=>true)))).every(Boolean));
      assert.equal(writes,1);
      await context.close();
      console.log('PASS manager browser',mode,'one confirmation, stock 2, files',expected,'real web session, scoped PDF and recovery');
    }
  }finally{await browser.close();}
};
