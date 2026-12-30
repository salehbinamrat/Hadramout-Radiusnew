// Actual React components and Tailwind styles with isolated in-memory API fixtures.
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import tailwind from '@tailwindcss/postcss';
const root=fileURLToPath(new URL('../',import.meta.url));
const postcss=createRequire(createRequire(import.meta.url).resolve('@tailwindcss/postcss'))('postcss');
const from=root+'src/app/globals.css';
const styles=await postcss([tailwind({base:root})]).process(await readFile(from,'utf8'),{from});
const bundle=await build({
  stdin:{resolveDir:root,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Onboarding from './src/app/admin/network/routers/RouterOnboarding';
    import Detail from './src/app/admin/network/routers/[id]/page';
    createRoot(document.querySelector('main')).render(location.pathname==='/test'?<Detail/>:
      <Onboarding legacy={()=>{}} close={()=>{}} saved={()=>{}}/>);`},
  write:false,bundle:true,jsx:'automatic',platform:'browser',tsconfig:root+'tsconfig.json',
  define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
  plugins:[{name:'params',setup(b){
    b.onResolve({filter:/^next\/navigation$/},()=>({path:'params',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export const useParams=()=>({id:'lab'})"}));
  }}],
});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
try{
  for(const width of [360,768,1440]){
    const page=await browser.newPage({viewport:{width,height:820},isMobile:width<600,hasTouch:width<600});
    page.setDefaultTimeout(5000);
    const actions=[],plans=[],requests=[];
    let errors=0,multiple=false,rejectManagement=false,recovery='',apiAllowed=false,managed=true,revision=1;
    const stamp=new Date().toISOString(),apiSecret=crypto.randomUUID();
    page.on('pageerror',()=>errors++);
    await page.route('**/*',async route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(['/', '/test'].includes(p))return route.fulfill({contentType:'text/html',body:'<html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><body><main></main></body></html>'});
      const json=body=>route.fulfill({json:body});
      if(p.endsWith('/onboarding'))return json({deployment:'AWS_ONLY',servers:[{address:'172.21.0.1',dev:'lan',mask:'255.255.255.0'},
        {address:'172.22.0.1',dev:'wg0',tunnel:true},...(multiple?[{address:'10.1.2.3',dev:'lan2',mask:'255.255.255.0'}]:[])]});
      if(p==='/api/network/routers'&&req.method()==='POST'){
        const {connection,nasIpAddress,ipAddress,username,password,port}=req.postDataJSON();
        if(rejectManagement){
          assert.ok(connection.managed&&port===8729&&!!password&&!!username);
          return route.fulfill({status:409,json:{error:'تعذّر التحقق من الشهادة في المختبر'}});
        }
        requests.push({source:nasIpAddress,host:ipAddress,service:connection.service,method:connection.method});
        return json({router:{id:'local'}});
      }
      if(p.endsWith('/local-profiles')){
        const body=req.postDataJSON();
        requests.push(body);
        if(body.action==='review'||body.action==='rollback'){
          recovery=body.action==='review'?'LAN_RECOVERABLE':'LAN_RESTORED';
          return json({operation:'paused',state:recovery,message:body.action==='review'?'تطابقت آخر خطوة مؤكدة':'اكتملت الاستعادة في المحاكاة'});
        }
        if(body.action==='preview')return json({operation:'local',identity:'فرع التجربة',source:'172.21.0.8',server:'172.21.0.1',
          version:'6.49.24',disconnect:{enabled:true,port:1700,expected:3799},profiles:[],ppp:{radius:false,accounting:true,interval:'0s'}});
        return json({state:'LAN_APPLIED',message:'اعتمدت الخطة في المحاكاة'});
      }
      if(p.endsWith('/remote-sites')){
        if(req.method()==='POST'){
          plans.push(req.postDataJSON());
          return json({site:{id:'saved'}});
        }
        return json({sites:[],awsOnly:true,serviceIp:'10.75.0.3',nextSuggestedSlot:3});
      }
      if(p.endsWith('/diagnostics'))return json({data:{checkedAt:new Date(),checks:[],connectionReport:{
        id:'lab',name:'الفرع',source:'172.21.0.2',host:'172.21.0.3',method:'LAN_DIRECT',ports:[1812,1813,3799],
        sessions:0,stale:0,tcp:true,management:'تعذر التحقق',authState:'يعمل',registration:'يعمل',accounting:'بانتظار المحاسبة',localProfiles:!!recovery,
        attemptStatus:'waiting',managementHint:'تحقق من شهادة الإدارة فقط',lastNasAccountingAt:stamp,
        apiManagement:apiAllowed?{expectedUpdatedAt:stamp}:null,
        history:recovery?[{id:'paused',intent:'local-hotspot',state:recovery,updatedAt:new Date(),
          canReview:recovery==='LAN_REVIEW',canUndo:recovery==='LAN_RECOVERABLE'}]:[],
        route:'يعمل',tunnel:'غير مطلوب',connection:{serverIp:'172.21.0.1',service:'hotspot',managed,revision},
      }}});
      if(p.endsWith('/provision')){
        const {action,approved}=req.postDataJSON();
        actions.push([action,approved]);
        if(['enable-api','disable-api','replace-api'].includes(action)){
          const request=req.postDataJSON();
          assert.equal(request.expectedUpdatedAt,stamp);
          assert.equal(request.revision,revision);
          assert.equal(request.approved,true);
          assert.ok(!('port' in request||'ipAddress' in request||'secret' in request));
          if(action!=='disable-api'){
            assert.equal(managed,action==='replace-api');
            assert.ok(request.username==='inspector');
            if(request.password!==apiSecret)return route.fulfill({status:409,json:{error:'تعذّر التحقق من API-SSL'}});
          }else assert.ok(managed&&!('password' in request||'username' in request));
          managed=action!=='disable-api';
          revision++;
          return json({message:action==='replace-api'?'تم تحديث الحساب في المختبر':managed?'تم حفظ الإدارة في المختبر':'تم فصل الإدارة في المختبر'});
        }
        return json({operation:'fixture',state:action==='preview'?'PREVIEW':'CANCELLED',message:'معاينة محفوظة'});
      }
      return route.abort();
    });
    const open=async (path,protocol='http')=>{
      await page.goto(protocol+'://localhost'+path);
      await page.addStyleTag({content:styles.css});
      await page.addStyleTag({content:await readFile(root+'src/components/network/cloud-gateway.css','utf8')});
      await page.addScriptTag({content:bundle.outputFiles[0].text});
    };
    const button=name=>page.getByRole('button',{name});
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow '+width);
    await open('/','https');
    const shot=async name=>{
      if(width===360&&process.env.LAN_GUIDE)await page.screenshot({fullPage:true,path:process.env.LAN_GUIDE+'/'+name+'.png'});
    };
    await button(/محلي مباشر/).waitFor();
    await shot('connection');
    await button(/محلي مباشر/).click();
    const modes=page.getByRole('button',{name:/ربط تلقائي عبر|ربط يدوي عبر/});
    assert.equal(await modes.count(),2);
    assert.match(await modes.first().innerText(),/المفضّل/);
    assert.match(await modes.first().innerText(),/API-SSL/);
    assert.doesNotMatch(await modes.last().innerText(),/المفضّل|موصى به/);
    await shot('methods');
    await button(/ربط يدوي عبر/).click();
    await page.waitForFunction(()=>document.querySelector('[name=server]')?.value==='172.21.0.1');
    await fits();
    assert.equal(await page.locator('[name=password]').count(),0);
    await page.locator('[name=name]').fill('فرع الاختبار');
    await page.locator('[name=ipAddress]').fill('172.21.0.9');
    await page.locator('[name=source]').fill('172.21.0.8');
    await shot('manual');
    await button('توليد سر فريد').click();
    const localKey=await page.locator('[name=secret]').inputValue();
    assert.match(localKey,/^[a-f0-9]{48}$/);
    await button('معاينة الإعداد').click();
    await button('تأكيد تسجيل الراوتر').waitFor();
    assert.equal(await page.locator('[name=secret]').getAttribute('type'),'password');
    assert.equal(await page.evaluate(k=>JSON.stringify([localStorage,sessionStorage]).includes(k),localKey),false);
    await button(/تغيير الطريقة/).click();
    await button(/ربط تلقائي عبر/).click();
    assert.equal(await page.locator('[name=secret]').count(),0);
    assert.equal(await page.locator('[name=source]').inputValue(),'172.21.0.8');
    await page.getByText(/تجهيز API-SSL لأول مرة/).click();
    await fits();
    await shot('managed');
    await page.locator('[name=service]').selectOption('ppp');
    await page.locator('[name=username]').fill('lab');
    await page.locator('[name=password]').fill(crypto.randomUUID());
    await button('معاينة الإعداد').click();
    await button('تأكيد تسجيل الراوتر').click();
    await page.getByText(/يختلف عن المسجل/).waitFor();
    const apply=button('اعتماد خطة الربط');
    assert.equal(await apply.isDisabled(),true);
    await shot('ppp');
    await page.getByRole('checkbox',{name:/أوافق على تفعيل/}).check();
    await apply.click();
    await page.getByText(/اعتمدت الخطة/).waitFor();
    assert.deepEqual(requests,[{source:'172.21.0.8',host:'172.21.0.9',method:'LAN_DIRECT',service:'ppp'},
      {action:'preview'},{action:'apply',approved:true,operation:'local',selected:[],confirmPpp:true}]);
    multiple=true;
    await open('/','https');
    await button(/محلي مباشر/).click();
    await button(/ربط يدوي عبر/).click();
    await page.locator('[name=source]').fill('10.1.2.4');
    await button(/على شبكة المصدر/).waitFor();
    assert.equal(await page.locator('[name=server]').inputValue(),'');
    assert.equal(await page.getByText('wg0').count(),0);
    await shot('interfaces');
    await button(/على شبكة المصدر/).click();
    assert.equal(await page.locator('[name=server]').inputValue(),'10.1.2.3');
    await button(/تغيير الطريقة/).click();
    await button(/تغيير الطريقة/).click();
    await button(/^سحابي/).click();
    await button(/خادم AWS مستقل/).click();
    await page.getByText(/خدمات الموقع على AWS مباشرة/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/Dell/);
    await fits();
    const type=page.getByLabel(/إصدار MikroTik وطريقة الربط/);
    const peer=page.getByRole('checkbox',{name:/نظير WireGuard قائم/});
    const key=page.getByPlaceholder('Base64 PublicKey (44 chars)');
    const version=page.getByPlaceholder('6.49.17 / 7.18.2');
    const tunnel=page.getByPlaceholder('10.x.x.3');
    assert.equal(await tunnel.inputValue(),'10.75.0.4');
    await page.getByPlaceholder('10.x.x.1').fill('10.76.0.1');
    assert.equal(await tunnel.inputValue(),'10.76.0.3');
    await tunnel.fill('10.76.0.9');
    await page.getByPlaceholder('10.x.x.1').fill('10.76.0.2');
    assert.equal(await tunnel.inputValue(),'10.76.0.9');
    await key.fill('sample');
    await peer.check();
    await version.fill('RouterOS v6.49.17 (long-term)');
    await button('استخدام L2TP/IPsec').click();
    assert.equal(await type.inputValue(),'v6-l2tp');
    assert.equal(await key.count()+await peer.count(),0);
    assert.equal(await version.inputValue(),'RouterOS v6.49.17 (long-term)');
    await fits();
    await type.selectOption('v7');
    assert.equal(await key.inputValue(),'');
    assert.equal(await peer.isChecked(),false);
    assert.equal(await version.inputValue(),'');
    await type.selectOption('v6-l2tp');
    await button('فتح نموذج شبكة خاصة موجهة').click();
    await button(/ربط يدوي عبر/).click();
    await page.locator('[name=family]').waitFor();
    await button(/تغيير الطريقة/).click();
    await button(/تغيير الطريقة/).click();
    await button(/^سحابي/).click();
    await button(/سحابي للأجهزة القديمة/).click();
    await page.getByText(/خدمات الموقع على AWS مباشرة/).waitFor();
    assert.equal(await type.inputValue(),'v6-l2tp');
    await page.getByPlaceholder('فرع تريم الشرقي').fill('فرع الاختبار');
    await page.getByPlaceholder('Public IPv4').fill('1.1.1.1');
    await page.getByLabel(/سر NAS للضبط اليدوي/).fill(crypto.randomUUID());
    await version.fill('6.49.17');
    assert.deepEqual(await page.locator('form input:invalid').evaluateAll(fields=>fields.map(input=>input.placeholder||input.type)),[]);
    await button(/حفظ الموقع البعيد/).click();
    await page.getByRole('status').waitFor();
    assert.equal(plans.length,1);
    const [plan]=plans;
    assert.equal(plan.kind,'v6_l2tp');
    assert.equal(plan.routerOsVersion,'6.49.17');
    assert.equal(plan.wgPublicKey,null);
    assert.equal(plan.existingPeer,false);
    assert.equal(plan.awsOnly,true);
    assert.equal(plan.apiUsername,null);
    assert.equal(plan.nasSourceIp,'10.75.0.4');
    assert.ok(!('wgPort' in plan || 'wgInterface' in plan || 'dellTunnelIp' in plan));
    await open('/test');
    await page.getByText('تعذر التحقق',{exact:true}).waitFor();
    await page.getByText('بانتظار المحاسبة',{exact:true}).waitFor();
    await page.getByText('تحقق من شهادة الإدارة فقط').waitFor();
    await page.getByText(/انتظر حزمة بدء المحاسبة/).waitFor();
    await page.getByText('آخر حزمة محاسبة للراوتر').waitFor();
    await button('الإعدادات').click();
    assert.equal(await button('فصل الإدارة عن اللوحة').count(),0);
    await button('إعداد الراديوس تلقائيًا').click();
    await button(/إلغاء والاحتفاظ/).click();
    await page.waitForFunction(()=>!document.body.innerText.includes('أوافق على إضافة'));
    assert.deepEqual(actions,[['preview',false],['cancel',false]]);
    recovery='LAN_REVIEW';
    const count=requests.length;
    await open('/test');
    await button('سجل العمليات').click();
    await page.getByText('تعذّر التأكد من آخر خطوة').waitFor();
    await fits();
    await button('الإعدادات').click();
    await button('مراجعة العملية دون تعديل').waitFor();
    assert.equal(await button('استعادة إعدادات الربط').count(),0);
    await button('مراجعة العملية دون تعديل').click();
    await button('استعادة إعدادات الربط').click();
    await fits();
    assert.deepEqual(requests.slice(count),[{action:'review',operation:'paused'}]);
    await button('تأكيد الاستعادة').click();
    await page.getByText('اكتملت الاستعادة في المحاكاة').waitFor();
    assert.deepEqual(requests.slice(count+1),[{action:'rollback',operation:'paused',approved:true}]);
    await button('قراءة البروفايلات').waitFor();
    await fits();
    apiAllowed=true;
    managed=false;
    recovery='';
    await open('/test?tab=settings');
    await page.getByText(/افتح اللوحة عبر HTTPS/).waitFor();
    assert.equal(await page.locator('[name=password]').count(),0);
    await open('/test','https');
    await button('إعدادات إدارة API-SSL').click();
    await button('ربط الإدارة عبر API-SSL').click();
    await page.getByText('172.21.0.3:8729').waitFor();
    await fits();
    const password=page.getByLabel('كلمة مرور الإدارة');
    const submit=button('اختبار الاتصال وتفعيل الإدارة');
    await page.getByLabel('مستخدم الإدارة المحدود').fill('inspector');
    await password.fill(crypto.randomUUID());
    await submit.click();
    await page.getByText('تعذّر التحقق من API-SSL',{exact:true}).waitFor();
    assert.equal(await password.inputValue(),'');
    assert.equal(await button('إعداد الراديوس تلقائيًا').count(),0);
    await page.getByLabel('مستخدم الإدارة المحدود').fill('inspector');
    await password.fill(apiSecret);
    await submit.click();
    await page.getByText('تم حفظ الإدارة في المختبر').waitFor();
    await button('إعداد الراديوس تلقائيًا').waitFor();
    assert.equal(await password.count(),0);
    assert.equal(await page.evaluate(key=>JSON.stringify([localStorage,sessionStorage,document.body.innerText]).includes(key),apiSecret),false);
    await button('تحديث بيانات الإدارة').click();
    await page.getByLabel('مستخدم الإدارة المحدود').fill('inspector');
    await password.fill(crypto.randomUUID());
    await button('اختبار وحفظ بيانات الإدارة').click();
    await page.getByText('تعذّر التحقق من API-SSL',{exact:true}).waitFor();
    assert.equal(await password.inputValue(),'');
    assert.equal(managed,true);
    assert.equal(revision,2);
    await page.getByLabel('مستخدم الإدارة المحدود').fill('inspector');
    await password.fill(apiSecret);
    await button('اختبار وحفظ بيانات الإدارة').click();
    await page.getByText('تم تحديث الحساب في المختبر').waitFor();
    await page.getByText(/مراجعة 3$/).waitFor();
    await button('فصل الإدارة عن اللوحة').click();
    await fits();
    assert.equal(actions.at(-1)[0],'replace-api');
    await button('تأكيد حذف بيانات الإدارة فقط').click();
    await page.getByText('تم فصل الإدارة في المختبر').waitFor();
    await button('ربط الإدارة عبر API-SSL').waitFor();
    assert.equal(await button('إعداد الراديوس تلقائيًا').count(),0);
    assert.deepEqual(actions.slice(2),[['enable-api',true],['enable-api',true],['replace-api',true],['replace-api',true],['disable-api',true]]);
    await open('/');
    await button(/محلي مباشر/).click();
    assert.equal(await button(/ربط تلقائي عبر/).isDisabled(),true);
    assert.equal(await button(/ربط يدوي عبر/).isEnabled(),true);
    await open('/','https');
    await button(/شبكة محلية موجهة/).click();
    assert.match(await modes.first().innerText(),/المفضّل/);
    await modes.first().click();
    await page.locator('[name=name]').fill('تجربة خاصة');
    await page.locator('[name=ipAddress]').fill('172.21.0.9');
    await page.locator('[name=source]').fill('172.21.0.8');
    await page.locator('[name=server]').fill('172.21.0.1');
    await page.locator('[name=active]').uncheck();
    await page.locator('[name=service]').selectOption('both');
    await page.locator('[name=username]').fill('inspector');
    await password.fill(crypto.randomUUID());
    rejectManagement=true;
    await button('معاينة الإعداد').click();
    await button('تأكيد تسجيل الراوتر').click();
    await page.getByText('تعذّر التحقق من الشهادة في المختبر').waitFor();
    assert.equal(await password.inputValue(),'');
    await button('متابعة الربط اليدوي دون API').click();
    await page.locator('[name=secret]').waitFor();
    assert.equal(await page.locator('[name=secret]').inputValue(),'');
    assert.equal(await page.locator('[name=password]').count(),0);
    assert.equal(await page.locator('[name=username]').count(),0);
    assert.equal(await page.locator('[name=name]').inputValue(),'تجربة خاصة');
    assert.equal(await page.locator('[name=service]').inputValue(),'both');
    assert.equal(await page.locator('[name=active]').isChecked(),false);
    await fits();
    assert.equal(errors,0);
    console.log('PASS',width,'RTL, direct fields, v7 ↔ v6, AWS PPP without WG fields, independent results, preview, cancellation, recovery and optional API-SSL management');
    await page.close();
  }
} finally {await browser.close()}
