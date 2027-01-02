// Confirm profile impact before edits and deletions, using synthetic API responses.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';

const frontend = path.resolve(process.argv[2] || '.', 'frontend');
// Keep the real permission hook. Substitute only NextAuth's session
// and the HTTP boundary. The restricted actor even has hotspot.manage
// but cannot mutate a shared global profile from a scoped assignment.
const fixtures={
  'next-auth/react':`export const useSession=()=>({status:'authenticated',data:{
    user:{id:'lab',role:!location.search||location.search==='?offline'?'SUPER_ADMIN':'OPERATOR'},expires:'lab-session'}});`,

  '@/hooks/useTranslation':"export const useTranslation=()=>({t:s=>s})",
  '@/lib/api/hooks':`
   export const buildQueryKey=p=>[p];
   export const useApiQuery=(p,opts)=>opts?.enabled===false ? {} : ({data:{profiles:[{id:'1',updatedAt:'now',name:'باقة',costPrice:100,sellingPrice:200,resellerFee:100,commissionBps:5000,speed:'2M/2M',validityValue:1,validityUnit:'DAYS',sharedUsers:1,isActive:true,canSync:true,groupProfile:'technical-group',agentAccess:true,eVoucherAccess:true}]}});
   export const useQueryClient=()=>({invalidateQueries:()=>{}});
  `,
  '@/lib/api':`
   export const apiAdmin=async(p,o)=>{
     if(p==='/api/admin/users/lab/permissions'&&location.search==='?offline')throw Error('fixture: permissions API unavailable');
     if(p==='/api/admin/users/lab/permissions')return {success:true,userId:'lab',global:!location.search,
       permissions:location.search==='?denied'?[]:['hotspot.view','hotspot.manage']};
     window.profileRequests=(window.profileRequests||0)+1;
     if(p.includes('/impact?'))return {updatedAt:'now',name:'باقة',snapshot:'abc',local:2,total:0,active:0,sold:0,waiting:0,paused:0,expired:0,orders:0,speed:'2M/2M',sellingPrice:200};
     if(o.method==='DELETE'&&p.endsWith('expectedImpact=abc'))window.deleted=true;
     if(o.method==='PUT'&&JSON.parse(o.body).expectedImpact==='abc')window.edited=true;
     return {};
   }
  `,
  'next/link':"import React from 'react';export default function Link({children,href,...props}){return React.createElement('a',{href,...props},children)}",
  '@/hooks/useTheme':"export const useTheme=()=>({theme:'light',setTheme:()=>{},resolvedTheme:'light'});",
};
const bundle=await build({
  stdin:{contents:"import {createRoot} from 'react-dom/client';import Page from './src/app/admin/hotspot/profile/page';createRoot(document.getElementById('root')).render(<Page/>);",resolveDir:frontend,loader:'tsx'},
  bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',
  tsconfig:path.join(frontend,'tsconfig.json'),
  define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_API_URL':'""','process.env':'{}'},
  plugins:[{name:'fixture-apis',setup(b){
    b.onResolve({filter:/.*/},args=>Object.hasOwn(fixtures,args.path)?{path:args.path,namespace:'fixture'}:null);
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:fixtures[args.path],loader:'js',resolveDir:frontend}));
  }}],
});
const dir=path.join(frontend,'.next/static/chunks');
const styles=process.env.PROFILE_LAB_CSS?[process.env.PROFILE_LAB_CSS]:(await readdir(dir,{recursive:true})).filter(p=>p.endsWith('.css'));
assert.ok(styles.length,'Build the frontend to generate CSS first.');
const css=(await Promise.all(styles.map(p=>readFile(path.resolve(dir,p),'utf8')))).join('\n');
const server=createServer((req,res)=>{
  if(req.url==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(bundle.outputFiles[0].text);}
  if(req.url==='/style.css'){res.writeHead(200,{'content-type':'text/css'});return res.end(css);}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
  res.end('<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
try{
  for(const width of [360,393,1440]){
    const page=await browser.newPage({viewport:{width,height:900}});

    page.setDefaultTimeout(4500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const confirmations=[];
    page.on('dialog',d=>{confirmations.push(d.message());d.accept()});
    await page.route('**/api/voucher-templates',r=>r.fulfill({json:[]}));
    await page.goto('http://127.0.0.1:'+server.address().port);
    if(width<500) await page.getByText('بطاقات',{exact:true}).click();
    await page.getByTitle('تعديل الباقة').filter({visible:true}).first().click();
    await page.locator('button[type=submit]').click();
    await page.waitForFunction(()=>window.edited);
    await page.getByTitle('حذف الباقة').filter({visible:true}).first().click();
    await page.waitForFunction(()=>window.deleted);
    assert.equal(confirmations.length,2);
    assert.ok(confirmations.every(x=>x.includes('النشطة 2')));
    console.log('PASS',width,'confirmed counts, speed, price and guarded delete.');
    for (const role of ['limited','denied','offline']) {
      await page.goto('http://127.0.0.1:'+server.address().port+'/?'+role);
      if(role==='limited'){
        await page.getByText('الباقات متاحة للعرض فقط ضمن صلاحياتك.').waitFor();
        if(width<500) await page.getByText('بطاقات',{exact:true}).click();
        await page.getByText('باقة',{exact:true}).filter({visible:true}).first().waitFor();
      } else {
        await page.getByRole('alert').filter({hasText:'لا تملك صلاحية عرض الباقات.'}).waitFor();
        assert.equal(await page.getByText('باقة',{exact:true}).count(),0);
      }
      for (const title of ['تعديل الباقة','حذف الباقة','مزامنة الراوتر المحلي','مزامنة الباقات إلى الراوترات المحلية'])
        assert.equal(await page.getByTitle(title).count(),0);
      assert.equal(await page.getByText('hotspot.addProfile',{exact:true}).count(),0);
      assert.equal(await page.locator('a[href*="owner-plans"]').count(),0);
      assert.equal(await page.getByText('(technical-group)',{exact:true}).count(),0);
      assert.equal(await page.getByText('hotspot.costPrice',{exact:true}).count(),0);
      assert.equal(await page.evaluate(()=>window.profileRequests??0),0);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'scoped management, denied profile view and missing permissions API, no impact or write requests');
    await page.close()
  }
}finally{await browser.close();server.close()}
