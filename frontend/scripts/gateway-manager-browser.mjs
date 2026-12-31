// Dashboard-only mobile workflow. All HTTP responses here are fixtures, not field evidence.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {strict as assert} from 'node:assert';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=path.resolve(process.argv[2]||'.','frontend');
const bundle=await build({
  stdin:{contents:[
    "import {createRoot} from 'react-dom/client'",
    "import {GatewayManager} from './src/components/network/GatewayManager'",
    "import './src/components/network/cloud-gateway.css'",
    "createRoot(document.getElementById('root')).render(<GatewayManager/>)",
  ].join(';'),resolveDir:root,loader:'tsx'},
  nodePaths:[fileURLToPath(new URL('./node_modules/',import.meta.url))],
  bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',outfile:'management.js',
  define:{'process.env':'{}'},
  plugins:[{name:'fixture',setup(builder){
    builder.onResolve({filter:/^@\/lib\/api$/},()=>({path:'network',namespace:'fixture'}));
    builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const apiAdmin=window.fixture'}));
  }}],
});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
try{
  for(const automatic of [false,true]) for(const [width,dark] of [[360,false],[360,true],[1366,false],[1366,true]]){
    const page=await browser.newPage({viewport:{width,height:882}});
    await page.clock.install();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    let cancelled='';
    page.on('dialog',dialog=>{
      if(!cancelled){cancelled=dialog.message();return dialog.dismiss();}
      return dialog.accept();
    });
    await page.route('**/*',route=>{errors.push(route.request().url());return route.abort();});
    page.setDefaultTimeout(5000);
    await page.setContent('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;background:'+
      (dark?'#081621':'#f5f7f8')+'}#root{max-width:1040px;margin:auto}</style><body class="'+(dark?'dark':'')+'"><div id="root"></div></body></html>');
    await page.evaluate(automatic=>{
      const g={id:'gw_'+'a'.repeat(24),name:'بوابة ساحل حضرموت',host:'8.8.4.4',hub:'10.85.1.1',dell:'10.85.1.2',iface:'hrwg',
        public:'a'.repeat(43)+'=',pool:'10.85.1.0/24',port:51820,sites:[]};
      const other={...g,id:'gw_'+'b'.repeat(24),name:'AWS الاختبارية',hub:'10.85.2.1',iface:'hrlab',dell:'10.85.2.2',pool:'10.85.2.0/24',sites:[]};
      window.inventory=automatic?[other,g]:[g];
      window.replaceGateway=()=>{window.inventory=[other];};
      window.replaceSite=()=>{g.sites=[{...g.sites[0],id:'unrelated',name:'موقع ثانٍ',updatedAt:'44',enrollment:null}];};
      window.sent=[];
      window.existingFixture=()=>Object.assign(g.sites[0],{updatedAt:'6',existing:true,applied:false,status:'saved'});
      window.offline=()=>Object.assign(g.sites[0],{updatedAt:'10',key:'A'.repeat(42)+'E=',existing:false,applied:true,
        radius:true,status:'disconnected',authenticated:false,route:false,enrollment:null});
      window.revokedFixture=()=>Object.assign(g.sites[0],{cleanup:null,isolation:null,radius:false,updatedAt:'8',existing:false,applied:false,status:'revoked',
        enrollment:automatic?{origin:'https://join.example.test',pending:null}:null});
      window.changeRevision=()=>{g.sites[0].updatedAt='7';};
      window.changeNas=()=>Object.assign(g.sites[0],{routerRevision:'router-2',authenticated:false});
      window.fixture=async (path,opts)=>{
        if(!opts) return path.endsWith('/gateways')?structuredClone({registrationConfigured:automatic,gateways:window.inventory,events:[]}):
          {sites:[],nextSuggestedSlot:3,helperInstalled:true,preflight:{ok:true}};
        const body=JSON.parse(opts.body);
        window.sent.push(body);
        if(body.action==='preflight'){
          const ok=window.sent.filter(r=>r.action==='preflight').length>1;
          return {setup:{helper:true,host:true,dellVersion:'1.1.1',tools:{wg:true,ip:true,nft:ok},
            vault:true,enrollment:automatic,complete:ok&&automatic}};
        }
        if(path.endsWith('/remote-sites')){
          g.sites=[{id:'site',slot:3,routerRevision:'router-1',name:body.name,ip:body.tunnelIp,nas:body.nasSourceIp,kind:body.kind,api:body.apiPort,
            updatedAt:'1',enrollment:automatic?{origin:'https://join.example.test',pending:null}:null,key:null,bootstrap:'/interface/wireguard/add name=hr-site-3',status:'pending_bootstrap'}];
          return {site:g.sites[0]};
        }
        const s=g.sites[0];
        if(body.action==='measure'){
          assertPeriod(body.window);
          if(body.target.siteId!==s.id || body.target.revision!==s.updatedAt || body.target.routerRevision!==s.routerRevision)
            throw Error('wrong site target');
          return {measurement:{sample:{at:Date.now(),outcome:'reply',ms:42,dbMs:1},
            summary:{n:1,answered:1,timeouts:0,p50:42,p95:42,p99:42},serverTime:Date.now(),
            comparison:window.qualified?{
              decision:'review',secondary:'البديل التجريبي',expires:Date.now()+60000,at:Date.now(),slots:1440,interval:60000,minimumGainMs:10,
              current:{auth:121,accounting:40,timeouts:0,loss:0,variation:7,accountingTimeouts:0},alternate:{auth:91,accounting:39,timeouts:0,loss:0,variation:5,accountingTimeouts:0},
              advice:'راجع تكلفة البوابة البديلة قبل التجربة.'
            }:undefined}};
        }
        function assertPeriod(period){if(period!=='168')throw Error('period');}
        if(body.action==='health'){
          const recovery=window.sent.filter(x=>x.action==='health').length;
          return {info:{version:'1.1.0',dellVersion:recovery===3?null:'1.1.1',recoverySupported:recovery!==3,
            age:3,dellAge:4,dellRecovery:0,recovery:recovery===1?null:recovery===2?1:0}};
        }
        if(body.action==='issue'){
          s.enrollment.pending={generation:'0123456789abcdef',expiresAt:Date.now()+600000,candidates:2};
          return {...s.enrollment.pending,script:'/tool/fetch url="https://join.example.test/api/public/site-enrollment" check-certificate=yes'};
        }
        if(body.action==='cancel'){s.enrollment.pending=null;}
        if(body.action==='approve'){
          if(body.code!=='012345ABCDEF')throw Error('الرمز غير مطابق');
          s.enrollment=null;s.key='A'.repeat(42)+'E=';s.updatedAt='2';s.status='saved';
        }
        if(body.action==='edit'){s.key=body.key;s.updatedAt='2';s.status='saved';}
        if(body.action==='preview')return {info:{routes:false,firewall:false,pending:false}};
        if(body.action==='apply'){s.applied=true;s.updatedAt='3';s.status='configured';}
        if(path.endsWith('/verify')){
          const observedAt=new Date().toISOString();
          if(window.drift)return {site:{updatedAt:s.updatedAt},checks:{readOnly:true,observedAt,
            actuallyConnected:false,gateway:null,fault:'FIREWALL_DRIFT',apiChecked:false}};
          if(!s.existing)Object.assign(s,{updatedAt:'4',lastVerifiedAt:observedAt,age:5,route:true,authenticated:true,status:'connected'});
          return {site:{updatedAt:s.updatedAt},checks:{actuallyConnected:true,observedAt,handshakeAgeSec:5,readOnly:!!s.existing,
            gateway:{age:3,dellAge:5,routes:true,firewall:!s.existing,rx:123,tx:21,unrelated:'DO_NOT_EXPORT'},
            apiPermitted:true,apiExpected:true,apiChecked:true,apiReachable:true,transportReady:true,returnRouteReady:true,
            radiusEnabled:false,radiusValidated:false,accountingReceivedAt:null}};
        }
        if(body.action==='enable_radius'){
          Object.assign(s,{updatedAt:'radius1',routerRevision:'router-3',status:'radius_pending',radius:true,authenticated:false});
          return {message:'مزامنة تجريبية معلّقة',syncPending:true};
        }
        if(body.action==='retry_radius'){
          Object.assign(s,{updatedAt:'radius2',status:'configured'});
          return {message:'تمت مزامنة المختبر',syncPending:false};
        }
        if(body.action==='isolate'){
          const retry=s.status==='isolating';
          Object.assign(s,{updatedAt:retry?'12':'11',status:retry?'isolated':'isolating',applied:false,radius:false,
            isolation:{dell:true,gateway:retry,nas:true},cleanup:'hotspot'});
        }
        if(body.action==='detach')Object.assign(s,{cleanup:null,updatedAt:'13'});
        if(body.action==='suspend'){s.status='suspended';s.applied=false;s.updatedAt='5';}
        return {message:'تم تحديث السجل'};
      };
    },automatic);
    for(const file of bundle.outputFiles) {
      if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
      else await page.addScriptTag({content:file.text});
    }
    const button=name=>page.getByRole('button',{name,exact:true});
    const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    if(automatic){
      const selection=page.getByLabel('البوابات المسجّلة');
      await selection.waitFor();
      assert.equal(await selection.inputValue(),'');
      assert.equal(await button('+ إضافة موقع بعيد').count(),0);
      await selection.selectOption('gw_'+'a'.repeat(24));
    }
    await button('+ إضافة موقع بعيد').click();
    await page.getByLabel('اسم الموقع البعيد').fill('المكلا');
    const transport=page.getByLabel(/إصدار MikroTik وطريقة الربط/);
    const clipped=await transport.evaluate(select=>{
      const ctx=document.createElement('canvas').getContext('2d');
      const style=getComputedStyle(select);
      ctx.font=[style.fontWeight,style.fontSize,style.fontFamily].join(' ');
      const available=select.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-24;
      return Array.from(select.options).filter(o=>ctx.measureText(o.text).width>available).map(o=>o.value);
    });
    assert.deepEqual(clipped,[],'transport names must fit beside the native dropdown arrow');
    await transport.selectOption('v6-l2tp');
    await page.getByLabel(/رقم إصدار RouterOS الكامل/).fill('6.49.20');
    await page.getByLabel(/طراز الجهاز كما يظهر/).fill('RB Lab');
    await page.getByLabel(/تحققت من دعم L2TP/).check();
    assert.equal(await page.getByLabel(/المفتاح العام لـ WireGuard/).count(),0);
    await fits();
    await transport.selectOption('v7');
    assert.equal(await page.getByLabel(/طراز الجهاز كما يظهر/).count(),0);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('input')).some(input=>input.value==='10.85.1.3'));
    await fits();
    await button('+ حفظ الموقع البعيد وتوليد الخطوات').click();
    assert.match(cancelled,/المكلا.*بوابة ساحل حضرموت.*10\.85\.1\.3\/32/);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await button('+ حفظ الموقع البعيد وتوليد الخطوات').click();
    await page.getByText(automatic?/التسجيل بالسكربت ومطابقة الجهاز/:/سكربت التهيئة الأولية/).waitFor();
    await fits();
    assert.doesNotMatch(await page.locator('main').innerText(),/sudo|ssh |root@|HUB_PUBLIC_KEY/i);
    const sent=await page.evaluate(()=>window.sent[0]);
    assert.equal(sent.gatewayId,'gw_'+'a'.repeat(24));assert.equal(sent.awsOnly,false);
    assert.equal(sent.dellTunnelIp,'10.85.1.2');assert.equal(sent.tunnelIp,'10.85.1.3');
    if(automatic){
      assert.equal(sent.apiPort,8729);
      await button('توليد سكربت التسجيل').click();
      await button('نسخ سكربت التسجيل').waitFor();
      await page.getByText('مراجعة السكربت',{exact:true}).click();
      await page.getByText(/وصل أكثر من جهاز/).waitFor();
      await fits();
      assert.match(await page.locator('pre:visible').innerText(),/check-certificate=yes/);
      assert.equal(await button('تطبيق الربط').count(),0);
      await button('إلغاء مهمة التسجيل').click();
      await button('إعادة إرسال المفتاح من واجهة مجهزة').click();
      const code=page.getByLabel('رمز المطابقة من الفني');
      await code.fill('AAAAAAAAAAAA');
      await button('اعتماد الجهاز المطابق').click();
      await page.getByText('الرمز غير مطابق').waitFor();
      assert.equal(await code.inputValue(),'');
      assert.equal(await button('تطبيق الربط').count(),0);
      await code.fill('012345abcdef');
      await button('اعتماد الجهاز المطابق').click();
      await button('تطبيق الربط').waitFor();
      assert.equal(await button('نسخ سكربت التسجيل').count(),0);
      assert.equal(await page.locator('main').innerText().then(v=>v.includes('012345ABCDEF')),false);
      await page.getByText('المفتاح العام وبيانات الإدارة',{exact:true}).click();
      await page.getByLabel('حساب API الخاص بالراوتر').fill('lab');
      await page.getByLabel('كلمة مرور جديدة للحساب').fill('fixture-only');
      await button('حفظ بيانات الموقع').click();
      const edited=await page.evaluate(()=>window.sent.at(-1));
      assert.equal(edited.key,'A'.repeat(42)+'E=');
      assert.equal(edited.username,'lab');
      assert.equal(await page.getByLabel('كلمة مرور جديدة للحساب').inputValue(),'');
    }else{
    const password=await page.getByLabel('كلمة مرور جديدة للحساب').evaluate(el=>{
      const css=getComputedStyle(el);
      return {height:el.getBoundingClientRect().height,background:css.backgroundColor,
        panel:getComputedStyle(el.closest('main')).backgroundColor,text:css.color};
    });
    assert.ok(password.height>=44);
    assert.equal(password.background,password.panel);
    assert.notEqual(password.background,password.text);
    await page.getByLabel('المفتاح العام من الفني').fill('A'.repeat(42)+'E=');
    await button('حفظ بيانات الموقع').click();
    }
    await button('تطبيق الربط').waitFor();
    assert.ok(await button('تطبيق الربط').isDisabled());
    await button('معاينة الطرفين').click();
    await page.getByText(/تنتهي المعاينة عند/).waitFor();
    await page.evaluate(()=>window.changeNas());
    await button('تحديث السجل').click();
    await page.getByText(/تنتهي المعاينة عند/).waitFor({state:'hidden'});
    assert.ok(await button('تطبيق الربط').isDisabled());
    await page.evaluate(()=>{window.inventory.at(-1).sites[0].routerRevision='router-1';});
    await button('تحديث السجل').click();
    await button('معاينة الطرفين').click();
    await page.clock.fastForward(315000);
    assert.ok(await button('تطبيق الربط').isDisabled());
    await page.getByText(/انتهت المعاينة/).waitFor();
    await button('معاينة الطرفين').click();
    await button('تطبيق الربط').click();
    await button('التحقق من الاتصال').waitFor();
    assert.ok(await button('تفعيل RADIUS').isDisabled());
    await button('التحقق من الاتصال').click();
    await page.getByText('متصل للإدارة',{exact:true}).waitFor();
    assert.equal(await button('تفعيل RADIUS').isDisabled(),false);
    await page.getByText('ثبت اتصال الإدارة وقت الفحص.').waitFor();
    await fits();
    const [download]=await Promise.all([page.waitForEvent('download'),button('تنزيل تقرير الفحص').click()]);
    const text=await readFile(await download.path(),'utf8');
    assert.match(text,/الموقع رقم 3/);
    assert.match(text,/مصافحة Dell — 5 ث/);
    assert.doesNotMatch(text,/(?:\d{1,3}\.){3}\d{1,3}|المكلا|DO_NOT_EXPORT|AAAAAA|012345ABCDEF|example|ساحل/);
    await page.clock.fastForward(179000);
    await page.getByText(/انتهت صلاحية الفحص/).waitFor();
    assert.ok(await button('تفعيل RADIUS').isDisabled());
    await page.getByText('الإيقاف والنقل والاسترداد').click();
    await button('إيقاف الموقع').click();
    await page.getByText('موقوف',{exact:true}).waitFor();
    await fits();
    assert.equal(await button('تنزيل تقرير الفحص').count(),0);
    await page.evaluate(()=>window.existingFixture());
    await button('تحديث السجل').click();
    await button('فحص الاتصال للقراءة فقط').click();
    await page.getByText(/لم تتغير إعدادات النظير/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),{readOnly:true,revision:'6',gatewayId:'gw_'+'a'.repeat(24),routerRevision:'router-1'});
    await page.getByText('خارج الإدارة').waitFor();
    await fits();
    for(const action of ['تفعيل RADIUS','تطبيق الربط','إيقاف الموقع']) assert.equal(await button(action).count(),0);
    await page.evaluate(()=>{window.drift=true;});
    await button('فحص الاتصال للقراءة فقط').click();
    await page.getByText(/تغيّرت قواعد العزل خارج النظام/).waitFor();
    await fits();
    await page.evaluate(()=>window.changeRevision());
    await button('تحديث السجل').click();
    await page.getByText(/تغيّر سجل الموقع/).waitFor();
    assert.equal(await button('تنزيل تقرير الفحص').count(),0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(await page.evaluate(()=>window.sent.map(r=>r.action??'-')),['-',...(automatic?['issue','cancel','issue','approve','approve']:[]),'edit','preview','preview','preview','apply','-','suspend','-','-']);
    await button('اختبار الأداء').click();
    await page.getByText(/P50 42 ms/).waitFor();
    await page.getByText('عرض التوصية',{exact:true}).click();
    await page.getByText(/البيانات غير كافية لاختيار/).waitFor();
    await fits();
    if(automatic&&process.env.CLOUD_GUIDE&&dark===(width===360)){
      const lab=page.getByRole('region',{name:'مختبر أداء الربط السحابي'});
      await lab.evaluate(el=>el.scrollIntoView({block:'center'}));
      await page.screenshot({path:process.env.CLOUD_GUIDE+'/gateway-'+width+'.png'});
    }
    for(const phrase of ['بيانات الاستعادة غير مكتملة','تعذّرت استعادة بعض المواقع','لم يصل إصدار الطرفين','لم يسجّل تعثّرًا']){
      await button('فحص الوكيل').click();
      await page.locator('.hr-evidence').filter({hasText:phrase}).waitFor();
      await fits();
    }
    await page.clock.fastForward(195000);
    await page.getByText(/مصافحة البوابة قديمة/).waitFor();
    assert.equal(await page.locator('.hr-evidence .hr-good').count(),0);
    await page.evaluate(()=>{window.drift=false;window.offline();});
    await button('تحديث السجل').click();
    await button('عزل طارئ للموقع').click();
    await button('إعادة محاولة العزل').waitFor();
    assert.equal(await button('معاينة الطرفين').count(),0);
    assert.equal(await button('تفعيل RADIUS').count(),0);
    assert.equal(await page.locator('.hr-status-box').filter({hasText:'إغلاق مسار البوابة'}).locator('strong').innerText(),'غير مثبت');
    await fits();
    await button('إعادة محاولة العزل').click();
    await page.getByText('معزول',{exact:true}).waitFor();
    assert.ok(await button('تنظيف المدخل المعلّق').isDisabled());
    assert.ok(await button('إعادة ربط الإدارة فقط').isDisabled());
    await button('معاينة الطرفين').click();
    await button('إعادة ربط الإدارة فقط').click();
    await button('التحقق من الاتصال').click();
    await button('تنظيف المدخل المعلّق').click();
    await button('تفعيل RADIUS').waitFor();
    const actions=await page.evaluate(()=>window.sent.slice(-6));
    assert.deepEqual(actions.map(r=>r.action??'-'),['isolate','isolate','preview','apply','-','detach']);
    assert.ok(actions.slice(0,2).every(r=>r.authorized&&r.confirmIsolation&&r.siteId&&r.revision));
    assert.equal(actions.at(-1).service,'hotspot');
    assert.ok(actions.every(action=>action.routerRevision==='router-1'));
    await button('التحقق من الاتصال').click();
    await button('تنزيل تقرير الفحص').waitFor();
    const bound={gatewayId:'gw_'+'a'.repeat(24),revision:'13',routerRevision:'router-1'};
    assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),bound);
    await page.evaluate(()=>window.changeNas());
    await button('تحديث السجل').click();
    await page.getByText(/تغيّر سجل الموقع أو الراوتر/).waitFor();
    assert.equal(await button('تنزيل تقرير الفحص').count(),0);
    assert.ok(await button('تفعيل RADIUS').isDisabled());
    await button('التحقق من الاتصال').click();
    await button('تفعيل RADIUS').click();
    await page.getByRole('alert').filter({hasText:'مزامنة تجريبية معلّقة'}).waitFor();
    await page.getByText(/لم يكتمل تفعيل RADIUS/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),{...bound,revision:'4',routerRevision:'router-2',action:'enable_radius',authorized:true});
    await button('إعادة مزامنة RADIUS').click();
    await page.getByText('تمت مزامنة المختبر').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),{...bound,revision:'radius1',routerRevision:'router-3',action:'retry_radius',authorized:true});
    await fits();
    if(automatic){
      await page.evaluate(()=>{window.qualified=true;});
      await button('اختبار الأداء').click();
      await page.getByText('عرض التوصية',{exact:true}).click();
      await page.getByText(/راجع تكلفة البوابة البديلة/).waitFor();
      await page.getByText(/زمن المصادقة P95 · 91/).waitFor();
      assert.equal(await page.getByText(/البيانات غير كافية لاختيار/).count(),0);
      await fits();
      await page.clock.fastForward(61000);
      await page.getByText(/انتهت صلاحية المقارنة/).waitFor();
      assert.equal(await page.getByText(/راجع تكلفة البوابة البديلة/).count(),0);
    }
    await page.evaluate(()=>window.revokedFixture());
    await button('تحديث السجل').click();
    await page.getByText(/يلزم مفتاح عام جديد لهذا الموقع/).waitFor();
    for(const action of ['معاينة الطرفين','تطبيق الربط','تفعيل RADIUS'])assert.equal(await button(action).count(),0);
    assert.equal(await page.getByLabel('المفتاح العام من الفني').inputValue(),'');
    if(automatic){
      await button('إعادة إرسال المفتاح من واجهة مجهزة').click();
      await page.getByLabel('رمز المطابقة من الفني').waitFor();
      assert.equal(await button('تطبيق الربط').count(),0);
    }
    await fits();
    assert.deepEqual(errors,[]);
    const requests=await page.evaluate(()=>window.sent.length);
    await page.evaluate(()=>window.replaceSite());
    await button('تحديث السجل').click();
    await page.getByText(/الموقع المختار غير متاح/).waitFor();
    assert.equal(await page.locator('.hr-remote-card[aria-pressed=true]').count(),0);
    assert.equal(await button('حفظ بيانات الموقع').count(),0);
    await button('+ إضافة موقع بعيد').click();
    await page.getByLabel('اسم الموقع البعيد').fill('فرع تجريبي');
    await page.evaluate(()=>window.replaceGateway());
    await button('تحديث السجل').click();
    await page.getByText(/لم تعد البوابة المختارة/).waitFor();
    const gateways=page.getByLabel('البوابات المسجّلة');
    assert.equal(await gateways.inputValue(),'');
    assert.equal(await page.getByLabel('اسم الموقع البعيد').count(),0);
    assert.equal(await button('+ إضافة موقع بعيد').count(),0);
    await gateways.selectOption('gw_'+'b'.repeat(24));
    await button('+ إضافة موقع بعيد').waitFor();
    assert.equal(await page.getByLabel('اسم الموقع البعيد').count(),0);
    assert.equal(await page.evaluate(()=>window.sent.length),requests);
    assert.ok(await page.evaluate(()=>window.sent.every(r=>![r.id,r.gatewayId].includes('gw_'+'b'.repeat(24)))));
    await fits();
    assert.deepEqual(errors,[]);
    await button('فحص تجهيز الخادم').click();
    await page.getByText('ينقص الخادم nft').waitFor();
    await page.getByText('تجهيز الخادم للسكربت غير مكتمل').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),{action:'preflight',authorized:true});
    await fits();
    await page.evaluate(()=>{
      const g=window.inventory[0];
      g.sites=[{id:'lab',kind:'v6_l2tp',name:'مختبر',slot:9,updatedAt:'1',status:'saved',
        ip:'10.85.2.9',nas:'10.85.2.9',api:8729,routerRevision:'1',bootstrap:'/interface l2tp-client add disabled=yes'}];
    });
    await button('تحديث السجل').click();
    await page.getByRole('button',{name:/مختبر/}).click();
    await page.getByText('سكربت RouterOS 6 المعطّل').waitFor();
    assert.equal(await page.getByLabel('المفتاح العام من الفني').count(),0);
    assert.ok(await button('تطبيق الربط').isDisabled());
    await button('معاينة الطرفين').click();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.innerText==='تطبيق الربط'&&!b.disabled));
    await fits();
    await page.evaluate(()=>{window.inventory=[];});
    await button('تحديث السجل').click();
    assert.equal(await page.getByRole('region',{name:'نتيجة فحص الخادم'}).count(),0);
    await button('فحص تجهيز الخادم').click();
    await page.getByText(automatic?'اكتملت متطلبات الخادم المحلية للسكربت':'راجع إعداد نطاق التسجيل').waitFor();
    assert.equal(await page.getByText('ينقص الخادم nft').count(),0);
    await fits();
    assert.deepEqual(errors,[]);
    console.log('PASS Mukalla dashboard RTL',automatic?'script':'manual',width,dark?'dark':'light');
    await page.close();
  }
}finally{await browser.close();}
