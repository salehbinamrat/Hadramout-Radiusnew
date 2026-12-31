// The actual page, API client and React Query use an intercepted browser fixture.
// No request can reach a real dish, the public internet or a backend.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const frontend = process.argv[2] ? path.resolve(process.argv[2], 'frontend') : fileURLToPath(new URL('../', import.meta.url));
const bundle = await build({
  stdin: { contents: `
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {AdminPermissionsContext} from './src/app/admin/admin-context';
    import Page from './src/app/admin/network/starlink/page';
    const perms=location.search==='?both'?['network.view','network.edit','starlink.view','starlink.edit']:
      location.search==='?accounts'?['starlink.view']:location.search==='?denied'?[]:
      location.search?['network.view']:['network.view','network.edit'];
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminPermissionsContext.Provider value={perms}><Page/></AdminPermissionsContext.Provider>
      </QueryClientProvider>);`, resolveDir: frontend, loader: 'tsx' },
  bundle: true, write: false, jsx: 'automatic', platform: 'browser', format: 'iife',
  nodePaths: [fileURLToPath(new URL('./node_modules', import.meta.url))],
  define: { 'process.env.NEXT_PUBLIC_API_URL': '""', 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'source', setup(b) {
    b.onResolve({ filter: /^@\/lib\/api(\/client|\/hooks)?$/ }, args => ({
      path: path.join(frontend,'src/lib/api',args.path.endsWith('/hooks') ? 'hooks.ts' : 'client.ts'),
    }));
  } }],
});
// The invoice-browser workflow builds Next first. An unstyled CI pass hides
// dark-mode, responsive layout and contrast regressions.
const chunks = process.env.STARLINK_CSS_DIR || (process.env.CI === 'true' && path.join(frontend, '.next/static/chunks'));
const css = chunks ? (await Promise.all((await readdir(chunks, { recursive: true }))
  .filter(name => name.endsWith('.css')).map(name => readFile(path.join(chunks, name), 'utf8')))).join('\n') : '';
