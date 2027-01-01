// Browser + isolated MariaDB service harness. No requests leave the intercepted test origin.
const {chromium}=require('playwright');
const {build}=require('esbuild');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
module.exports=async function run({list,execute,balance}) {
  const root=path.resolve(__dirname,'..');
  const out=process.env.VOUCHER_TEST_SHOTS;
  const css=fs.readFileSync(process.env.OWNERS_CSS,'utf8');
  const fixtures={
    '@/app/admin/admin-context':"export const useAdminPermissions=()=>['vouchers.view','vouchers.delete','vouchers.print','hotspot.view','hotspot.manage'];",
    'next-auth/react':'export const useSession=()=>({data:{user:{id:"root",role:"SUPER_ADMIN"}}});',
    'next/link':"import React from 'react';export default function Link({children,href}){return React.createElement('a',{href},children)}",
    '@/hooks/useTheme':"export const useTheme=()=>({theme:'light',setTheme:()=>{},resolvedTheme:'light'});",
    '@/hooks/useSSE':'export const useSSE=()=>{};',
    '@/lib/api':`export const buildUrl=p=>p;export const apiAdmin=async(p,o)=>{const res=await fetch(p,o);if(!res.ok)throw Error("declined");return res.json()};`,
    '@/lib/api/hooks':`
      import {useState,useEffect} from 'react';
      export const useQueryClient=()=>({invalidateQueries:()=>{}});
      export function useApiQuery(p,o){
        const [data,set]=useState(null),[tick,inc]=useState(0),[busy,wait]=useState(false);
        const key=JSON.stringify(o?.params || {});
        useEffect(()=>{
          if(p!=='/api/hotspot/voucher')return;
          const ac=new AbortController();wait(true);
          fetch(p+'?'+new URLSearchParams(JSON.parse(key)),{signal:ac.signal}).then(r=>r.json()).then(d=>{if(!ac.signal.aborted){set(d);wait(false)}}).catch(()=>{});
          return ()=>ac.abort();
        },[p,key,tick]);
        return {data:p==='/api/hotspot/voucher'?data:p==='/api/voucher-templates'?[]:p==='/api/network/routers'?{routers:[{id:'r',name:'اختبار'}]}:{},isLoading:!data&&p==='/api/hotspot/voucher',isFetching:busy,refetch:()=>inc(x=>x+1)};
      }`
  };
  async function bundle(before) {
    const output=await build({
      stdin:{contents:"import {createRoot} from 'react-dom/client';import Page from './src/app/admin/hotspot/voucher/page';createRoot(document.getElementById('root')).render(<Page/>);",resolveDir:root,loader:'tsx'},
      bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',
      tsconfig:path.join(root,'tsconfig.json'),
      define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_API_URL':'""'},
      plugins:[{name:'isolated',setup(b){
        b.onResolve({filter:/.*/},a=>Object.hasOwn(fixtures,a.path)?{path:a.path,namespace:'fixture'}:null);
        b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:fixtures[a.path],loader:'js',resolveDir:root}));
        if(before)b.onLoad({filter:/voucher\/(page|_components\/Voucher(Balance|Access))\.tsx$|components\/Pagination\.tsx$/},a=>({
          contents:execFileSync('git',['show','d846c60734c932d574ca52f3ebb8c1a52eef7de7:frontend/'+path.relative(root,a.path)],{cwd:root,encoding:'utf8'}),
          loader:'tsx',resolveDir:path.dirname(a.path),
        }));
      }}],
    });
    return output.outputFiles[0].text;
  }
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const errors=[];
  const p=await browser.newPage({viewport:{width:1920,height:900}});
  p.setDefaultTimeout(15000);
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,100))});
  let reads=0, writes=0;
  const base='https://lab.invalid';
  await p.route('**/*',async route=>{
    const q=route.request(), url=new URL(q.url());
    if(url.origin!==base)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body><div id="root"></div></body></html>'});
    const api='/api/hotspot/voucher';
    if(url.pathname===api){
      const params=Object.fromEntries(url.searchParams);
      const data=await list({...params,page:Number(params.page),limit:Number(params.limit)});
      for(const row of data.vouchers){row.code='•••• '+row.id;row.password=null}
      return route.fulfill({json:data});
    }
    if(url.pathname===api+'/removal'){
      const data=q.postDataJSON();
      if(data.action==='confirm')writes++;
      return route.fulfill({json:await execute(data)});
    }
    if(url.pathname.startsWith(api+'/')){
      reads++;
      const id=url.pathname.split('/').at(-1);
      return route.fulfill({json:{balance:{...await balance(id),code:'•••• '+id}}});
    }
    return route.abort();
  });
  const shot=async name=>p.screenshot({path:path.join(out,name+'.png')});
  const button=name=>p.getByRole('button',{name,exact:true});
  const render=async old=>{
    await p.goto(base);
    await p.addScriptTag({content:await bundle(old)});
    await p.locator('tbody tr').first().waitFor();
    await p.locator('thead').evaluate(el=>el.scrollIntoView({block:'start'}));
  };
  try{
    if(process.env.VOUCHER_COMPARE_BASE==='yes'){
      await render(true);
      assert.equal(await p.locator('thead th').count(),14);
      await shot('before');
    }
    await render(false);
    const stock=p.locator('[data-voucher-stock]');
    const table=p.locator('table').last();
    const first=table.locator('tbody tr').first();
    assert.equal(await table.locator('thead th').count(),15);
    assert.equal(await first.locator('td').count(),15);
    assert.equal(await first.locator('td').nth(9).getByRole('button',{name:'رصيد الكرت'}).count(),1);
    assert.equal(await first.locator('td').nth(10).getByRole('button',{name:'إيقاف أو تعليق'}).count(),1);
    const size=stock.locator('select').filter({has:p.locator('option[value="1000"]')});
    const change=async (value,count)=>{
      await size.selectOption(String(value));
      await p.waitForFunction(n=>document.querySelectorAll('tbody tr').length===n && document.querySelector('[data-voucher-stock]').ariaBusy==='false',count);
    };
    await change(500,500);
    await button('تحديد الصفحة').click();
    assert.equal(await stock.locator('[data-selected]').innerText(),'500');
    await button('تحديد المتاح فقط').click();
    assert.equal(await stock.locator('[data-selected]').innerText(),'453');
    await change(1000,1000);
    assert.equal(await stock.locator('[data-selected]').innerText(),'0');
    assert.equal(reads,0);
    await change(50,50);
    await first.getByRole('button',{name:'رصيد الكرت'}).click();
    const dialog=p.getByRole('dialog');
    await dialog.getByText('•••• v37',{exact:true}).waitFor();
    assert.equal(reads,1);assert.equal(writes,0);
    assert.equal(await stock.locator('[data-selected]').innerText(),'0');
    await shot('balance');
    await p.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    for (const width of [360,390,412,768,1280,1920]){
      await p.setViewportSize({width,height:900});
      for(const dark of [false,true]){
        await p.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);
        for(const mode of ['جدول','بطاقات']){
          await button(mode).click();
          await stock.evaluate(el=>el.scrollIntoView({block:'start'}));
          const layout=await stock.evaluate(el=>{
            const width=document.documentElement.clientWidth;
            const controls=[...el.querySelectorAll('button[title="التالية"],button[title="الأخيرة"],button[title="الأولى"],button[title="السابقة"],select')].filter(e=>e.offsetWidth);
            return {extra:document.documentElement.scrollWidth-width,clipped:controls.filter(e=>e.getBoundingClientRect().left<0||e.getBoundingClientRect().right>width).length};
          });
          assert.deepEqual(layout,{extra:0,clipped:0},JSON.stringify({width,dark,mode,layout}));
          if(width===390&&dark&&mode==='بطاقات')await shot('cards-phone');
          if(width===1920&&!dark&&mode==='جدول')await shot('after');
          if(width===390&&!dark&&mode==='جدول')await shot('table-phone');
        }
      }
      console.log('PASS browser RTL light/dark table/cards navigation',width);
    }
    await button('جدول').click();
    await p.setViewportSize({width:1280,height:900});
    await button('معاينة إزالة المنتهية (37)').click();
    await button('تأكيد إزالة 37 كرت').waitFor();
    await shot('preview');
    await button('تراجع').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(writes,0);
    for(const [select,id] of [[p.locator('select[aria-label="الشبكة"]:visible'),'n'],
      [p.locator('select:visible').filter({has:p.locator('option[value="r"]')}).first(),'r']]){
      await button('تحديد الصفحة').click();
      assert.notEqual(await stock.locator('[data-selected]').innerText(),'0');
      await select.selectOption(id);
      await p.waitForFunction(()=>document.querySelector('[data-selected]')?.innerText==='0' &&
        document.querySelector('[data-voucher-stock]')?.ariaBusy==='false');
    }
    await button('تحديد الصفحة').click();
    assert.notEqual(await stock.locator('[data-selected]').innerText(),'0');
    await p.locator('input[type="text"]:visible').first().fill('sim9500');
    await table.getByText('•••• v9500',{exact:true}).waitFor();
    await p.waitForFunction(()=>document.querySelectorAll('tbody tr').length===1 && document.querySelector('[data-voucher-stock]').ariaBusy==='false');
    assert.equal(await stock.locator('[data-selected]').innerText(),'0');
    console.log('PASS A12 A13 A14 selection reset by network, router and search');
    await button('تحديد الصفحة').click();
    await button('إزالة المحدد (1)').click();
    await button('تأكيد إزالة 1 كرت').click();
    await dialog.getByText('المتبقي من المجموعة في المخزون 0').waitFor();
    assert.equal(writes,1);
    assert.equal((await list({search:'sim9500'})).total,0);
    console.log('PASS browser explicit single confirmation committed, refreshed and no longer in stock');
    assert.deepEqual(errors,[]);
    console.log('PASS browser 01, 18–25 15 cells, zero prefetch, one lazy lookup, no write, expired preview');
  }finally{await browser.close()}
};
