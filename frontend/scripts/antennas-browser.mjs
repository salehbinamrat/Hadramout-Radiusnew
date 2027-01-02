// Render both device panels against intercepted responses only. Never reach production.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
const root = path.resolve(process.argv[2], 'frontend')
const shots = process.argv[3]
const chunks = process.env.STARLINK_CSS_DIR || path.join(root, '.next/static/chunks')
const css = readdirSync(chunks, { recursive: true })
  .filter((x) => x.endsWith('.css'))
  .map((x) => readFileSync(path.join(chunks, x), 'utf8'))
  .join('\n')
assert.ok(css.length > 1000)
const bundle = await build({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client'
import Page from './src/app/admin/antennas/page'
import {StarlinkProfilesPanel} from './src/components/network/StarlinkProfilesPanel'
createRoot(document.getElementById("root")).render(location.pathname==='/accounts'?<StarlinkProfilesPanel/>:<Page/>)
`,
    resolveDir: root,
    loader: 'tsx',
  },
  jsx: 'automatic',
  platform: 'browser',
  outdir: 'out',
  bundle: true,
  write: false,
  define: { 'process.env.NEXT_PUBLIC_API_URL': '""', 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'api',
      setup(b) {
        b.onResolve({ filter: /^@\/lib\/api$/ }, () => ({ path: path.join(root, 'src/lib/api/client.ts') }))
      },
    },
  ],
})
const js = bundle.outputFiles.find((f) => f.path.endsWith('.js')).text
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
try {
  const layouts =
    process.env.ANTENNA_VIEWPORT_MATRIX === 'yes' ? [180, 360, 390, 768, 1280, 1440] : [390, 1280, 180]
  for (const width of layouts) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: width < 500,
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(5000)
    const errors = [],
      posts = [],
      outbound = []
    let edit = true
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('dialog', (d) => d.accept())
    const base = 'https://devices.test'
    await page.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url())
      if (u.origin !== base) {
        outbound.push(u.origin)
        return route.abort()
      }
      const now = Date.now()
      if (u.pathname === '/api/antennas') {
        if (req.method() === 'POST') {
          const body = req.postDataJSON()
          posts.push(body)
          return route.fulfill({
            json: { success: true, result: body.data.mode === 'now' ? 'SENT' : 'SAVED' },
          })
        }
        return route.fulfill({
          json: {
            success: true,
            online: true,
            sites:[{id:'airOS-local',stamp:'local',name:'موقع الإدارة المحلي'}],
            management:{external:false,policies:[{routerId:'airOS-local',revision:'a'.repeat(64),
              policy:{cidrs:['192.168.10.10/32'],ssh:[22],https:[8443],snmp:[1161],isolatedV2:true}}]},
            serverTime: now,
            global: true,
            alerts: { external: true, networks: [] },
            grants: edit
              ? ['view', 'monitor', 'schedule', 'create', 'manage_credentials', 'update', 'reboot', 'delete']
              : ['view'],
            items: [
              {
                id: 'a',
                name: 'وصلة الوادي',
                area: 'المكلا',
                address: '192.168.10.8',
                state: 'ONLINE',
                port: 22,
                managed: true,
                at: now,
                revision: 1,
                ...(edit ? { linked: true, signal: -55 } : { issue: 'TIMEOUT', signal: -61 }),
                uptime: 7200,
                next: new Date(now + 84000).toISOString(),
                rule: { mode: 'daily', zone: 'Asia/Aden' },
                version: null,
              },
              {
                id: 'b',
                name: 'مبنى الإدارة',
                state: 'OFFLINE',
                address: '192.168.10.9',
                at: now,
                revision: 2,
              },
            ],
          },
        })
      }
      if (u.pathname === '/api/network/starlink/profiles')
        return route.fulfill({
          json: {
            success: true,
            grants: ['view', 'edit', 'open', 'create'],
            billingTotals: { minorUnits: { USD: 99999 }, review: 0 },
            confirmed: { minorUnits: { USD: 1750 }, review: 1, forecast: {}, drafts: [] },
            profiles: [0, 1, 2].map((i) => ({
              id: 's' + i,
              version: '2026-10-11T12:00:00.000Z',
              name: ['المكتب الرئيسي', 'محطة الساحل', 'الفرع الشرقي'][i],
              accountNumber: 'ACC-••••00' + i,
              region: 'حضرموت',
              group: 'account' + i,
              billingStatus: ['SOON', 'PAID', 'UNKNOWN'][i],
              days: i === 0 ? 5 : null,
              source: i === 2 ? null : 'MANUAL',
              needsUpdate: i === 2,
              balanceDue: [17.5, 0, null][i],
              currency: 'USD',
              lastSyncedAt: i === 2 ? null : '2026-10-11',
              dueDate: i === 0 ? '2026-10-16' : null,
            })),
          },
        })
      if (u.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: js })
      if (u.pathname !== '/' && u.pathname !== '/accounts') return route.abort()
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: `<!DOCTYPE html><html lang="ar" dir="rtl" class="${width === 390 ? 'dark' : ''}"><meta name="viewport" content="width=device-width"><style>${css}body{padding:10px}</style><div id="root"></div><script src="/app.js"></script></html>`,
      })
    })
    const button = (name) => page.getByRole('button', { name, exact: true }).first()
    const click = async (name) => button(name).click()
    const widthCheck = async () =>
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'overflow at ' + width + ' ' + page.url(),
      )
    const capture = async (name) => {
      if (shots && [390, 1280].includes(width))
        await page.screenshot({ path: path.join(shots, name + '-' + width + '.png'), fullPage: true })
    }
    await page.goto(base)
    await page.getByText('-55 dBm').waitFor()
    assert.equal(await page.getByText(/dBm/).count(), 1)
    await widthCheck()
    await capture('antennas')
    await click('إضافة انتينا')
    const form = page.locator('dialog')
    await form.waitFor()
    assert.deepEqual(await form.locator('input').evaluateAll((nodes) => nodes.map((n) => n.name)), [
      'name',
      'address',
      'area',
      'username',
      'password',
      'port',
    ])
    await form.locator('[name=siteId]').selectOption('airOS-local')
    await form.locator('[name=link]').selectOption('PtP')
    await page.getByLabel('اسم الانتينا').fill('محطة')
    await page.locator('[name=address]').fill('192.168.10.10')
    await capture('enroll')
    await click('اختبار الاتصال وإضافة الانتينا')
    await form.waitFor({ state: 'hidden' })
    assert.equal(posts.at(-1).data.port, 22)
    assert.equal(posts.at(-1).data.area, '')
    assert.equal(posts.at(-1).data.siteStamp,'local')
    assert.equal(posts.at(-1).data.link,'PtP')
    await page.locator('summary').filter({hasText:'نطاق الإدارة المسموح'}).click()
    await page.locator('[name=ports]').fill('2222')
    await click('حفظ النطاق')
    for(let n=0;n<50 && posts.at(-1)?.action!=='management';n++) await page.waitForTimeout(20)
    assert.deepEqual(posts.at(-1).data.policy,{cidrs:['192.168.10.10/32'],ssh:[2222],https:[8443],snmp:[1161],isolatedV2:true})
    await click('ضبط المؤقت')
    await page.locator('select[aria-label="التكرار"]').selectOption('weekly')
    await click('تفعيل المؤقت')
    await form.waitFor({ state: 'hidden' })
    assert.equal(posts.at(-1).data.rule.zone, 'Asia/Aden')
    assert.equal(posts.at(-1).data.rule.mode, 'weekly')
    await click('إعادة التشغيل الآن')
    await page.getByText(/بانتظار عودة الجهاز/).waitFor()
    assert.equal(posts.filter((p) => p.data.mode === 'now').length, 1)
    edit = false
    await page.reload()
    await page.getByText('وصلة الوادي').waitFor()
    await page.getByText('-61 dBm').waitFor()
    await page.getByText(/تعذر اتصال الإدارة/).waitFor()
    assert.equal(await page.getByText(/الربط اللاسلكي (قائم|منقطع)/).count(), 0)
    await widthCheck()
    assert.equal(await button('إعادة التشغيل الآن').count(), 0)
    await page.goto(base + '/accounts')
    await button('المكتب الرئيسي').waitFor()
    await page.getByText('17.50 USD', { exact: true }).waitFor()
    await page.getByText(/تحتاج 1 من الحسابات إلى مراجعة/).waitFor()
    assert.equal(await page.getByText('999.99 USD', { exact:true }).count(), 0)
    await widthCheck()
    await capture('starlink')
    await click('المكتب الرئيسي')
    await page.getByText(/الويب لا يضمن/).waitFor()
    assert.equal(page.context().pages().length, 1)
    await click('متابعة يدوية')
    await page.locator('[name="number"]').waitFor()
    await click('إغلاق')
    await click('إضافة جهاز')
    await page.locator('[name="region"]').waitFor()
    assert.equal(await page.locator('input[type=password]').count(), 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(outbound, [])
    await page.close()
    console.log('PASS device panel, grants, confirmation, isolated fallback, RTL', width)
  }
} finally {
  await browser.close()
}
