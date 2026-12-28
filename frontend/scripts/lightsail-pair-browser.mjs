// Run like the existing browser fixtures, with Playwright and esbuild available.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const frontend=path.resolve(process.argv[2] || '.', 'frontend');
const bundle=await build({
  stdin:{contents:[
    "import {createRoot} from 'react-dom/client'",
    "import {CloudGatewayPanel} from './src/components/network/CloudGatewayPanel'",
    "createRoot(document.getElementById('root')).render(<CloudGatewayPanel/>)",
  ].join(';'),resolveDir:frontend,loader:'tsx'},
  bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',outfile:'panel.js',
  define:{'process.env':'{}'},
  plugins:[{name:'fixture',setup(builder){
    builder.onResolve({filter:/^@\/lib\/api$/},()=>({path:'sites',namespace:'fixture'}));
    builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
      window.siteReads=0; window.jobs=[];
      export async function apiAdmin(path,options) {
        if(path==='/api/admin/system/health-center'){
          if(window.denyRead)return {scope:{isGlobal:false}};
          return {scope:{isGlobal:true},checkedAt:'2026-12-27T00:00:00Z',
            cloud:{host:{mode:'aws',publicWeb:true,publicApi:false,certificateDays:window.rejectTLS?null:4,certificateStatus:window.rejectTLS?'rejected':'verified',interfaces:1}},
            resources:{cpuCores:2,loadAvg1m:0,ramUsedPercent:24,disk:null},
            services:{database:{status:'healthy',latencyMs:0},freeradius:{status:'degraded',activeSessionsTotal:null},
              backendApi:{version:'24.0.9'},backup:{filename:'PRIVATE',status:'success'}},routers:[{id:'PRIVATE'}]};
        }
        if(options?.method==='POST' && path.startsWith('/api/backup/')){
          window.jobs.push([path,JSON.parse(options.body)]);
          if(path==='/api/backup/create')return {success:true,encrypted:true};
          if(path==='/api/backup/drill')return {success:true,verifiedBytes:42,sha256:window.badProof?null:'a'.repeat(64),
            encrypted:true,scope:window.partial?'critical':'full',historyMatched:!window.legacy,
            counts:{subscribers:1,invoices:2,payments:1,transactions:1,cards:window.badCount?-1:2,sessions:window.partial?0:3},
            filename:'PRIVATE',schema:'b'.repeat(64)};
        }
        if(path!=='/api/network/remote-sites'||options)throw Error('unexpected action');
        window.siteReads++;
        return {sites:[3,4].map(slot=>({
          id:String(slot),slot,name:'الموقع '+slot,tunnelIp:'10.0.0.'+slot,routerOsVersion:'7',
          kind:'v7',status:'configured',snippets:{},lastHandshakeAgeSec:0,
          lastVerifiedAt:slot===3?'2020-01-01T00:00:00Z':null
        }))};
      }`}));
  }}],
});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
const host='8.8.4.4';
const plan={kind:'radiusplus-lightsail',version:1,host,port:'51820',subnet:'10.242.31.0/24'};
const json=data=>({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
try {
  for(const [width,dark,scale] of [[360,false,1],[360,true,1],[768,true,1],[1440,false,1],[768,false,2]]){
    const page=await browser.newPage({viewport:{width,height:920}});
    const requests=[],errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    page.setDefaultTimeout(5000);
    const file=ext=>bundle.outputFiles.find(f=>f.path.endsWith(ext)).text;
    await page.setContent('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;background:'+
      (dark?'#081621':'#f5f7f8')+';zoom:'+scale+'}#root{max-width:1040px;margin:auto}</style><body class="'+(dark?'dark':'')+'"><div id="root"></div></body></html>');
    await page.addStyleTag({content:file('.css')});
    await page.addScriptTag({content:file('.js')});
    const btn=name=>page.getByRole('button',{name,exact:true});
    const pair=page.locator('section.hr-pair');
    const field=name=>pair.getByLabel(name);
    const download=async name=>{
      const [artifact]=await Promise.all([page.waitForEvent('download'),btn(name).click()]);
      return {body:await readFile(await artifact.path(),'utf8'),file:artifact.suggestedFilename()};
    };
    await page.locator('.hr-gateway > summary').press('Enter');
    await btn('AWS Lightsail + Dell').press('Space');
    const load=field('استيراد خطة الربط');
    await load.setInputFiles(json({...plan,key:'DONT_ECHO'}));
    await pair.getByRole('alert').waitFor();
    assert.doesNotMatch(await pair.innerText(),/DONT_ECHO/);
    await load.setInputFiles(json(plan));
    await pair.getByText(/استُوردت الخطة/).waitFor();
    assert.equal(await field('عنوان IPv4 الثابت').inputValue(),host);
    assert.equal(await btn('تحميل قالب AWS').count(),0);
    await field('شبكات AWS').fill('172.20.0.0/16');
    await field('شبكات Dell').fill('10.242.31.128/25');
    await pair.getByText(/تتداخل شبكة النفق/).waitFor();
    assert.equal(await btn('تحميل قالب Dell').count(),0);
    await field('شبكات Dell').fill('١٩٢.١٦٨.١٥.٠/٢٤');
    assert.equal(await field('شبكات Dell').inputValue(),'192.168.15.0/24');
    const confirm=pair.getByRole('checkbox');
    assert.equal(await btn('تحميل قالب Dell').isDisabled(),true);
    await confirm.check();
    await pair.locator('summary').first().click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    if(process.env.RP_SCREENSHOTS){
      await page.screenshot({path:path.join(process.env.RP_SCREENSHOTS,'pair-'+width+'-'+dark+'-'+scale+'.png'),fullPage:true});
    }
    assert.deepEqual(JSON.parse((await download('حفظ الخطة على جهازي')).body),plan);
    const hub=await download('تحميل قالب AWS'),mini=await download('تحميل قالب Dell');
    assert.equal(hub.file,'hrwg-lightsail.conf.txt');
    assert.equal(mini.file,'hrwg-dell.conf.txt');
    assert.match(mini.body,/Endpoint = 8\.8\.4\.4:51820/);
    assert.doesNotMatch(hub.body,/Endpoint/);
    for(const {body} of [hub,mini]){
      assert.match(body,/PrivateKey = <LOCAL_PRIVATE_KEY>/);
      assert.doesNotMatch(body,/192\.168|172\.20|PostUp|\/0\b/);
    }
    const report=hub=>json({at:Math.floor(Date.now()/1000),version:1,local:'10.242.31.'+(hub?1:2),
      port:hub?51820:51000,forward:false,peers:[{allowed:['10.242.31.'+(hub?2:1)],age:2,rx:true,tx:true}]});
    await field('تقرير خادم Dell').setInputFiles(report(true));
    await pair.getByRole('alert').waitFor();
    await field('تقرير خادم Dell').setInputFiles(report(false));
    await field('تقرير بوابة AWS').setInputFiles(report(true));
    await pair.getByText(/مؤشرات النفق متطابقة/).nth(1).waitFor();
    await field('منفذ WireGuard').fill('51821');
    assert.equal(await pair.getByText(/مؤشرات النفق متطابقة/).count(),0);
    assert.equal(await confirm.isChecked(),false);
    await btn('بوابة ومواقع بعيدة').click();
    assert.equal(await pair.count(),0);
    assert.equal(await btn('+ راوتر WireGuard مباشر').isVisible(),true);
    await page.getByLabel('استضافة راديوس').selectOption('aws');
    await page.getByLabel('عنوان IPv4 العام الثابت').fill('٨.٨.٤.٤');
    await page.getByLabel('الشبكات الحالية لفحص التداخل').fill('١٧٢.٢٠.٠.٠/١٦');
    await btn('+ راوتر WireGuard مباشر').click();
    await page.getByLabel('اختر الجهاز').selectOption('site3');
    assert.match(await page.locator('.hr-gateway pre').innerText(),/RADIUS destination 10\.242\.31\.1 via source 10\.242\.31\.3/);
    const approve=page.getByRole('checkbox',{name:/راجعت الشبكات/});
    await approve.check();
    await btn('عرض جدول المواقع').click();
    await page.getByText(/مصدر NAS/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.doesNotMatch((await download('تنزيل قالب الجهاز')).body,/10\.242\.31\.2\b/);
    const at=Math.floor(Date.now()/1000);
    const input=page.locator('.hr-gateway input[type=file]');
    const group=['10.242.31.3'];
    const snapshot={version:2,at,local:'10.242.31.1',port:51820,forward:false,
      peers:[{allowed:group,age:3,rx:true,tx:true}]};
    const change=(mode,allowed,before=at-10)=>json({...snapshot,change:{mode,allowed,before}});
    await input.setInputFiles(json({...snapshot,version:1,forward:true}));
    await page.getByText(/التمرير مفعّل على خادم AWS/).waitFor();
    assert.equal(await page.getByText(/مؤشرات النفق متطابقة/).count(),0);
    await input.setInputFiles(change('rotate',group));
    await page.getByText(/مؤشرات النفق متطابقة/).waitFor();
    assert.equal(await page.getByText(/التمرير مفعّل على خادم AWS/).count(),0);
    await page.getByText(/رصد الفحص تبديل النظير/).waitFor();
    await input.setInputFiles(change('rotate',group,at-2));
    await page.getByText(/لا توجد مصافحة حديثة/).waitFor();
    assert.equal(await page.getByText(/رصد الفحص تبديل النظير/).count(),0);
    await input.setInputFiles(change('revoke',['10.242.31.4']));
    await page.getByText(/رصد الفحص إزالة النظير/).waitFor();
    await page.getByText(/لم تُثبت إزالة المسارات/).waitFor();
    assert.equal(await page.getByText(/مؤشرات النفق متطابقة/).count(),0);
    for(const [routeStatus,label] of [['present',/ما زال مسار عبر النفق/],['clear',/لم يُرصد في جداول/]]){
      await input.setInputFiles(json({...snapshot,version:3,change:{
        mode:'revoke',allowed:['10.242.31.4'],before:at-10,routeStatus,
      }}));
      await page.getByText(label).waitFor();
      assert.equal(await page.getByText(/مؤشرات النفق متطابقة/).count(),routeStatus==='clear'?1:0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.getByLabel('استضافة راديوس').selectOption('gateway');
    assert.equal(await approve.isChecked(),false);
    assert.equal(await btn('تنزيل قالب الجهاز').isDisabled(),true);
    assert.match(await page.locator('.hr-gateway pre').innerText(),/MINI_PUBLIC_KEY/);
    await btn('إضافة موقع بعيد').click();
    const selected=page.locator('.hr-remote-card.is-selected');
    await selected.waitFor();
    const wizard=page.locator('.hr-remote-wizard');
    const hosting=wizard.getByLabel('استضافة الموقع الجديد');
    assert.equal(await hosting.inputValue(),'hybrid');
    assert.equal(await wizard.getByLabel(/عنوان نفق خادم Dell/).count(),1);
    await hosting.selectOption('aws');
    assert.equal(await hosting.inputValue(),'aws');
    assert.equal(await wizard.getByLabel(/عنوان نفق خادم Dell/).count(),0);
    await hosting.selectOption('hybrid');
    assert.equal(await wizard.getByLabel(/عنوان نفق خادم Dell/).count(),1);
    await hosting.selectOption('aws');
    const transport=wizard.getByLabel(/إصدار MikroTik وطريقة الربط/);
    await transport.selectOption('any-relay');
    await wizard.getByLabel(/عنوان مصدر NAS للراوتر/).fill('192.168.5.1');
    const version=wizard.getByLabel(/رقم إصدار RouterOS/);
    await version.fill('5.26');
    assert.equal(await version.inputValue(),'5.26');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await transport.selectOption('v7');
    assert.equal(await version.inputValue(),'');
    assert.equal(await wizard.getByLabel(/عنوان مصدر NAS للراوتر/).count(),0);
    const ratios=await selected.evaluate(card=>{
      function luminance(color){
        const [r,g,b]=color.match(/\d+/g).map(channel=>{
          const n=Number(channel)/255;
          return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
        });
        return .2126*r+.7152*g+.0722*b;
      }
      const base=luminance(getComputedStyle(card).backgroundColor);
      return ['strong','small'].map(tag=>{
        const ink=luminance(getComputedStyle(card.querySelector(tag)).color);
        return (Math.max(base,ink)+.05)/(Math.min(base,ink)+.05);
      });
    });
    assert.ok(ratios.every(n=>n>=4.5),JSON.stringify({width,dark,ratios}));
    await page.getByText(/قراءة قديمة/).waitFor();
    await page.locator('.hr-remote-card').nth(1).press('Space');
    await page.getByText(/وقت القياس غير متاح/).waitFor();
    assert.equal(await selected.getAttribute('aria-pressed'),'true');
    assert.match(await selected.innerText(),/الموقع 4/);
    assert.equal(await page.evaluate(()=>window.siteReads),1);
    await btn('مراجعة التشغيل السحابي').click();
    await btn('فحص الخادم الآن').click();
    await page.getByText(/راجع التجديد فورًا/).waitFor();
    const health=await download('تنزيل تقرير منقّح');
    assert.match(health.body,/0 ms/);
    assert.doesNotMatch(health.body,/PRIVATE/);
    assert.match(health.body,/راجع العنوان العام/);
    assert.match(health.body,/موثوقة محليًا وتطابق النطاق/);
    await page.evaluate(()=>{window.rejectTLS=true;});
    await btn('فحص الخادم الآن').click();
    await page.getByText(/رُفضت الشهادة/).waitFor();
    const rejected=await download('تنزيل تقرير منقّح');
    assert.doesNotMatch(rejected.body,/موثوقة محليًا|راجع التجديد فورًا|PRIVATE/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    const backup=btn('إنشاء نسخة مشفّرة'),drill=btn('اختبار آخر نسخة');
    page.once('dialog',dialog=>dialog.dismiss());
    await backup.click();
    assert.deepEqual(await page.evaluate(()=>window.jobs),[]);
    page.once('dialog',dialog=>dialog.accept());
    await backup.click();
    await page.getByText(/تم إنشاء نسخة محلية/).waitFor();
    page.once('dialog',dialog=>dialog.accept());
    await drill.click();
    await page.getByText(/نجح التحقق في قاعدة معزولة/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.jobs),[
      ['/api/backup/create',{scope:'full',requireEncryption:true}],['/api/backup/drill',{}]]);
    await page.getByText(/طابقت البصمة سجل النسخة/).waitFor({timeout:2500});
    await page.getByText(/الجلسات 3/).waitFor();
    await page.evaluate(()=>{window.partial=true;window.legacy=true;});
    page.once('dialog',dialog=>dialog.accept());
    await drill.click();
    await page.getByText(/لا تشمل سجلات الجلسات/).waitFor();
    await page.getByText(/تعذّرت مطابقة البصمة/).waitFor();
    assert.doesNotMatch(await page.locator('.hr-step[aria-label="صحة الخادم"]').innerText(),/PRIVATE|الجلسات 3|طابقت البصمة سجل النسخة/);
    await page.evaluate(()=>{window.badCount=true;});
    page.once('dialog',dialog=>dialog.accept());
    await drill.click();
    await page.getByText(/لم يتأكد نجاح الاستيراد/).waitFor();
    await page.evaluate(()=>{window.badCount=false;window.badProof=true;});
    page.once('dialog',dialog=>dialog.accept());
    await drill.click();
    await page.getByText(/لم يتأكد نجاح الاستيراد/).waitFor();
    await page.evaluate(()=>{window.denyRead=true;window.badProof=false;});
    page.once('dialog',dialog=>dialog.accept());
    await drill.click();
    await page.getByText(/للإدارة العامة فقط/).waitFor();
    assert.equal(await page.getByText(/نجح التحقق في قاعدة معزولة/).count(),0);
    await btn('فحص الخادم الآن').click();
    await page.getByRole('alert').waitFor();
    assert.equal(await btn('تنزيل تقرير منقّح').count(),0);
    assert.equal(await backup.count()+await drill.count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    console.log('PASS selected site',width,dark?'dark':'light',ratios.map(n=>n.toFixed(2)));
    console.log('PASS Lightsail', width,dark?'dark':'light',scale,'x import, collision, export, side reports, AWS-only, rotation, revocation, reset, no network');
    await page.close();
  }
}finally{await browser.close();}
