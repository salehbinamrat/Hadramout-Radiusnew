// Start the frontend on 127.0.0.1:3100. All API responses below are synthetic.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:3100';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'ar-YE' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let state = 'PENDING';
  let unavailable = false;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/api/auth/session') return route.fulfill({ json: {} });
    if (url.pathname === '/api/invoices/check' && !unavailable) {
      return route.fulfill({ json: { invoice: {
        status: state, amount: 1500, invoiceNumber: 'TEST-01', customerName: 'مشترك تجريبي',
      } } });
    }
    if (url.pathname === '/api/payment/check-order') {
      return route.fulfill({ json: { success: true, type: 'invoice', status: 'settlement' } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { success: false } });
    return route.continue();
  });
  page.setDefaultTimeout(15000);
  await page.goto(base + '/admin/login');
  const toggle = page.getByRole('button', { name: 'اختيار وضع العرض' }).first();
  for (const [width, zoom] of [[360,1],[768,1],[1440,1],[768,2]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(z => { document.body.style.zoom = String(z); }, zoom);
    await toggle.press('Enter');
    const panel = page.getByRole('menu', { name: 'وضع العرض' });
    await panel.waitFor();
    const box = await panel.boundingBox();
    assert.ok(box.x >= -1 && box.x + box.width <= width + 1);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    assert.ok(await panel.getByRole('menuitemradio').nth(1).evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    assert.ok(await toggle.evaluate(el => el === document.activeElement));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    console.log('PASS menu', width, zoom);
  }
  await page.goto(base + '/payment/success?token=test&transaction_status=settlement');
  await page.getByText('لم يتأكد السداد').waitFor();
  assert.equal(await page.getByText('#TEST-01').count(), 0);
  unavailable = true;
  await page.goto(base + '/payment/pending?token=test');
  await page.getByText('تعذر تحميل بيانات الدفع').waitFor();
  unavailable = false;
  await page.getByText('تحديث الحالة').click();
  await page.getByText('بانتظار الدفع').waitFor();
  state = 'PAID';
  await page.getByText('فحص الحالة').click();
  await page.waitForURL('**/payment/success?token=test');
  await page.getByText('#TEST-01').waitFor();
  await page.goto(base + '/payment/success?order_id=test');
  await page.getByText('تم تأكيد السداد').waitFor();
  assert.equal(await page.getByText('#TEST-01').count(), 0);
  assert.equal(await page.locator('a[href*="/pay/null"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS pending, recovery, confirmation and order-only privacy');
} finally {
  await browser.close();
}
