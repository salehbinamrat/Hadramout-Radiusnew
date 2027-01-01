// Run via LAB_SCENARIO=owners-ui, with the disposable DB. Only the
// SUPER_ADMIN's outer NextAuth session and Next.js HTTP transport are fixtures.
const { build } = require('esbuild');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
module.exports = async function test({ handler, organizationId, verify }) {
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
    const render = async (pathName) => {
      const output = await build({
        stdin: {
          contents: `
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
    await page.getByLabel('المتصلون والجلسات').check();
    for (const name of ['نجم نت ·', 'انتظار 2 ·', 'انتظار 3 ·']) await page.getByLabel(name).check();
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
    await button('تسجيل الخروج').click();
    await button('تسجيل الدخول').waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS Chromium admin save, real web login/DB, no finance, 74/80, pending, 74/80 and logout');
  } finally {
    await browser.close();
  }
};
