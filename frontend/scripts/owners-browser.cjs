// Run via LAB_SCENARIO=owners-ui, with the disposable DB. Only the
// SUPER_ADMIN's outer NextAuth session and Next.js HTTP transport are fixtures.
const { build } = require('esbuild');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
module.exports = async function test({ handler, organizationId, verify, prepareReview, seedFinance, simulate }) {
  const dest = process.env.OWNERS_SCREEN_DIR;
  const frontend = path.resolve(__dirname, '..');
  const css = fs.readFileSync(process.env.OWNERS_CSS, 'utf8');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const password = randomUUID();
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 920 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.name));
    page.setDefaultTimeout(7000);
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== 'https://lab.invalid') return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fulfill(await handler(request));
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<html lang="ar" dir="rtl"><meta charset=utf-8><style>' +
          css +
          '</style><body><div id="root"></div></body></html>',
      });
    });
    const render = async (pathName, review=false) => {
      const output = await build({
        stdin: {
          contents: review ? `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ReviewQueue} from './src/app/admin/freeradius/status/ReviewQueue';
    createRoot(document.getElementById('root')).render(<ReviewQueue edit={true}/>);` : `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Page from './src/app/${pathName}/page';
    createRoot(document.getElementById('root')).render(<Page/>);`,
          resolveDir: frontend,
          loader: 'tsx',
        },
        tsconfig: path.join(frontend, 'tsconfig.json'),
        jsx: 'automatic',
        write: false,
        bundle: true,
        minify: true,
        platform: 'browser',
        format: 'iife',
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [
          {
            name: 'super-session',
            setup(b) {
              if (review) {
                b.onResolve({filter:/^@\/lib\/api$/},()=>({path:'http',namespace:'fixture'}));
                b.onLoad({filter:/^http$/,namespace:'fixture'},()=>({
                  contents:`export async function apiAdmin(url,init){
                    const response=await fetch(url,init);
                    if (!response.ok) throw Error('request');
                    return response.json();
                  }`,
                }));
              }
              b.onResolve({ filter: /^@\/hooks\/usePermissions$/ }, () => ({
                path: 'super',
                namespace: 'fixture',
              }));
              b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents: 'export const usePermissions=()=>({isSuperAdmin:true,cacheScope:"lab",loading:false})',
              }));
            },
          },
        ],
      });
      await page.goto('https://lab.invalid/' + pathName);
      await page.addScriptTag({ content: output.outputFiles[0].text });
    };
    const snap = async (name, mask = []) => {
      if (dest) await page.screenshot({ path: path.join(dest, name + '.png'), fullPage: true, mask });
    };
    const button = (name) => page.getByRole('button', { name, exact: true });
    await render('admin/owners');
    await page.getByLabel('الجهة النشطة').selectOption(organizationId);
    for (const [key, value] of Object.entries({
      name: 'مراقب تجريبي',
      username: 'stats-lab',
      phone: '000000000',
      password,
    })) {
      await page.locator('form:has(input[name=web]) input[aria-label][name="' + key + '"]').fill(value);
    }
    await page.locator('input[name="web"]').check();
    const retireControl = page.getByLabel('إزالة كرت مع حفظ السجل');
    assert.equal(await retireControl.isChecked(), false);
    await retireControl.check();
    await retireControl.evaluate(el=>el.scrollIntoView({block:'center'}));
    if(dest) await page.screenshot({path:path.join(dest,'retirement-permission.png'),mask:[page.locator('input[name="password"]'),page.locator('input[name="phone"]')]});
    await retireControl.uncheck();
    await page.getByLabel('المتصلون والجلسات').check();
    for (const name of ['نجم نت ·', 'انتظار 2 ·', 'انتظار 3 ·']) await page.getByRole('checkbox',{name}).check();
    for (const label of ['استلام تنبيهات الربط والمحاسبة','فتح تفاصيل التنبيه']){
      await page.getByLabel(label).check();
      // Select every router displayed for this operation, including the pending sources.
      for (const name of ['نجم نت ·', 'انتظار 2 ·', 'انتظار 3 ·']) await page.getByRole('checkbox',{name}).last().check();
    }
    await button('معاينة ما سيراه المسؤول').click();
    await button('تأكيد حفظ التفويض').waitFor();
    await snap('grant', [page.locator('input[name="password"]'), page.locator('input[name="phone"]')]);
    await button('تأكيد حفظ التفويض').click();
    await page.getByText(/حُفظ التغيير/).waitFor();
    await render('network-manager');
    await page.locator('input[name="username"]').fill('stats-lab');
    await page.locator('input[name="password"]').fill(password);
    await button('تسجيل الدخول').click();
    await page.getByText('74 حسابًا').waitFor();
    await page.getByText(/80 جلسة مؤكدة · 1 من 1/).waitFor();
    await verify();
    assert.doesNotMatch(await page.locator('body').innerText(), /مقبوضات|ريال|تصدير/);
    await snap('network-manager');
    await page.setViewportSize({ width: 390, height: 844 });
    await snap('network-manager-narrow');
    // R36. Hold a real background refresh after decoding its response. This
    // exercises the stale-result guard even when fetch itself cannot be aborted.
    const network = page.getByLabel('الشبكة', { exact: true });
    await network.selectOption({ label: 'نجم نت' });
    await page.getByText('74 حسابًا').waitFor();
    await page.evaluate(() => {
      const decode = Response.prototype.json;
      Response.prototype.json = async function () {
        const body = await decode.call(this);
        if (new URL(this.url).pathname === '/api/network-manager') {
          Response.prototype.json = decode;
          await new Promise((release) => { window.releaseOld = release; });
          window.returnedOld = true;
        }
        return body;
      };
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForFunction(() => typeof window.releaseOld === 'function');
    await network.selectOption({ label: 'تريم' });
    const pending = page.getByRole('heading', { name: /^بانتظار الربط · التغطية 0 من 0/ });
    await pending.waitFor();
    await page.evaluate(() => window.releaseOld());
    await page.waitForFunction(() => window.returnedOld === true);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await pending.isVisible(), true);
    assert.equal(await network.locator('option:checked').textContent(), 'تريم');
    assert.doesNotMatch(await page.locator('body').innerText(), /74 حساب/);
    await network.selectOption('');
    await page.getByText('74 حسابًا').waitFor();
    console.log('PASS R36 held refresh from Najm returned after Tarim, pending state and selection retained');
    await page.getByLabel('الراوتر', { exact: true }).selectOption('r2');
    await page.getByRole('heading', { name: /^بانتظار الربط · التغطية 0 من 0/ }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /74 حساب/);
    await page.getByLabel('الراوتر', { exact: true }).selectOption('r1');
    await page.getByText('74 حسابًا').waitFor();
    await simulate('auth');
    await page.getByLabel('الراوتر', { exact: true }).selectOption('r2');
    const coverage = name=>page.getByRole('heading',{name,exact:true}).waitFor();
    await coverage('تعذّر التحقق · التغطية 0 من 1');
    assert.doesNotMatch(await page.locator('body').innerText(), /0 حسابًا/);
    await button('فتح التنبيه').click();
    await page.getByText(/تريم · انتظار 2 · آخر محاسبة/).waitFor();
    await snap('accounting-gap');
    await page.getByLabel('الراوتر', { exact: true }).selectOption('');
    await coverage('الرصد جزئي · التغطية 1 من 2');
    await page.getByText('74 حسابًا').waitFor();
    await simulate('acct-stop');
    await network.selectOption({label:'تريم'});
    await coverage('الرصد مكتمل · التغطية 1 من 1');
    assert.equal(await page.getByText('0 حسابًا',{exact:true}).count(),2);
    assert.equal(await button('فتح التنبيه').count(),0);
    await simulate('link-down');
    await button('تحديث').click();
    await coverage('منقطعة · التغطية 0 من 1');
    await page.getByText(/انقطاع ربط موثّق/).waitFor();
    await simulate('acct-stop');
    await network.selectOption('');
    await coverage('الرصد مكتمل · التغطية 2 من 2');
    await page.getByText('74 حسابًا').waitFor();
    console.log('PASS A05 T46 R31 Chromium pending, unavailable, scoped alert, partial, empty, disconnected, recovered 74/80');
    await button('تسجيل الخروج').click();
    await button('تسجيل الدخول').waitFor();
    const {password:auditor,source,destination}=await seedFinance();
    await page.setViewportSize({width:1150,height:900});
    await render('admin/owners');
    await page.getByLabel('الجهة النشطة').selectOption(organizationId);
    const compare=async()=>{
      await page.getByText('المقبوضات الخارجية المسندة · 1500 ر.ي',{exact:true}).waitFor();
      await page.getByText(/^تريم · المقبوضات 1000 ر.ي/).waitFor();
      await page.getByText(/^المكلا · المقبوضات 500 ر.ي/).waitFor();
    };
    const month=()=>page.getByLabel('شهر السجل المالي');
    await month().fill('2026-01');
    await button('عرض السجل المالي').click();
    await compare();
    if(dest)await page.getByLabel('مراجعة الإسناد المالي').screenshot({path:path.join(dest,'origin-admin.png')});
    await render('network-manager');
    await page.locator('input[name="username"]').fill('finance-lab');
    await page.locator('input[name="password"]').fill(auditor);
    await button('تسجيل الدخول').click();
    await month().fill('2026-01');
    await compare();
    await snap('origin-manager');
    const file=page.waitForEvent('download');
    await button('تنزيل كشف المقبوضات').click();
    const csv=fs.readFileSync(await (await file).path(),'utf8');
    assert.match(csv,/2026-01,"تريم","انتظار 2",1000,YER/);
    assert.match(csv,/2026-01,"المكلا","انتظار 3",500,YER/);
    assert.equal(csv.trim().split(/\r?\n/).length,4);
    await button('تسجيل الخروج').click();
    await button('تسجيل الدخول').waitFor();
    console.log('PASS R17 same subscriber moved, admin + manager Chromium, exported CSV, Tarim 1000, Mukalla 500, total 1500');
    await render('admin/owners');
    await page.getByLabel('الجهة النشطة').selectOption(organizationId);
    await page.getByText('نقل راوترات بين مالكين',{exact:true}).click();
    await page.getByLabel('شبكة المصدر').selectOption(source);
    await page.getByRole('checkbox',{name:'انتظار 2 · r2'}).check();
    await page.getByLabel('جهة الاستلام والشبكة').selectOption(destination);
    const reason=page.getByLabel('سبب النقل');
    await reason.fill('نقل مختبري موثّق');
    await button('معاينة أثر النقل').click();
    await button('اعتماد النقل الموثّق').waitFor();
    await reason.fill('تعديل سبب النقل');
    assert.equal(await button('اعتماد النقل الموثّق').count(),0);
    await button('معاينة أثر النقل').click();
    await button('اعتماد النقل الموثّق').waitFor();
    if(dest)await page.locator('details').filter({hasText:'نقل راوترات بين مالكين'}).first()
      .screenshot({path:path.join(dest,'transfer-preview.png')});
    page.once('dialog',d=>d.accept());
    await button('اعتماد النقل الموثّق').click();
    await page.getByText(/حُفظ التغيير/).waitFor();
    await month().fill('2026-01');
    await button('عرض السجل المالي').click();
    await compare();
    console.log('PASS T14 Chromium preview invalidated on edit, confirmed move, history unchanged');
    const hidden = await prepareReview();
    await render('admin/freeradius/status',true);
    await button('إعادة فحص الجلسات').click();
    await page.getByText(/حجز الكرت قائم/).waitFor();
    assert.equal((await page.locator('body').innerText()).includes(hidden),false);
    assert.equal(await page.locator('article').count(),1);
    await snap('review-queue');
    page.once('dialog', dialog=>dialog.accept());
    await button('مطابقة سجلات هذا الراوتر').click();
    await page.getByText(/لا توجد جلسات غير مؤكدة/).waitFor();
    await page.getByText(/أُغلق 1 سجل/).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS Chromium admin save, real web login/DB, no finance, 74/80, pending, 74/80 and logout');
  } finally {
    await browser.close();
  }
};
