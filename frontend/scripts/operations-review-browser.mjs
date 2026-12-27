// Render two isolated Arabic layouts from the same non-production fixture.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const out=resolve(process.argv[3] || '/tmp/radius-designs');
await mkdir(out,{recursive:true});
const bundle=await build({entryPoints:['frontend/src/lib/operations-review.ts'],bundle:true,write:false,format:'iife',globalName:'review'});
const source=`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>حضرموت · معاينة غرفة العمليات</title>
<style>
*{box-sizing:border-box}body{--bg:#f0f5f6;--ink:#103451;--panel:#fff;--brand:#005851;--line:#b4c9d0;--warning:#932f10;background:var(--bg);color:var(--ink);font:17px/1.8 Tahoma,Arial;margin:0;padding:clamp(12px,3vw,54px)}
body.dark{--bg:#061927;--panel:#102b3e;--ink:#e3f1fa;--brand:#7be4d3;--warning:#ffb990;--line:#547385}
main{margin:auto;max-width:1220px}button{border-radius:9px;border:1px solid var(--line);background:var(--panel);color:inherit;font:inherit;cursor:pointer;min-height:46px;padding:5px 15px}
header,nav,footer{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px}
header{border-bottom:3px solid var(--brand);padding-bottom:15px}small{color:var(--brand);font-weight:bold}h1,h2,p{margin:5px 0 13px}h1{font-size:clamp(24px,3vw,46px)}h2{font-size:1.06em}
article{border:1px solid var(--line);background:var(--panel);border-radius:18px;padding:clamp(14px,2vw,32px);min-width:0}
section{display:grid;grid-template-columns:1.2fr 1fr;gap:18px;margin:20px 0}strong{display:block;color:var(--brand);font-size:1.9em;line-height:1.5}summary{min-height:46px;cursor:pointer;font-weight:bold;color:var(--warning)}ul{padding-inline-start:24px}
.list section{display:block}.list article{border-width:0 5px 1px 0;border-radius:0;display:grid;grid-template-columns:1fr 2fr;align-items:start}.list h2{color:var(--brand)}.list h1{font-size:26px}
:focus-visible{outline:3px solid var(--brand);outline-offset:3px}
@media(max-width:720px){section,.list article{display:block}article{margin-top:14px}}
@media(min-width:1800px){body{font-size:1.35vw}main{max-width:90vw}}
</style><main>
<header><div><small>حضرموت راديوس · مختبر التصميم</small><h1>غرفة العمليات</h1></div>
<nav><button id="layout">عرض السجل</button><button id="theme">تبديل المظهر</button><button id="connection">محاكاة فقد الاتصال</button></nav></header>
<p role="status" id="status">بيانات تجريبية ثابتة · موقع واحد · بتوقيت عدن · للقراءة فقط</p>
<section id="report">
<article><h2>انقطاع الوصلة الرئيسية</h2><div><details open><summary id="root"></summary><p id="symptoms"></p></details><p id="hint"></p></div></article>
<article><h2>الإيراد المعترف به</h2><div><strong id="revenue"></strong><p>مقابل 100,000 ريال في الفترة السابقة</p><p>انخفاض المبيعات 10,000 وارتفاع المرتجعات 5,000</p></div></article>
<article><h2>الربح التشغيلي للموقع</h2><div><strong id="profit"></strong><p>مثال مستقل بإيراد 100,000 ريال وتكلفة مباشرة 30,000 وحصة اشتراك 40,000</p></div></article>
<article><h2>قيود الصيانة</h2><div><b>التحديث موقوف</b><ul id="blocked"></ul></div></article>
</section><footer><small>توقع السعة غير متاح لعدم اكتمال السجل</small>نموذج للتقييم · غير متصل بالمعدات</footer></main>
<script>${bundle.outputFiles[0].text}
const byId=id=>document.getElementById(id);
const outage={site:'A',at:1,id:'الربط الخارجي',state:'down'};
const result=review.incidents([outage,...['القطاع الشرقي','القطاع الغربي'].map(id=>({...outage,id,parent:outage.id}))],'A',['A'],2).incidents[0];
byId('root').textContent=result.id+' · '+result.children.length+' قطاعات متأثرة';
byId('symptoms').textContent=result.children.join('، ');byId('hint').textContent=result.explanation;
const change=review.explain({sales:100000,refunds:0},{sales:90000,refunds:5000});
byId('revenue').textContent=change.current.toLocaleString('en')+' ريال · انخفاض '+Math.abs(change.percent)+'٪';
const margin=review.profit(100000,30000,review.allocate(60000,[2,1])[0]);
byId('profit').textContent=margin.value.toLocaleString('en')+' ريال · '+margin.margin+'٪';
review.maintenanceBlockers({compatible:true,disk:true,window:true,rollback:true}).forEach(text=>{const item=document.createElement('li');item.textContent=text;byId('blocked').append(item)});
byId('layout').onclick=()=>{byId('layout').textContent=document.body.classList.toggle('list')?'عرض البطاقات':'عرض السجل'};
byId('theme').onclick=()=>document.body.classList.toggle('dark');
byId('connection').onclick=()=>{const offline=byId('report').style.display!=='none';byId('report').style.display=offline?'none':'';byId('status').textContent=offline?'انقطع الاتصال. لا تتوفر حالة حالية.':'بيانات تجريبية ثابتة · موقع واحد · بتوقيت عدن · للقراءة فقط';byId('connection').textContent=offline?'استعادة العرض':'محاكاة فقد الاتصال'};
</script></html>`;
await writeFile(resolve(out,'operations-ar.html'),source);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
try {
 for (const width of [360,768,1440,1920,3840]) {
  const page=await browser.newPage({viewport:{width,height:width===3840?2160:1080}});
  await page.setContent(source);
  assert.match(await page.locator('#revenue').innerText(),/85,000/);
  for (const style of ['cards','list']) {
   for (const mode of ['light','dark']) {
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    if (width===1440) await page.screenshot({path:resolve(out,style+'-'+mode+'.png'),fullPage:true});
    await page.click('#theme');
   }
   await page.click('#layout');
  }
  await page.click('#connection');
  assert.equal(await page.locator('#report').isVisible(),false);
  await page.click('#connection');
  assert.equal(await page.locator('#report').isVisible(),true);
  await page.close();
  console.log('PASS',width,'two layouts, two themes, disconnect and restore');
 }
} finally {await browser.close()}
