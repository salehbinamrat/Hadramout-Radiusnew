// Invoked by the disposable plans lab. Only the authenticated transport is
// substituted. Both issuance and output call the real server and MariaDB.
const {build}=require('esbuild');
const {chromium}=require('playwright');
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');

module.exports=async function run({org,profileId,send,scope,issue,print}){
  const {outputFiles}=await build({stdin:{
    contents:`import {createRoot} from 'react-dom/client';
      import {OwnerPlans} from './src/components/hotspot/OwnerPlans';
      createRoot(document.querySelector('main')).render(<OwnerPlans rootOrg={window.org} send={window.send}/>);`,
    loader:'tsx',resolveDir:path.resolve(__dirname,'..')},bundle:true,write:false,jsx:'automatic'});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try{
    const page=await browser.newPage({viewport:{width:360,height:840}});
    page.setDefaultTimeout(10000);
    await page.exposeFunction('send',async command=>JSON.parse(JSON.stringify(await send(command))));
    await page.route('http://127.0.0.1/fixture',route=>route.fulfill({contentType:'text/html',
      body:'<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8"><main></main></html>'}));
    let issued=0,files=0;
    await page.route('**/api/hotspot/voucher/**',async route=>{
      const body=route.request().postDataJSON(),url=route.request().url();
      if(url.endsWith('/scope'))return route.fulfill({json:await scope(body)});
      assert.equal(body.profileId,profileId);
      if(url.endsWith('/part')){
        issued++;
        const response=await issue(body);
        return route.fulfill({status:response.status,json:await response.json()});
      }
      assert.ok(url.endsWith('/pdf'));
      files++;
      const bytes=await print(body);
      assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
      return route.fulfill({body:bytes,contentType:'application/pdf'});
    });
    await page.goto('http://127.0.0.1/fixture');
    await page.addStyleTag({content:fs.readFileSync(process.env.OWNERS_CSS,'utf8')});
    await page.evaluate(id=>{window.org=id},org);
    await page.addScriptTag({content:outputFiles[0].text});
    await page.getByRole('button',{name:'عرض الباقات',exact:true}).click();
    await page.getByPlaceholder('ابحث باسم الباقة').fill('RootProof');
    await page.getByRole('button',{name:'بحث',exact:true}).click();
    const article=page.getByRole('article').filter({hasText:'RootProof'});
    await article.getByText('إصدار كروت هذا الإصدار').click();
    await article.screenshot({path:path.join(process.env.PLAN_SHOTS,'root-review.png')});
    page.on('dialog',d=>d.accept());
    const popup=page.waitForEvent('popup');
    await article.getByRole('button',{name:'إنشاء الكروت وفتح PDF'}).click();
    const tab=await popup;
    const download=article.getByText('تنزيل PDF',{exact:true});
    await download.waitFor();
    assert.equal(await download.evaluate(async a=>(await (await fetch(a.href)).text()).slice(0,5)),'%PDF-');
    await tab.close();
    await article.screenshot({path:path.join(process.env.PLAN_SHOTS,'root-receipt.png')});
    await page.evaluate(()=>{window.open=()=>null});
    const previous=await download.getAttribute('href');
    await article.getByText('إعادة تجهيز PDF لنفس الدفعة').click();
    await page.waitForFunction(url=>Array.from(document.querySelectorAll('a[download]')).some(a=>a.href!==url),previous);
    assert.equal(issued,1);
    assert.equal(files,2);
    console.log('PASS M21 H01 J02 J03 Chromium 360 scoped administrator issue, popup, re-open blocked and one stock receipt');
  }finally{await browser.close()}
};
