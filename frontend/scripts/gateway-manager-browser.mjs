// Dashboard-only mobile workflow. All HTTP responses here are fixtures, not field evidence.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {strict as assert} from 'node:assert';
import path from 'node:path';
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
  for(const [width,dark] of [[360,false],[360,true],[1366,false],[1366,true]]){
    const page=await browser.newPage({viewport:{width,height:882}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.route('**/*',route=>{errors.push(route.request().url());return route.abort();});
    page.setDefaultTimeout(5000);
    await page.setContent('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;background:'+
      (dark?'#081621':'#f5f7f8')+'}#root{max-width:1040px;margin:auto}</style><body class="'+(dark?'dark':'')+'"><div id="root"></div></body></html>');
    await page.evaluate(()=>{
      const g={id:'gw_'+'a'.repeat(24),name:'بوابة ساحل حضرموت',host:'8.8.4.4',hub:'10.85.1.1',dell:'10.85.1.2',iface:'hrwg',
        public:'a'.repeat(43)+'=',pool:'10.85.1.0/24',port:51820,sites:[]};
      window.sent=[];
      window.fixture=async (path,opts)=>{
        if(!opts) return path.endsWith('/gateways')?structuredClone({gateways:[g],events:[]}):
          {sites:[],nextSuggestedSlot:3,helperInstalled:true,preflight:{ok:true}};
        const body=JSON.parse(opts.body);
        window.sent.push(body);
        if(path.endsWith('/remote-sites')){
          g.sites=[{id:'site',name:body.name,ip:body.tunnelIp,nas:body.nasSourceIp,kind:body.kind,api:body.apiPort,
            updatedAt:'1',key:null,bootstrap:'/interface/wireguard/add name=hr-site-3',status:'pending_bootstrap'}];
          return {site:g.sites[0]};
        }
        const s=g.sites[0];
        if(body.action==='edit'){s.key=body.key;s.updatedAt='2';s.status='saved';}
        if(body.action==='apply'){s.applied=true;s.updatedAt='3';s.status='configured';}
        if(path.endsWith('/verify')){
          Object.assign(s,{updatedAt:'4',lastVerifiedAt:new Date().toISOString(),age:3,route:true,authenticated:true,status:'connected'});
          return {checks:{actuallyConnected:true}};
        }
        if(body.action==='suspend'){s.status='suspended';s.applied=false;s.updatedAt='5';}
        return {message:'تم تحديث السجل'};
      };
    });
    for(const file of bundle.outputFiles) {
      if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
      else await page.addScriptTag({content:file.text});
    }
    const button=name=>page.getByRole('button',{name,exact:true});
    const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await button('+ إضافة موقع بعيد').click();
    await page.getByLabel('اسم الموقع البعيد').fill('المكلا');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('input')).some(input=>input.value==='10.85.1.3'));
    await fits();
    await button('+ حفظ الموقع البعيد وتوليد الخطوات').click();
    await page.getByText(/سكربت التهيئة الأولية/).waitFor();
    await fits();
    assert.doesNotMatch(await page.locator('main').innerText(),/sudo|ssh |root@|HUB_PUBLIC_KEY/i);
    const sent=await page.evaluate(()=>window.sent[0]);
    assert.equal(sent.gatewayId,'gw_'+'a'.repeat(24));assert.equal(sent.awsOnly,false);
    assert.equal(sent.dellTunnelIp,'10.85.1.2');assert.equal(sent.tunnelIp,'10.85.1.3');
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
    await button('تطبيق الربط').waitFor();
    assert.ok(await button('تطبيق الربط').isDisabled());
    await button('معاينة الطرفين').click();
    await button('تطبيق الربط').click();
    await button('التحقق من الاتصال').waitFor();
    assert.ok(await button('تفعيل RADIUS').isDisabled());
    await button('التحقق من الاتصال').click();
    await page.getByText('متصل للإدارة',{exact:true}).waitFor();
    assert.equal(await button('تفعيل RADIUS').isDisabled(),false);
    await page.getByText('الإيقاف والنقل والاسترداد').click();
    await button('إيقاف الموقع').click();
    await page.getByText('موقوف',{exact:true}).waitFor();
    await fits();
    assert.deepEqual(errors,[]);
    assert.deepEqual(await page.evaluate(()=>window.sent.map(r=>r.action??'-')),['-','edit','preview','apply','-','suspend']);
    console.log('PASS Mukalla dashboard RTL',width,dark?'dark':'light');
    await page.close();
  }
}finally{await browser.close();}
