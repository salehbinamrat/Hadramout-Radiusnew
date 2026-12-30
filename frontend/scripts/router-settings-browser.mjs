// Real React Query reads, form submission and list refresh. Every request is intercepted.
// No transport or configuration secret is written to the test output.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = {
  '@/hooks/usePermissions': 'export const usePermissions=()=>({hasPermission:()=>true,loading:false,isSuperAdmin:true})',
  '@/components/cyberpunk/CyberToast': 'export const useToast=()=>({addToast:()=>{}})',
  '@/components/MapPicker': 'export default ()=>null',
  '@/components/network/RadiusConnectionStatusPanel': 'export default ()=>null',
  '@/components/admin/RouterDiagnosticModal': 'export const RouterDiagnosticModal=()=>null',
  '@/lib/sweetalert': 'export const showSuccess=()=>{},showError=()=>{window.rejected=true},showConfirm=async()=>false',
  '@/hooks/useTranslation': 'export const useTranslation=()=>({t:key=>key})',
};
const bundle = await build({
  stdin: { loader: 'tsx', resolveDir: root, contents: `
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import Page from './src/app/admin/network/routers/page';
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);` },
  bundle: true, write: false, outfile:'router-settings.js', jsx: 'automatic', platform: 'browser', format: 'iife', tsconfig: path.join(root,'tsconfig.json'),
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '""' },
  plugins: [{ name: 'router-settings', setup(b) {
    b.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(fixtures, path) ? { path, namespace: 'mock' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: fixtures[path], loader: 'js' }));
  }}],
});
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const width of [393, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const edits = [], creates = [], local = [];
    let tests = 0, blocked = 0, errors = 0, discoveries = 0, generated = '';
    let rejectProbe = false, rejectEdit = false;
    await page.context().grantPermissions(['clipboard-write','clipboard-read']);
    let newRouter, stale = false;
    const source = { id: 'r', username: 'lab', description: 'original', name: 'router', type: 'mikrotik', port: 8728, ports: 1812,
      isActive: true, authMode: 'radius', nasname: '192.0.2.23', ipAddress: '192.0.2.22', updatedAt: '2036-01-01T00:00:00Z',
      hasSecret: true, hasPassword: true, latitude: 3, longitude: 6 };
    page.on('pageerror', () => { errors++; });
    await page.route('**/*', async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      const api = '/api/network/routers';
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div id="root"></div>' });
      if (pathname === api && request.method() === 'GET') return route.fulfill({ json: { routers: newRouter ? [newRouter, source] : [source], vpnClients: [] } });
      if (pathname === api + '/status') return route.fulfill({ json: { statusMap: {} } });
      if (pathname === api + '/onboarding') {
        discoveries++;
        return route.fulfill({json:{servers:[{address:'192.168.88.8',dev:'lab'}],deployment:'local'}});
      }
      if (pathname === api+'/n/setup-radius') {
        assert.deepEqual(request.postDataJSON(),{service:'hotspot',server:'hs1',profile:'prof1'});
        const script=':local hrSecret ""';
        return route.fulfill({json:{script,scriptRos6:script+'\n# v6',scriptRos7:script+'\n# v7',
          localUpdatedAt:stale?'2036-02-01T00:00:00Z':newRouter.updatedAt,config:{nasSrcAddress:newRouter.nasname}}});
      }
      if (pathname === api+'/new/local-profiles') {
        const body=request.postDataJSON();
        local.push(body);
        if(body.action==='preview') return route.fulfill({json:{
          operation:'op',identity:'MAIN',server:'192.168.88.8',source:'192.168.88.1',existing:false,
          profiles:[{id:'*1',name:'مبيعات',servers:['A','B'],radius:false,accounting:false},
            {id:'*2',name:'اختبار',servers:['C'],radius:false,accounting:true}]}});
        if(body.action==='rollback')return route.fulfill({json:{state:'LAN_RESTORED',message:'اكتملت الاستعادة'}});
        if(width===393&&!body.externalConfirmed)return route.fulfill({json:{state:'EXTERNAL',message:'راجع الجدار'}});
        return route.fulfill({json:{state:'LAN_APPLIED',operation:'op',message:'اكتمل الربط'}});
      }
      if (pathname === api + '/test') {
        tests++;
        const payload = request.postDataJSON();
        assert.deepEqual(Object.keys(payload).sort(), ['ipAddress','password','port','username']);
        if (rejectProbe) return route.fulfill({json: {success: false, message: 'تعذّر الاتصال بحساب الاختبار'}});
        return route.fulfill({ json: { success: true, identity: 'lab', message: 'verified', usedPort: 8728 } });
      }
      if (pathname === api && request.method() === 'PUT') {
        const patch = request.postDataJSON();
        if (rejectEdit) return route.fulfill({status:400, json:{error:'رفض الراوتر الاتصال. لم يُحفظ التعديل.'}});
        edits.push(Object.keys(patch).sort());
        Object.assign(source, patch);
        return route.fulfill({ json: { success: true, router: source } });
      }
      if (pathname === api && request.method() === 'POST') {
        const data = request.postDataJSON();
        if(data.connection){
          assert.equal(data.connection.method,'PRIVATE_ROUTED');
          assert.equal(data.connection.serverIp,'192.168.88.8');
          assert.equal(data.nasIpAddress,data.ipAddress);
          if(data.connection.managed){
            assert.equal(data.port,8729);
            assert.equal(data.connection.service,'hotspot');
            assert.ok(!('secret' in data)&&data.username&&data.password&&!data.vpnClientId);
          }else{
            assert.equal(data.connection.version,width===393?'v6':'v7');
            assert.ok(!data.password&&!data.username&&!data.vpnClientId);
          }
        }
        if (!data.connection && data.type === 'mikrotik') {
          assert.equal(data.authMode,'radius');
          assert.ok(!data.nasIpAddress && !data.vpnClientId);
          assert.ok(/^[0-9a-f]{32}$/.test(data.secret));
          generated = data.secret;
          newRouter = {...source, name:data.name, ipAddress:data.ipAddress, nasname:data.ipAddress, id:'n'};
          creates.push({type:data.type, login:!!data.username && !!data.password, tests});
          return route.fulfill({json:{success:true, router:newRouter}});
        }
        creates.push({ type: data.type, login: !!data.username && !!data.password, tests });
        return route.fulfill({ json: { success: true, router: { id: 'new' } } });
      }
      blocked++;
      return route.abort();
    });

    await page.goto('https://localhost/');
    await page.addStyleTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.css')).text});
    await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js')).text});
    const form = page.locator('form');
    const field = name => form.locator(`[name="${name}"]`);
    const edit = () => page.getByTitle('تعديل الراوتر').last().click();
    const save = () => form.locator('[type=submit]').click();
    await edit();
    await field('description').fill('modified');
    await save();
    await page.getByText('modified', { exact: true }).waitFor();
    await edit();
    await field('latitude').fill('0');
    await field('longitude').fill('0');
    await save();
    await form.waitFor({ state: 'hidden' });
    assert.deepEqual(edits, [['description', 'expectedUpdatedAt', 'id'], ['expectedUpdatedAt', 'id', 'latitude', 'longitude']]);
    assert.equal(tests, 0);
    for (const type of ['other', 'gateway', 'mikrotik']) {
      await page.getByText('network.addRouter', { exact: true }).first().click();
      assert.equal(await page.getByRole('dialog').getAttribute('dir'),'rtl');
      assert.equal(await field('type').inputValue(),'mikrotik');
      assert.equal(await field('port').inputValue(),'8728');
      assert.equal(await field('coaPort').count(),0);
      assert.deepEqual(await form.locator('[name]').evaluateAll(els=>els.map(el=>el.name)),
        ['name','description','type','ipAddress','latitude','longitude','port','username','password','nasIpAddress','secret']);
      assert.equal(await form.locator('[name=server],[name=family],[name=source],[name=branch]').count(),0);
      assert.equal(await page.getByText(/محلي مباشر|معاينة الإعداد|نموذج الأجهزة والاتصالات السابق/).count(),0);
      await field('name').fill('gateway-name');
      await field('type').selectOption(type);
      await field('ipAddress').fill('192.0.2.24');
      if (type === 'mikrotik') {
        await field('username').fill('lab');
        await field('password').fill(crypto.randomUUID());
        await save();
        assert.equal(await page.evaluate(() => window.rejected), true);
        const verify = async () => {
          await page.getByLabel('اختبار اتصال الجهاز').click();
          await form.getByText('verified').waitFor();
        };
        rejectProbe=true;
        await page.getByLabel('اختبار اتصال الجهاز').click();
        await form.getByText('تعذّر الاتصال بحساب الاختبار').waitFor();
        await save();
        assert.equal(creates.length,2);
        rejectProbe=false;
        await verify();
        await field('port').fill('8730');
        await form.getByText('verified').waitFor({ state: 'hidden' });
        await verify();
      }
      await save();
      await form.waitFor({ state: 'hidden' });
    }
    assert.equal(discoveries, 0);
    assert.equal(await page.getByRole('dialog').count(),0);
    const dialog = page.locator('body');
    await dialog.getByText('نسخ مفتاح RADIUS').waitFor();
    assert.ok(generated && !(await dialog.innerText()).includes(generated));
    await dialog.getByText('نسخ مفتاح RADIUS').click();
    await dialog.getByText(/تم نسخ مفتاح/).waitFor();
    assert.equal(await page.evaluate(s=>navigator.clipboard.readText().then(t=>s===t),generated),true);
    await dialog.getByText('إظهار المفتاح مؤقتًا').click();
    assert.ok((await dialog.innerText()).includes(generated));
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await dialog.getByText('إظهار المفتاح مؤقتًا').waitFor();
    assert.ok(!(await dialog.innerText()).includes(generated));
    assert.equal(await page.evaluate(s=>JSON.stringify([localStorage,sessionStorage]).includes(s),generated),false);
    const openScript=async()=>{
      await page.getByTitle('Setup RADIUS Client').first().click();
      const scope=page.getByRole('dialog',{name:'تحديد نطاق RADIUS'});
      await scope.getByLabel(/اسم خادم Hotspot/).fill('hs1');
      await scope.getByLabel(/ملف التعريف/).fill('prof1');
      await scope.getByText('معاينة الأوامر').click();
      await page.getByText('RouterOS 7.x').waitFor();
    };
    await openScript();
    assert.ok((await page.locator('pre').innerText()).endsWith('# v7'));
    await page.getByText('RouterOS 6.x').click();
    assert.ok((await page.locator('pre').innerText()).endsWith('# v6'));
    assert.ok(!(await dialog.innerText()).includes(generated));
    await page.getByText('network.copyScript (ROS 6)').click();
    await page.waitForFunction(async k=>(await navigator.clipboard.readText())===':local hrSecret "' + k + '"\n# v6', generated);
    await page.getByLabel('إغلاق',{exact:true}).click();
    stale=true;
    await openScript();
    await page.getByText(/نسخ القالب دون السر/).click();
    await page.waitForFunction(async ()=>(await navigator.clipboard.readText())===':local hrSecret ""\n# v7');
    await page.getByLabel('إغلاق',{exact:true}).click();
    await page.getByText('إزالة المفتاح من الصفحة').click();
    assert.equal(await page.getByText('نسخ مفتاح RADIUS').count(),0);
    await edit();
    await field('nasIpAddress').fill('192.0.2.55');
    await save();
    await form.waitFor({state:'hidden'});
    assert.deepEqual(edits.at(-1),['expectedUpdatedAt','id','nasIpAddress']);
    assert.equal(tests,3);
    await edit();
    rejectEdit=true;
    await field('ipAddress').fill('192.0.2.31');
    await save();
    await form.getByText(/لم يُحفظ التعديل/).waitFor();
    assert.equal(await field('ipAddress').inputValue(),'192.0.2.31');
    await form.getByText('common.cancel').click();
    rejectEdit=false;
    assert.deepEqual(creates, [
      { type: 'other', login: false, tests: 0 }, { type: 'gateway', login: false, tests: 0 }, { type: 'mikrotik', login: true, tests: 3 },
    ]);
    await page.getByRole('button',{name:'ربط راوتر سحابي'}).click();
    await page.getByRole('button',{name:/نفق خاص قائم لموقع بعيد/}).click();
    await page.getByRole('button',{name:/ربط يدوي عبر/}).click();
    assert.equal(await page.locator('section[aria-label="ربط راوتر سحابي"]').getAttribute('dir'),'rtl');
    await page.waitForFunction(()=>document.querySelector('[name=server]')?.value==='192.168.88.8');
    assert.equal(await form.locator('[name=username],[name=hubTunnelIp]').count(),0);
    await field('name').fill('فرع الاختبار');
    await field('family').selectOption(width===393?'v6':'v7');
    await field('ipAddress').fill('192.168.88.2');
    await page.getByLabel(/استخدام عنوان الإدارة مصدرًا/).check();
    await page.getByRole('button',{name:'توليد سر فريد'}).click();
    assert.equal(await field('secret').getAttribute('type'),'text');
    assert.ok(await field('secret').evaluate(input=>input.value.length===48));
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.locator('[name=secret][type=password]').waitFor();
    await page.getByRole('button',{name:'إظهار السر مؤقتًا'}).click();
    assert.equal(await field('secret').getAttribute('type'),'text');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('[name=secret][type=password]').waitFor();
    const key=crypto.randomUUID();
    await field('secret').fill(key);
    await form.locator('details summary').click();
    await field('version').fill(width===393?'7.18.2':'6.49.17');
    await page.getByText('معاينة الإعداد',{exact:true}).click();
    await page.getByText(/الإصدار التفصيلي يختلف/).waitFor();
    assert.equal(creates.length,3);
    await field('version').fill('');
    await form.locator('details summary').click();
    await page.getByText('معاينة الإعداد',{exact:true}).click();
    assert.equal(creates.length,3);
    assert.equal((await page.locator('body').innerText()).includes(key),false);
    await page.getByText('تأكيد تسجيل الراوتر').click();
    await page.getByText('متابعة إعداد الراوتر وفحص الاتصال').waitFor();
    assert.equal(creates.length,4);
    assert.equal(await page.getByText('معاينة سكربت MikroTik',{exact:true}).getAttribute('href'),'/admin/network/routers?script=new');
    assert.equal(await page.getByText('متابعة إعداد الراوتر وفحص الاتصال').getAttribute('href'),'/admin/network/routers/new?tab=radius');
    assert.equal(await page.evaluate(k=>JSON.stringify([localStorage,sessionStorage]).includes(k),key),false);
    await page.locator('section[aria-label="ربط راوتر سحابي"]').getByRole('button',{name:'إغلاق'}).click();
    await page.getByRole('button',{name:'ربط راوتر سحابي'}).click();
    await page.getByRole('button',{name:/نفق خاص قائم لموقع بعيد/}).click();
    await page.getByRole('button',{name:/ربط تلقائي عبر/}).click();
    await page.getByLabel(/استخدام عنوان الإدارة مصدرًا/).check();
    await page.waitForFunction(()=>document.querySelector('[name=server]')?.value==='192.168.88.8');
    assert.equal(await field('secret').count(),0);
    await field('name').fill('المركز');
    await field('ipAddress').fill('192.168.88.1');
    await field('username').fill('lab');
    await field('password').fill(crypto.randomUUID());
    await page.getByText('معاينة الإعداد',{exact:true}).click();
    await page.getByText('تأكيد تسجيل الراوتر').click();
    await page.getByText(/مشترك بين 2 خوادم/).waitFor();
    assert.equal(creates.length,5);
    const apply=page.getByRole('button',{name:'تفعيل البروفايلات المحددة'});
    assert.equal(await apply.isDisabled(),true);
    await page.getByRole('checkbox',{name:/مبيعات/}).check();
    await page.getByText('1 بروفايل · 2 خوادم').waitFor();
    assert.deepEqual(local,[{action:'preview'}]);
    await apply.click();
    assert.deepEqual(local[1],{action:'apply',approved:true,operation:'op',selected:['*1']});
    if(width===393){
      await page.getByText('راجع الجدار').waitFor();
      assert.equal(await apply.isDisabled(),true);
      await page.getByRole('checkbox',{name:/تحققت من السماح/}).check();
      await apply.click();
      assert.equal(local[2].externalConfirmed,true);
    }
    await page.getByText('اكتمل الربط').waitFor();
    await page.getByText('استعادة إعدادات الربط').click();
    await page.getByText('تأكيد الاستعادة').click();
    await page.getByText('اكتملت الاستعادة').waitFor();
    assert.deepEqual(local.at(-1),{action:'rollback',operation:'op',approved:true});
    console.info('PASS local Hotspot selection, shared servers, apply and rollback',width);
    assert.equal(blocked + errors, 0);
    console.info(`PASS ${width}px · metadata-only and zero coordinates, refreshed card, three device types and invalidation of a stale test, Plus local form, isolated NAS edit, one-time key, private tunnel preview.`);
    await page.close();
  }
} finally { await browser.close(); }