if (chunks) assert.ok(css.trim(), 'Missing compiled Starlink styles');
const routers = [{ id: 'r1', name: 'راوتر الوادي' }, { id: 'r2', name: 'راوتر الساحل' }];
const areas = [{ id: 'a1', name: 'الوادي' }, { id: 'a2', name: 'الساحل' }];
const time = n => new Date(Date.UTC(2026, 11, 20, 4, n)).toISOString();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const width of [360, 390, 768, 1440]) for (const theme of (css ? ['light', 'dark'] : ['light'])) {
    const page = await browser.newPage({ viewport: { width, height: 820 }, colorScheme: theme, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const errors = [], patches = [], calls = [];
    const accountCalls = [];
    let accountMode = 'ok', inventoryMode = 'ok';
    let mode = 'ok', saved, posted, canEdit = true, generation = 0;
    let configuration = { source: 'inventory', state: 'ok', messageAr: null };
    const rows = Array.from({ length: 505 }, (_, i) => ({
      id: 'dish-' + i, name: 'صحن ' + (i + 1), site: 'موقع ' + i, latitude: null, longitude: null,
      kitNumber: null, notes: null, updatedAt: time(0), endpointKey: 'path' + i, linked: i !== 24,
      routerId: i === 24 ? null : 'r1', areaId: i === 24 ? null : 'a1', wanPort: i === 24 ? null : 'wan' + i,
      routerName: routers[0].name, areaName: areas[0].name, identityConfigured: true, routeConfigured: true, history: [],
    }));
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
    const billingCalls = [], attachments = [], links = [];
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<!doctype html><html lang="ar" dir="rtl" class="' + theme + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root" class="hadramout-admin"></div></body></html>' });
      if (accountMode === 'batch' && url.pathname.startsWith('/api/network/starlink/profiles/')) {
        const key = url.pathname.split('/').pop()
        const data=req.postDataJSON()
        if(data.action==='dish'){
          links.push([key,data.terminalId,data.updatedAt])
          return route.fulfill({json:{success:true}})
        }
        billingCalls.push(key)
        return key === 'b' ? route.fulfill({status:409,json:{code:'AUTH',error:'renew'}}) : route.fulfill({json:{success:true}})
      }
      if (url.pathname === '/api/network/starlink/profiles') {
        if (req.method()==='POST' && accountMode==='batch'){
          const body=req.postDataJSON()
          if(body.action==='attach'){
            assert.equal(req.headers()['x-starlink-document'],'redacted')
            assert.equal(body.redacted,true)
            assert.equal(body.version,time(0))
            assert.equal('name' in body,false)
            attachments.push(body.billId)
            return attachments.length===1 ? route.fulfill({status:409,json:{error:'review'}}) : route.fulfill({json:{success:true}})
          }
          assert.equal(body.action,'queue')
          assert.equal(body.targets.length,3)
          return route.fulfill({json:{success:true,jobs:body.targets.map(t=>({id:'test',profileId:t.id,version:t.version}))}})
        }
        accountCalls.push(req.method());
        if (accountMode === 'denied') return route.fulfill({ status: 403, json: { error: 'PRIVATE-ERROR' } });
        const profile = { id: 'account-device', name: 'ستارلينك 1', version: time(0), group: null,
          billingStatus: 'UNKNOWN', needsUpdate: true, source: null, balanceDue: null, days: null };
        return route.fulfill({ json: {
          success: true, profiles: accountMode === 'bad-row' ? [null] : accountMode==='batch' ?
          ['a','b','c','d','e'].map(id=>({...profile,id,name:'اختبار '+id,group:id==='d'?'a':id,enterprise:id!=='e',accountNumber:'ACC-••••LAB',billingStatus:'NO_DUE'})) : [profile],
          grants: accountMode === 'partial' ? undefined : ['view','open','edit','create'],
          dishAccess:accountMode==='batch',
          history:accountMode==='batch' ? ['a','b'].map(id=>({
            id,group:id,origin:'MANUAL',review:false,reference:'DOC-'+id,updatedAt:time(0),
            current:{amount:20,currency:'USD'},events:[],attachments:[],
          })) : [],
          billingTotals: { minorUnits: {}, review: 0 },
        } });
      }
      if (url.pathname !== '/api/network/starlink') return route.abort();
      const json = (value, status = 200) => route.fulfill({ status, json: value });
      const q = url.searchParams.get('q');
      const number = Number(url.searchParams.get('page'));
      calls.push([number, q, req.method()]);
      if (req.method() === 'GET') {
        const selected = inventoryMode === 'partial' ? [{id:'old',name:'قديم',site:'الوادي'}] :
          inventoryMode === 'empty' ? [] : q ? rows.filter(row => row.name === q) : rows;
        return json({ success: true, terminals: selected.slice(24 * (number - 1), 24 * number), tools: { grpcurl: true, definition: true },
          routers, areas, canEdit, configuration, total: selected.length, page: number, pageSize: 24, hasMore: number * 24 < selected.length });
      }
      const data = req.postDataJSON();
      if (req.method() === 'POST') { posted = data; return json({ success: true, terminal: { ...data, id: 'created' } }, 201); }
      const dish = rows.find(r => r.id === data.id);
      if (!dish || dish.updatedAt !== data.updatedAt) return json({ error: 'version' }, 409);
      if (req.method() === 'PUT') {
        saved = data;
        Object.assign(dish, data, { linked: true, routerName: routers.find(r => r.id === data.routerId).name,
          areaName: areas.find(a => a.id === data.areaId).name, history: [], updatedAt: time(++generation) });
        return json({ success: true, terminal: dish });
      }
      patches.push(data);
      const common = { success: true, id: data.id, checkedAt: time(++generation), updatedAt: dish.updatedAt };
      if (data.action === 'reachability') return json(dish.id === 'dish-1'
        ? { ...common, state: 'port-unreachable', latencyMs: 9999 } : { ...common, state: 'port-reachable', latencyMs: 17 });
      if (mode === 'wrong-dish') return json({ ...common, id: 'dish-1', state: 'diagnostics-verified', diagnostics: { softwareVersion: 'wrong-dish' } });
      if (mode === 'mismatch') return json({ ...common, state: 'identity-mismatch', diagnostics: { id: 'PRIVATE-UT' } });
      if (mode === 'conflict' || mode === 'stale') {
        Object.assign(dish, { updatedAt: time(++generation), wanPort: 'changed-' + mode, history: [] });
        if (mode === 'conflict') return json({ error: 'PRIVATE-UT' }, 409);
        return json({ ...common, state: 'diagnostics-verified', diagnostics: { softwareVersion: 'stale-result' } });
      }
      const diagnostics = {
        id: 'PRIVATE-UT', stowed: false, overageRateLimited: true, activeAlerts: mode === 'ok' ? ['obstructed'] : [],
        softwareVersion: 'lab-' + dish.id, disablementCode: 'NO_ACTIVE_ACCOUNT',
      };
      dish.history.unshift({ checkedAt: common.checkedAt, diagnostics,
        recoveredAlerts: mode === 'recovery' ? ['obstructed'] : null });
      return json({ ...common, state: 'diagnostics-verified', diagnostics, recoveredAlerts: dish.history[0].recoveredAlerts });
    });
    const mount = async query => {
      await page.goto('https://starlink.invalid/' + query);
      if (css) await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
    };
    const open = async query => {
      await mount(query);
      await page.getByRole('heading', { name: 'صحن 1', exact: true }).waitFor();
    };
    const first = page.locator('article').first(), second = page.locator('article').nth(1);
    const button = (name, root = page) => root.getByRole('button', { name, exact: true });
    const show = text => page.getByText(text).first().waitFor();
    const diagnose = () => button('قراءة التشخيص', first).click();
    await open('');
    assert.equal(patches.length, 0);
    await show('505');
    await button('فحص الوصول', first).click();
    await show('زمن فتح المنفذ 17');
    await button('فحص الوصول', second).click();
    await show('تعذر الوصول إلى منفذ الإدارة');
    assert.doesNotMatch(await second.innerText(), /9999|17 ملّي|صحن 1\b/);
    await diagnose();
    await show('عوائق أمام الصحن');
    await show('لا يوجد اشتراك نشط');
    await show('وضع التخزين · غير مفعّل');
    await show('تقييد السرعة بعد استهلاك الباقة · نعم');
    await show('زمن فتح المنفذ 17');
    assert.doesNotMatch(await second.innerText(), /عوائق أمام الصحن/);
    await show('قد تكون القراءة جزئية');
    assert.equal(await first.getByText(/تأكّد زوال/).count(), 0);
    mode = 'recovery';
    await diagnose();
    const recovery = first.getByRole('status').filter({ hasText: 'تأكّد زوال · عوائق أمام الصحن' });
    await recovery.waitFor();
    if (css) {
      const ratio = await recovery.evaluate(el => {
        // Render computed CSS colors (including oklch) in sRGB.
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        function luminance(color) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const rgba = ctx.getImageData(0, 0, 1, 1).data;
          if (rgba[3] !== 255) throw new Error('Expected opaque text and card background');
          const [r, g, b] = Array.from(rgba, v => v / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
          return .2126 * r + .7152 * g + .0722 * b;
        }
        const ink = luminance(getComputedStyle(el).color);
        const base = luminance(getComputedStyle(el.closest('article')).backgroundColor);
        return (Math.max(base, ink) + .05) / (Math.min(base, ink) + .05);
      });
      assert.ok(ratio >= 4.5, JSON.stringify({ width, theme, ratio }));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
      console.log('PASS Starlink recovery contrast', width, theme, ratio.toFixed(2));
      if (process.argv[3]) await first.screenshot({ path: path.join(process.argv[3], 'recovery-' + width + '-' + theme + '.png') });
    }
    assert.equal(await second.getByText(/تأكّد زوال/).count(), 0);
    await first.locator('summary').click();
    await show('زالت التنبيهات');
    assert.equal(await first.locator('li').count(), 2);
    mode = 'wrong-dish';
    await diagnose();
    await show('تعذّر إكمال الفحص');
    assert.doesNotMatch(await first.innerText(), /wrong-dish/);
    mode = 'mismatch';
    await diagnose();
    await show('لا يطابق الإعداد');
    assert.doesNotMatch(await first.innerText(), /lab-dish|PRIVATE-UT|عوائق أمام الصحن/);
    await button('تعديل', first).click();
    await page.getByLabel('خط العرض (اختياري)').fill('١٥٫٩');
    await page.getByLabel('خط الطول (اختياري)').fill('٤٨');
    await page.getByLabel('الموقع المسجّل').selectOption('a2');
    await page.getByLabel('الراوتر').selectOption('r2');
    assert.equal(await page.getByLabel('واجهة WAN').inputValue(), '');
    await page.getByLabel('واجهة WAN').fill('ether2');
    assert.ok(await button('حفظ').isDisabled());
    await page.getByRole('checkbox').check();
    await button('حفظ').click();
    await show('تم حفظ الجهاز.');
    await show('ether2');
    assert.equal(saved.updatedAt, time(0));
    assert.deepEqual([saved.latitude, saved.longitude, saved.areaId, saved.routerId, saved.wanPort, saved.confirmRelink],
      [15.9,48,'a2','r2','ether2',true]);
    assert.doesNotMatch(await first.innerText(), /17 ملّي|لا يطابق الإعداد/);
    assert.match(await second.innerText(), /تعذر الوصول إلى منفذ الإدارة/);
    mode = 'stale';
    await diagnose();
    await show('changed-stale');
    assert.doesNotMatch(await first.innerText(), /stale-result/);
    mode = 'conflict';
    await diagnose();
    await show('changed-conflict');
    assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE-UT/);
    assert.deepEqual(patches.slice(0,2).map(item => item.id), ['dish-0', 'dish-1']);
    assert.ok(patches.every(p => p.updatedAt));
    await button('التالي').click();
    await page.getByRole('heading', { name: 'صحن 25', exact: true }).waitFor();
    assert.ok(await button('فحص الوصول', first).isDisabled());
    assert.ok(await button('قراءة التشخيص', first).isDisabled());
    await page.getByRole('searchbox').fill('اسم تجريبي');
    await show('لا توجد أجهزة مطابقة.');
    assert.deepEqual(calls.at(-1), [1,'اسم تجريبي','GET']);
    await page.getByRole('searchbox').fill('صحن 505');
    await show('صحن 505');
    await button('إضافة صحن').click();
    await page.getByLabel('اسم الجهاز').fill('صحن جديد');
    await page.getByLabel('وصف الموقع').fill('الموقع الرئيسي');
    await button('حفظ').click();
    assert.equal(posted, undefined);
    await page.getByLabel('الموقع المسجّل').selectOption('a1');
    await page.getByLabel('الراوتر').selectOption('r1');
    await page.getByLabel('واجهة WAN').fill('wan501');
    await button('حفظ').click();
    await page.locator('form').waitFor({ state: 'hidden' });
    assert.deepEqual([posted.areaId, posted.routerId, posted.wanPort], ['a1','r1','wan501']);
    configuration = { source:'legacy', state:'too-large', messageAr:'تجاوز إعداد الهويات 16,000 بايت' };
    await button('تحديث السجل').click();
    await show('تجاوز إعداد الهويات');
    assert.ok(await button('قراءة التشخيص', first).isDisabled());
    configuration = { source:'legacy', state:'partial', messageAr:'بعض الهويات غير صالحة' };
    await button('تحديث السجل').click();
    await show('بعض الهويات غير صالحة');
    assert.ok(await button('قراءة التشخيص', first).isEnabled());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    canEdit = false;
    await button('تحديث السجل').click();
    await button('تعديل', first).waitFor({ state:'hidden' });
    canEdit = true;
    await open('?view');
    assert.equal(await button('تعديل').count(), 0);
    assert.equal(await button('قراءة التشخيص').count(), 0);
    assert.deepEqual(accountCalls, []);
    const before = calls.length;
    await mount('?denied');
    await show('ليست لديك صلاحية عرض حسابات ستارلينك');
    await page.waitForTimeout(380);
    assert.equal(calls.length, before);
    assert.deepEqual(accountCalls, []);
    await mount('?accounts');
    await show('بانتظار الربط');
    assert.equal(calls.length, before);
    assert.equal(await button('تحديث السجل').count(), 0);
    assert.ok(await button('تحديث الكل').isDisabled())
    assert.equal(await page.getByRole('dialog').count(),0)
    accountMode='batch'
    await mount('?accounts')
    await show('لا مستحق حاليًا')
    await button('الحسابات').click()
    if(css && process.argv[3]) await page.screenshot({path:path.join(process.argv[3],'billing-'+width+'-'+theme+'.png')})
    if(css) assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    page.once('dialog',d=>d.accept())
    await button('تحديث الكل').click()
    await show('تعثر 1')
    assert.deepEqual(billingCalls,['d','b','c'])
    assert.equal(await page.getByRole('dialog').count(),0)


    await button('الفواتير').click()
    await page.getByText('إرفاق ملفات PDF دفعة واحدة').click()
    await page.getByLabel('ملفات الأرشيف المنقحة').setInputFiles(['one','two'].map(name=>({
      name:name+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 '+name+' synthetic %%EOF'),
    })))
    const upload=button('حفظ الملفات بعد المراجعة')
    assert.ok(await upload.isDisabled())
    await page.getByLabel('فاتورة المستند 1').selectOption({index:2})
    await page.getByLabel('فاتورة المستند 2').selectOption({index:1})
    page.once('dialog',d=>d.accept())
    await upload.click()
    await show('تأكد حفظ 1 من 2')
    assert.deepEqual(attachments,['b','a'])
    page.once('dialog',d=>d.accept())
    await upload.click()
    await show('تأكد حفظ 1 من 1')
    assert.deepEqual(attachments,['b','a','b'])
    await open('?both')
    await button('اختيار الحساب لهذا الصحن').first().click()
    await page.getByLabel('ملف الحساب للصحن').selectOption('b')
    page.once('dialog',d=>d.accept())
    await button('تأكيد إسناد الصحن').click()
    await show('تم ربط الصحن بالملف المحدد')
    assert.deepEqual(links,[['b',rows[0].id,rows[0].updatedAt]])
    await button('الأجهزة').click()
    await page.getByText('خيارات الجهاز',{exact:true}).first().click()
    await button('اختيار صحن من الجرد').click()
    await button('الصحون التالية').click()
    page.once('dialog',d=>d.accept())
    await button('صحن 26 · موقع 25').click()
    await show('تم ربط الصحن بالملف المحدد')
    assert.deepEqual(links[1],['a',rows[25].id,rows[25].updatedAt])
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1))

    // The full page previously fell through to the admin error screen on either incomplete GET.
    accountMode = 'partial';
    await open('?both');
    await show('تعذّر تحميل حسابات ستارلينك');
    assert.equal(await button('ستارلينك 1').count(), 0);
    await button('فحص الوصول', first).waitFor();
    const requests = calls.length;
    for (const next of ['bad-row','denied','ok']) {
      accountMode = next;
      await button('إعادة تحميل الحسابات').click();
      await show(next === 'ok' ? 'بانتظار الربط' : next === 'denied' ? 'ليست لديك صلاحية عرض حسابات' : 'تعذّر تحميل حسابات');
    }
    assert.equal(calls.length, requests);
    assert.doesNotMatch(await page.locator('body').innerText(), /PRIVATE-ERROR/);
    inventoryMode = 'partial';
    await mount('?both');
    await show('تعذّر تحميل سجل الصحون');
    await button('ستارلينك 1').waitFor();
    assert.equal(await button('فحص الوصول').count(), 0);
    const accountCount = accountCalls.length;
    inventoryMode = 'empty';
    await button('إعادة تحميل السجل').click();
    await show('لا توجد أجهزة مسجلة في هذه الصفحة');
    assert.equal(accountCalls.length, accountCount);
    assert.equal(await button('إضافة جهاز').count(), 1);
    assert.equal(await button('إضافة صحن').count(), 1);
    await button('ستارلينك 1').click();
    await show('الويب لا يضمن');
    await button('متابعة يدوية').click();
    await page.locator('[name="number"]').waitFor();
    await button('إغلاق').click();
    assert.ok(calls.slice(before).every(([, , method]) => method === 'GET'));
    assert.ok(accountCalls.every(method => method === 'GET'));
    assert.equal(page.context().pages().length, 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    console.log('PASS Starlink full-page load, partial replies, scoped retry, permissions and manual link', width, theme);
    assert.deepEqual(errors, []);
    console.log('PASS Starlink', width + 'px', css ? theme : 'unstyled', '505 dishes, paging, permissions, separate outages, manual checks, recovery, relink and stale responses.');
    await page.close();
  }
} finally {
  await browser.close();
}
