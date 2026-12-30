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
    let tests = 0, blocked = 0, errors = 0;
    const source = { id: 'r', username: 'lab', description: 'original', name: 'router', type: 'mikrotik', port: 8728, ports: 1812,
      isActive: true, authMode: 'radius', nasname: '192.0.2.23', ipAddress: '192.0.2.22', updatedAt: '2036-01-01T00:00:00Z',
      hasSecret: true, hasPassword: true, latitude: 3, longitude: 6 };
    page.on('pageerror', () => { errors++; });
    await page.route('**/*', async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      const api = '/api/network/routers';
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div id="root"></div>' });
      if (pathname === api && request.method() === 'GET') return route.fulfill({ json: { routers: [source], vpnClients: [] } });
      if (pathname === api + '/status') return route.fulfill({ json: { statusMap: {} } });
      if (pathname === api + '/onboarding')return route.fulfill({json:{servers:[{address:'192.168.88.8',dev:'lab'}],deployment:'local'}});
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
        return route.fulfill({ json: { success: true, identity: 'lab', message: 'verified', usedPort: 8728 } });
      }
      if (pathname === api && request.method() === 'PUT') {
        const patch = request.postDataJSON();
        edits.push(Object.keys(patch).sort());
        Object.assign(source, patch);
        return route.fulfill({ json: { success: true, router: source } });
      }
      if (pathname === api && request.method() === 'POST') {
        const data = request.postDataJSON();
        if(data.connection){
          assert.equal(data.connection.method,'LAN_DIRECT');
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
    const edit = () => page.getByTitle('تعديل الراوتر').click();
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
      await page.getByRole('button',{name:/إعداد متقدم/}).click();
      await page.getByText('نموذج الأجهزة والاتصالات السابق').click();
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
        await verify();
        await field('port').fill('8730');
        await form.getByText('verified').waitFor({ state: 'hidden' });
        await verify();
      }
      await save();
      await form.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(creates, [
      { type: 'other', login: false, tests: 0 }, { type: 'gateway', login: false, tests: 0 }, { type: 'mikrotik', login: true, tests: 2 },
    ]);
    await page.getByText('network.addRouter',{exact:true}).first().click();
    await page.getByRole('button',{name:/محلي مباشر/}).click();
    await page.getByRole('button',{name:/ربط يدوي عبر/}).click();
    assert.equal(await page.locator('section[aria-label="إضافة راوتر"]').getAttribute('dir'),'rtl');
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
    await page.locator('section[aria-label="إضافة راوتر"]').getByRole('button',{name:'إغلاق'}).click();
    await page.getByText('network.addRouter',{exact:true}).first().click();
    await page.getByRole('button',{name:/محلي مباشر/}).click();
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
    console.info(`PASS ${width}px · metadata-only and zero coordinates, refreshed card, three device types and invalidation of a stale test, Arabic LAN preview without API or secret disclosure.`);
    await page.close();
  }
} finally { await browser.close(); }
