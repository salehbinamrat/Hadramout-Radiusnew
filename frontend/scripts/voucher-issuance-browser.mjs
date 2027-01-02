// Exercise the actual page and request assembly against an in-browser receipt fixture.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';

const frontend = path.resolve(process.argv[2] || '.', 'frontend');
const fixtures={
  '@/app/admin/admin-context':"export const useAdminPermissions=()=>location.search==='?denied'?[]:location.search==='?view'?['vouchers.view']:['vouchers.view','vouchers.generate','vouchers.print','hotspot.view','hotspot.manage'];",
  '@/lib/api/hooks':`
    export function useApiQuery(p) {
      const data=p==='/api/hotspot/profiles' ? {profiles:[{id:'m07',name:'باقة تجريبية',sellingPrice:200}]} :
        p==='/api/hotspot/voucher/scope'?{routers:[{id:'nas',name:'الشبكة',linked:true}],system:false}:p==='/api/network/routers'?{routers:[{id:'nas',name:'الشبكة',isActive:true,authMode:'radius'}]} : p==='/api/voucher-templates'?[] : p==='/api/hotspot/voucher' && location.search==='?access' ?
          {total:1,totalPages:1,vouchers:[{id:'card1',code:'LAB',profile:{name:'باقة'},createdAt:'2026-01-01T00:00:00',
            status:'ACTIVE',pauseRevision:0,...JSON.parse(sessionStorage.getItem('access')||'{}')}]} : {};
      return {isLoading:false, data, refetch:async()=>{}};
    }
    export const useQueryClient=()=>({invalidateQueries:()=>{}});
  `,
  '@/lib/api':`
    export const buildUrl=p=>p;
    export const apiAdmin=async(p,o)=>{
      if(p==='/api/hotspot/voucher/issue/pdf'){
        const review=JSON.parse(o.body);
        if(review.action!=='layout'||review.quantity!==4000||review.routerId!=='nas')throw Error('Unexpected print scope');
        return {stamp:'b'.repeat(64),template:'قالب مختبري',profile:'باقة تجريبية',price:200,width:50,height:19,cols:4,rows:15,capacity:60,pages:67,last:40};
      }
      if(p==='/api/hotspot/voucher/scope'){
        const request=JSON.parse(o.body);
        if(request.kind!=='routers'||JSON.stringify(request.ids)!=='["nas"]') throw Error('Unexpected scope');
        return {digest:'a'.repeat(64),primaryRouter:'nas',extra:[],networks:[],pending:[],snapshot:[{name:'الشبكة'}],label:'خاص براوتر الشبكة فقط'};
      }
      if(p==='/api/hotspot/voucher/import'){
        const b=o.body;
        const text=b.get('text')??await b.get('file').text();
        if(text!=='00019\\n00020'||b.get('profileId')!=='m07'||b.get('routerId')!=='nas') throw Error('wrong source');
        const receipt={batchCode:'IMPORT-browser',count:2};
        if(b.get('action')==='preview'){
          return {...receipt,saved:false,profile:'باقة تجريبية',router:'الشبكة',total:2,
            passwords:0,usernameOnly:0,repeated:0,ignored:0,occupied:0,skippedLines:[],
            sample:[{line:1,suffix:'019',length:5}],snapshot:'server-review'};
        }
        if(b.get('action')!=='commit'||b.get('batchCode')!==receipt.batchCode||b.get('snapshot')!=='server-review')
          throw Error('unconfirmed import');
        window.imported=(window.imported||0)+1;
        return {...receipt,saved:true};
      }
      if(p==='/api/hotspot/voucher/access'){
        const b=JSON.parse(o.body);
        const state=JSON.parse(sessionStorage.getItem('access')||'{}');
        if(b.id!=='card1'||b.revision!==(state.pauseRevision??0)||b.reason!=='اختبار')throw Error('stale');
        const pause=b.action==='pause';
        sessionStorage.setItem('access',JSON.stringify({pauseRevision:b.revision+1,pausedAt:pause?'2026-01-02':null,
          pauseFreeze:pause,frozenMs:3600000,disconnectState:'confirmed'}));
        return {paused:pause,revision:b.revision+1,remaining:0}
      }
      if(p!=='/api/hotspot/voucher/issue/part'||o.method!=='POST') throw Error('Unexpected request');
      const body=JSON.parse(o.body);
      const requests=JSON.parse(sessionStorage.getItem('requests')||'[]');
      requests.push(body);
      sessionStorage.setItem('requests',JSON.stringify(requests));
      if(requests.length===2) throw Error('انقطع الاتصال أثناء تأكيد الجزء الثاني');
      const issued=body.part*2000;
      return {...body, count:body.quantity, issued, remaining:4000-issued, replayed:requests.length===3};
    };
  `,
  '@/hooks/useSSE':'export const useSSE=()=>{};',
  'next-auth/react':'export const useSession=()=>({data:{user:{id:"operator1"}}});',
  'next/link':"import React from 'react';export default function Link({children,href,...props}){return React.createElement('a',{href,...props},children)}",
  '@/hooks/useTheme':"export const useTheme=()=>({theme:'light',setTheme:()=>{},resolvedTheme:'light'});",
};
const bundle=await build({
  stdin:{contents:"import {createRoot} from 'react-dom/client';import Page from './src/app/admin/hotspot/voucher/page';import {useEffect} from 'react';import {registerGlobalConfirm} from '@/lib/sweetalert';import {CyberToastProvider,useToast} from '@/components/cyberpunk/CyberToast';function App(){const {confirm}=useToast();useEffect(()=>registerGlobalConfirm(confirm),[confirm]);return <Page/>;}createRoot(document.getElementById('root')).render(<CyberToastProvider><App/></CyberToastProvider>);",resolveDir:frontend,loader:'tsx'},
  bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',
  tsconfig:path.join(frontend,'tsconfig.json'),
  define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_API_URL':'""'},
  plugins:[{name:'fixture-apis',setup(b){
    b.onResolve({filter:/.*/},args=>Object.hasOwn(fixtures,args.path)?{path:args.path,namespace:'fixture'}:null);
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:fixtures[args.path],loader:'js',resolveDir:frontend}));
  }}],
});
const dir=path.join(frontend,'.next/static/chunks');
const styles=(await readdir(dir,{recursive:true})).filter(p=>p.endsWith('.css'));
assert.ok(styles.length,'Build the frontend to generate CSS first.');
const css=(await Promise.all(styles.map(p=>readFile(path.join(dir,p),'utf8')))).join('\n');
const server=createServer((req,res)=>{
  if(req.url==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(bundle.outputFiles[0].text);}
  if(req.url==='/style.css'){res.writeHead(200,{'content-type':'text/css'});return res.end(css);}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
  res.end('<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
try{
  for(const width of [393,1440]){
    const page=await browser.newPage({viewport:{width,height:900}});
    const errors=[];
    const pdf=[];
    const shot=async name=>{if(process.env.PLAN_SHOTS)await page.screenshot({path:path.join(process.env.PLAN_SHOTS,name+'-'+width+'.png'),animations:'disabled'});};
    if(width===393) await page.addInitScript(()=>{window.open=()=>null});
    await page.route('**/api/hotspot/voucher/issue/pdf',async route=>{
      pdf.push(route.request().postDataJSON());
      if(pdf.length===3)return route.fulfill({status:401,contentType:'text/html',body:'<html>login</html>'});
      if(pdf.length===4)return route.fulfill({contentType:'application/pdf',body:'<html>login</html>'});
      await route.fulfill({contentType:'application/pdf',body:'%PDF-1.4\n%%EOF'});
    });
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    const base = 'http://127.0.0.1:' + server.address().port;
    await page.goto(base + '?denied');
    await page.getByText(/عرض الكروت يتطلب/).waitFor();
    await page.goto(base + '?view');
    await page.getByText(/إصدار الكروت يتطلب/).waitFor();
    assert.equal(await page.getByRole('button',{name:'إضافة مجموعة'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'استيراد الكروت'}).count(),0);
    await page.goto(base);
    await page.getByRole('button',{name:'استيراد الكروت'}).click();
    const importer=page.getByRole('dialog');
    await importer.getByRole('combobox').first().selectOption('m07');
    if (width===393) {
      await importer.getByRole('button',{name:'لصق الكروت'}).click();
      await importer.locator('textarea').fill('00019\n00020');
    } else {
      await importer.locator('input[type=file]').setInputFiles({name:'cards.csv',mimeType:'text/csv',buffer:Buffer.from('00019\n00020')});
    }
    await importer.getByRole('button',{name:'معاينة الكروت'}).click();
    await importer.getByText('مراجعة الدفعة').waitFor();
    assert.equal(await importer.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    assert.equal(await page.evaluate(()=>window.imported),undefined);
    assert.ok(!(await importer.innerText()).includes('00019'));
    await importer.getByRole('button',{name:'تعديل'}).click();
    await importer.getByRole('button',{name:'معاينة الكروت'}).click();
    await importer.getByRole('button',{name:'استيراد 2 كرت'}).click();
    await page.waitForFunction(()=>window.imported===1);
    await importer.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>Object.values(localStorage).some(value=>value.includes('00019'))),false);
    console.log('PASS: '+width+'px import review, edit and confirm.');
    await page.goto(base);
    await page.getByRole('button',{name:'إضافة مجموعة'}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByText(/خدمة الإصدار الحالية لا تفرض الربط/).waitFor();
    await dialog.getByRole('combobox').first().click();
    await page.getByRole('option',{name:/باقة تجريبية/}).click();
    await dialog.getByRole('checkbox',{name:'الشبكة',exact:true}).check();
    await dialog.locator('input[max="25000"]').fill('4000');
    await dialog.locator('button[type=submit]').click();
    const confirm=page.getByRole('button',{name:'تأكيد الإصدار',exact:true});
    const preview=page.getByText(/67 صفحة · الأخيرة 40/);
    await preview.waitFor();
    assert.match(await preview.textContent(),/خاص براوتر الشبكة فقط/);
    await shot('pages');
    if(width===1440){
      // Dispatch both activations before the browser can paint a disabled state.
      await confirm.evaluate(button=>{button.click();button.click();});
    }else await confirm.click();
    await page.getByText('انقطع الاتصال أثناء تأكيد الجزء الثاني').waitFor();
    assert.equal(pdf.length,0);
    await page.reload();
    const popup=width===1440?page.waitForEvent('popup'):null;
    await page.getByRole('button',{name:'استئناف الدفعة'}).click();
    if(popup)await (await popup).close();
    await page.getByText('تم إنشاء الكروت بنجاح!').waitFor();
    const calls=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('requests')));
    assert.ok(calls.every(c=>c.printLayout.stamp==='b'.repeat(64)));
    assert.ok(calls.every(c=>c.routerId==='nas'&&c.scopeIntent.kind==='routers'&&c.scopeDigest==='a'.repeat(64)));
    await page.getByText('فتح PDF',{exact:true}).waitFor();
    assert.deepEqual(pdf,[{batchCode:calls[0].batchCode,profileId:'m07',totalQuantity:4000,templateId:null}]);
    await page.getByText('تم إنشاء الكروت بنجاح!').waitFor({state:'hidden'});
    await shot('issued');
    await page.getByText('تجهيز PDF لنفس الكروت').click();
    assert.ok(calls.every(c=>c.routerId==='nas'&&c.scopeIntent.kind==='routers'&&c.scopeDigest==='a'.repeat(64)));
    await page.getByText('فتح PDF',{exact:true}).waitFor();
    assert.equal(pdf.length,2);
    assert.deepEqual({...pdf[0],reprint:true},pdf[1]);
    for(const msg of [/تعذر التحقق من الجلسة/,/لم يصل ملف PDF صالح/]){
      await page.getByText('تجهيز PDF لنفس الكروت').click();
      await page.getByRole('alert').filter({hasText:msg}).waitFor();
      assert.equal(await page.getByText('فتح PDF',{exact:true}).count(),0);
    }
    await page.getByText('تجهيز PDF لنفس الكروت').click();
    await page.getByText('فتح PDF',{exact:true}).waitFor();
    assert.equal(pdf.length,5);
    assert.ok(pdf.slice(1).every(row=>row.batchCode===pdf[0].batchCode&&row.reprint));
    console.log('PASS J01-J03 J05 J06 '+width+'px recovery, blocked/closed popup, session expiry and false PDF without additional issue');
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('requests')).length),3);
    assert.deepEqual(calls.map(c=>c.part),[1,2,2]);
    assert.equal(new Set(calls.map(c=>c.batchCode)).size,1);
    if(width===1440)console.log('PASS J04 two same-frame confirmations, one batch, only the unacknowledged part replayed');
    assert.ok(calls.every(c => !('lockMac' in c)));
    assert.deepEqual(calls[1],calls[2]);
    assert.equal(calls[0].batchCode,calls[2].batchCode);
    assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('voucher-issue-v1:')).length),0);
    await page.goto(base+'?access');
    await page.getByRole('button',{name:'إيقاف أو تعليق'}).first().click();
    const pause=page.getByRole('button',{name:'تأكيد تعليق وتجميد المدة'});
    assert.ok(await pause.isDisabled());
    await page.getByLabel('سبب الإجراء').fill('اختبار');
    await pause.click();
    await page.waitForFunction(()=>sessionStorage.getItem('access')!==null);
    await page.reload();
    await page.locator('summary').filter({hasText:'معلّق'}).first().click();
    await page.getByText('01:00:00',{exact:true}).filter({visible:true}).first().waitFor();
    await page.getByLabel('إدارة الإيقاف').first().selectOption('resume');
    await page.getByLabel('سبب الإجراء').fill('اختبار');
    await page.getByRole('button',{name:'تأكيد إعادة التفعيل'}).click();
    await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('access')).pauseRevision===2);
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('access')).pausedAt),null);
    console.log('PASS: '+width+'px required reason, stored frozen balance and resume.');
    await page.evaluate(()=>sessionStorage.setItem('access',JSON.stringify({
      status:'WAITING',pausedAt:'2026-01-02',expiresAt:'2026-01-03T00:00:00',firstLoginAt:null,
      pauseFreeze:true,frozenMs:null,remainingAtPauseMs:3600000,disconnectState:'idle'
    })));
    await page.reload();
    await page.locator('summary').filter({hasText:'معلّق'}).first().click();
    await page.getByText('تاريخ الانتهاء ثابت',{exact:true}).filter({visible:true}).first().waitFor();
    assert.equal(await page.getByText('01:00:00',{exact:true}).filter({visible:true}).count(),0);
    console.log('PASS: '+width+'px pre-activation cutoff remains fixed.');
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS: '+width+'px RTL, lost part 2 acknowledgement, refresh, identical retry, completion and local draft removal.');
  }
} finally {
  await browser.close();
  server.close();
}
