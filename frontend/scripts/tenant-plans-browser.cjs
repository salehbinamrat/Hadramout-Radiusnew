// Invoked only via LAB_SCENARIO=plans. The browser has no credentials.
// Bridge the actual component directly to the scoped disposable MariaDB service.
const { build } = require('esbuild');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
module.exports = async function check(send, rights, preview) {
  const frontend = path.resolve(__dirname, '..');
  const { outputFiles } = await build({
    stdin: {
      contents: `
    import {createRoot} from 'react-dom/client';
    import {OwnerPlans} from './src/components/hotspot/OwnerPlans';
    createRoot(document.getElementById('root')).render(<OwnerPlans rights={window.rights} preview={async cmd=>new Response(Uint8Array.from(await window.sample(cmd)),{headers:{"Content-Type":"application/pdf"}})} send={payload=>window.bridge(payload)}/>);
  `,
      loader: 'tsx',
      resolveDir: frontend,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const css = fs.readFileSync(process.env.OWNERS_CSS, 'utf8');
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);
    const shot = (name) =>
      page.screenshot({ path: path.join(process.env.PLAN_SHOTS, name + '.png'), fullPage: true });
    await page.setContent(
      '<html dir="rtl" lang="ar"><meta charset="UTF-8"><style>' +
        css +
        '</style><main id="root" style="max-width:1100px;margin:auto;padding:10px"></main></html>',
    );
    await page.exposeFunction('bridge', async (command) => JSON.parse(JSON.stringify(await send(command))));
    await page.exposeFunction('sample', async (cmd) => {
      const res = await preview(cmd);
      assert.match(res.headers.get('content-type'), /^application\/pdf/);
      return Array.from(new Uint8Array(await res.arrayBuffer()));
    });
    await page.evaluate(() => {
      window.open = () => null;
    });
    await page.evaluate((grants) => (window.rights = grants), rights);
    await page.addScriptTag({ content: outputFiles[0].text });
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    await click('عرض الباقات');
    await click('إنشاء باقة');
    await page.getByLabel('اسم الباقة').fill('أسبوع تريم');
    await page.getByLabel('التصنيف').fill('أسبوعية');
    await shot('new-plan');
    await click('التالي');
    await page.getByLabel(/الحصة/).fill('٣٠٠٠');
    await click('التالي');
    await page.getByLabel(/محطة r1/).check();
    assert.equal(await page.getByLabel(/محطة r3/).isDisabled(), true);
    await shot('targets');
    await click('التالي');
    await click('التالي');
    await page.getByRole('combobox',{name:'قالب الإصدار',exact:true}).selectOption('art');
    await shot('template');
    await click('حفظ مسودة');
    await page.getByText(/أسبوع تريم · إصدار 1 · مسودة/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 900 });
    await shot('plans');
    const row = page.getByRole('article').filter({ hasText: 'أسبوع تريم' });
    await row.getByRole('button', { name: 'معاينة PDF' }).click();
    const download = row.getByText('تنزيل المعاينة', { exact: true });
    await download.waitFor();
    assert.equal(
      await download.evaluate(async (a) => (await (await fetch(a.href)).text()).slice(0, 5)),
      '%PDF-',
    );
    await shot('saved-preview');
    await row.getByRole('button',{name:'إصدار جديد',exact:true}).click();
    for(let i=0;i<4;i++)await click('التالي');
    const artwork=page.getByRole('combobox',{name:'قالب الإصدار',exact:true});
    await artwork.selectOption('@remove');
    let warning='';
    page.once('dialog',async dialog=>{warning=dialog.message();await dialog.dismiss();});
    await click('حفظ مسودة');
    assert.match(warning,/لن تتاح طباعة/);
    assert.equal(await artwork.inputValue(),'@remove');
    console.log('PASS M03 Chromium explicit loss-of-print warning and cancelled removal');
    console.log('PASS scoped saved edition PDF, blocked popup and verified downloadable blob');
    assert.deepEqual(errors, []);
    console.log(
      'PASS Chromium RTL 360/1280 delegated draft, Arabic digits, no-link exclusion and scoped template persisted',
    );
  } finally {
    await browser.close();
  }
};
