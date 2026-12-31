// The production Next shell, SessionProvider, permission hook and page components run together.
// Only the disposable server sees this generated session. All browser API calls are intercepted.
import { chromium } from 'playwright';
import { encode } from 'next-auth/jwt';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import path from 'node:path';

const base = 'http://127.0.0.1:3427';
const secret = randomUUID();
const server = spawn(process.execPath, ['.next/standalone/frontend/server.js'], {
  cwd: path.resolve(process.argv[2] || '.', 'frontend'),
  env: { ...process.env, HOSTNAME: '127.0.0.1', PORT: '3427', NEXTAUTH_SECRET: secret,
    NEXTAUTH_URL: base, SERVER_API_URL: 'http://127.0.0.1:1', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: 'inherit',
});

async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block', locale: 'ar' });
  const errors = [], writes = [];
  let id = 'operator-a', role = 'SUPER_ADMIN', renewals = 0, pending, denied = false;
  let unavailable = false, credentialAccess = true, antennaReads = 0, companyReads = 0;
  let saving, companyName = 'الشركة';
  const token = await encode({ secret, token: { id, role } });
  await page.context().addCookies([{ name: 'next-auth.session-token', value: token, url: base }]);
  await page.clock.install();
  page.setDefaultTimeout(9000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== base) return route.abort();
    if (!pathname.startsWith('/api/')) return route.continue();
    const send = (json, status = 200) => route.fulfill({ json, status });
    // The read-only status batch carries the list of device IDs in a POST body.
    if (request.method() === 'POST' && pathname === '/api/network/routers/status') {
      assert.deepEqual(request.postDataJSON(), { routerIds: ['r'] });
      return send({ statusMap: {} });
    }
    if (request.method() !== 'GET') {
      writes.push(pathname);
      if (request.method() === 'POST' && pathname === '/api/company' && saving) {
        companyName = request.postDataJSON().name;
        await saving.promise;
      }
      return send({ success: true });
    }
    if (pathname === '/api/auth/session') {
      return send({ user: { id, role, name: id }, expires: new Date(Date.now() + 86400000 + ++renewals * 60000).toISOString() });
    }
    if (pathname.endsWith('/permissions')) {
      const userId = pathname.split('/').at(-2);
      const wait = pending;
      if (wait) await wait.promise;
      if (denied) return send({}, 403);
      return send({ success: true, userId, global: role === 'SUPER_ADMIN',
        permissions: ['routers.view', 'routers.manage', 'antennas.view', 'settings.company', 'settings.view'] });
    }
    if (pathname === '/api/company') {
      companyReads++;
      return send({ id: 'company', name: companyName, email: 'lab' + companyReads + '@example.invalid',
        timezone: 'Asia/Aden', address: 'Aden', phone: '12345678', baseUrl: 'https://example.invalid' });
    }
    if (pathname === '/api/antennas') {
      antennaReads++;
      if (unavailable) return send({}, 503);
      return send({ success: true, global: true, online: true, serverTime: Date.now(),
        grants: ['view', 'monitor', 'create', 'update', ...(credentialAccess ? ['manage_credentials'] : [])],
        alerts: { networks: [], external: true },
        items: [{ id: 'a', name: 'انتينا', address: '192.168.8.1', state: 'ONLINE', at: Date.now(), port: 22, revision: 1 }] });
    }
    if (pathname === '/api/network/routers') return send({ vpnClients: [], routers: [{
      id: 'r', name: 'مختبر', type: 'mikrotik', authMode: 'radius', ipAddress: '192.168.10.1',
      port: 8728, ports: 1812, isActive: true, updatedAt: '2030-01-01T00:00:00.000Z',
    }] });
    return send({ success: true, data: [], notifications: [], statusMap: {} });
  });

  // Hold the permission response so even a momentary teardown is observable.
  async function renew(trigger, whilePending) {
    const next = page.waitForRequest(req => req.url().endsWith('/permissions'));
    const response = page.waitForResponse(res => res.url().endsWith('/permissions'));
    pending = Promise.withResolvers();
    try {
      if (trigger === 'timer') await page.clock.fastForward(301000);
      else await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await next;
      await whilePending?.();
    } finally {
      pending.resolve();
      pending = undefined;
      await response;
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  }

  async function typeThroughRefresh(input) {
    const field = await input.elementHandle();
    const text = 'مسودة ' + width;
    await input.fill(text);
    const checkFocus = async () => {
      assert.ok(await field.evaluate(node => node.isConnected && document.activeElement === node),
        'editor detached or lost focus at ' + page.url());
      assert.equal(await input.inputValue(), text);
    };
    for (const trigger of ['timer', 'focus']) {
      await renew(trigger, checkFocus);
      await checkFocus();
    }
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    assert.equal(await input.inputValue(), text + 'X');
    assert.equal(await page.evaluate(value =>
      [localStorage,sessionStorage].some(s => JSON.stringify(s).includes(value)), text), false);
  }

  const button = name => page.getByRole('button', { name, exact: true }).first();
  const dialog = page.getByRole('dialog');
  const name = dialog.locator('input[name=name]');
  await page.goto(base + '/admin/network/routers');
  await button('إضافة راوتر').click();
  await typeThroughRefresh(name);
  id = 'operator-b';
  await renew('focus');
  await dialog.waitFor({ state: 'hidden' });
  await page.getByTitle('تعديل الراوتر', { exact: true }).first().click();
  await typeThroughRefresh(name);
  role = 'ADMIN';
  await renew('focus');
  await dialog.waitFor({ state: 'hidden' });

  role = 'SUPER_ADMIN';
  await page.goto(base + '/admin/antennas');
  await button('إضافة انتينا').click();
  const original = antennaReads;
  await typeThroughRefresh(name);
  assert.ok(antennaReads > original, 'background antenna reads stopped');
  const user = dialog.locator('[name=username]');
  await user.fill('lab-user');
  unavailable = true;
  await page.clock.fastForward(11000);
  await dialog.getByRole('alert').waitFor();
  assert.ok(await user.isDisabled());
  unavailable = false;
  await dialog.getByRole('button', { name: 'إعادة التحقق' }).click();
  await dialog.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await user.inputValue(), 'lab-user');
  assert.ok(await user.isEnabled());
  await dialog.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await button('تعديل').click();
  await typeThroughRefresh(name);
  credentialAccess = false;
  await page.clock.fastForward(11000);
  await dialog.waitFor({ state: 'hidden' });

  await page.goto(base + '/admin/settings/company');
  const company = page.locator('main input[placeholder="مثال: نجم نت"]');
  await company.waitFor();
  await typeThroughRefresh(company);
  const reads = companyReads;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(expected => document.querySelector('main input[type=email]')?.value === expected,
    'lab' + (reads + 1) + '@example.invalid');
  assert.equal(await company.inputValue(), 'مسودة ' + width + 'X');
  assert.deepEqual(writes, []);
  // A slow save must not discard a newer edit when the confirmed snapshot is read back.
  const saveRequest = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/api/company'));
  const beforeSave = companyReads;
  saving = Promise.withResolvers();
  try {
    await page.locator('main form button[type=submit]').click();
    const submitted = await saveRequest;
    assert.equal(submitted.postDataJSON().name, 'مسودة ' + width + 'X');
    await company.fill('تعديل أثناء الحفظ');
  } finally {
    saving.resolve();
  }
  await page.waitForFunction(expected => document.querySelector('main input[type=email]')?.value === expected,
    'lab' + (beforeSave + 1) + '@example.invalid');
  assert.equal(await company.inputValue(), 'تعديل أثناء الحفظ');
  denied = true;
  await renew('focus');
  await company.waitFor({ state: 'detached' });
  await page.getByText(/لا تتوفر صلاحية لفتح هذه الصفحة/).waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, ['/api/company']);
  console.log('PASS admin editor continuity, renewal, focus, reconnect, account, role and permission boundaries', width);
  await page.close();
}

let browser;
try {
  for (let n = 0; n < 80; n++) {
    assert.equal(server.exitCode, null);
    if ((await fetch(base + '/api/auth/providers').catch(() => null))?.ok) break;
    await delay(200);
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  for (const width of [360, 768, 1440]) await check(browser, width);
} finally {
  await browser?.close();
  server.kill();
}
