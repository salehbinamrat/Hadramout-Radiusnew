// Actual settings page, API client, local HTTP transfer and anonymous file receiver.
// Only the admin session, history, health and final MariaDB proof are fixtures.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { receiveBackupPart } from '../../backend/src/server/services/backup-upload.ts'

const frontend = fileURLToPath(new URL('../', import.meta.url))
const chunks = path.join(frontend, '.next/static/chunks')
const css = readdirSync(chunks, { recursive: true }).filter(f => f.endsWith('.css'))
  .map(f => readFileSync(path.join(chunks, f), 'utf8')).join('\n')
assert.ok(css.length > 1000)
const bundle = await build({
  stdin: { contents: `
    import {createRoot} from 'react-dom/client'
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
    import Page from './src/app/admin/settings/database/page'
    createRoot(document.querySelector('main')).render(
      <QueryClientProvider client={new QueryClient()}><Page/></QueryClientProvider>)
  `, resolveDir: frontend, loader: 'tsx' },
  bundle: true, write: false, platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NEXT_PUBLIC_API_URL': '""', 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'fixture', setup(b) {
    const mocks = {
      '@/hooks/usePermissions': 'export const usePermissions=()=>({hasPermission:()=>true,isSuperAdmin:!location.search})',
      '@/hooks/useTranslation': 'export const useTranslation=()=>({t:s=>s})',
      '@/components/settings/BackupScheduleCloudCard': 'export default ()=>null',
      'next/link': 'export default ()=>null',
    }
    b.onResolve({ filter: /.*/ }, ({path: key}) => {
      if (key in mocks) return { path: key, namespace: 'fixture' }
      if (key === '@/lib/api') return {path: path.join(frontend,'src/lib/api/client.ts')}
    })
    b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: mocks[args.path]}))
  }}],
})
let history = [], received = [], failure = 0, expected
const errors = []
const server = createServer(async (req,res) => {
  const json = value => { res.setHeader('content-type','application/json'); res.end(JSON.stringify(value)) }
  try {
    if (req.url.startsWith('/admin/settings/database')) {
      res.setHeader('content-type','text/html; charset=utf-8')
      return res.end('<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width"><body class="hadramout-admin bg-background text-foreground"><main></main></body></html>')
    }
    if (req.url === '/api/backup/history') return json({success:true, history})
    if (req.url === '/api/backup/health') return json({success:true, health:null})
    if (req.url !== '/api/backup/restore') { res.writeHead(404).end(); return }
    assert.equal(req.method,'POST')
    if (failure) { req.resume(); res.writeHead(failure).end('gateway'); return }
    const body = new Request('http://localhost/', {method:'POST', headers:req.headers, body:req, duplex:'half'})
    const part = await receiveBackupPart(body, 'lab', req.headers['x-backup-upload'])
    if (!part.file) {
      received.push(part.received)
      return json(part)
    }
    const hash = createHash('sha256')
    try {
      for await (const bytes of part.file.createReadStream({start:0, autoClose:false})) hash.update(bytes)
    } finally { await part.file.close() }
    const sha256 = hash.digest('hex')
    assert.equal(sha256, expected)
    const savedFilename = part.save ? 'uploaded_test.sql.gz.enc' : undefined
    if (part.save) history.push({id:'lab', filename:savedFilename, filesize:100, type:'upload',
      method:'local', createdAt:new Date().toISOString(), status:'success'})
    json({success:true, verified:true, applied:false, savedFilename, sha256, schema:'f'.repeat(64),
      counts:{subscribers:1, invoices:2, payments:1}})
  } catch (e) { errors.push(e); res.writeHead(500).end() }
})
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  for (const width of [390, 1280]) {
    history = []
    const page = await browser.newPage({viewport:{width, height:900}, serviceWorkers:'block'})
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(error))
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    async function render(query='') {
      await page.goto(origin + '/admin/settings/database' + query)
      if (width === 390) await page.locator('html').evaluate(el=>el.classList.add('dark'))
      await page.addStyleTag({content:css})
      await page.addScriptTag({content:bundle.outputFiles[0].text})
    }
    await render()
    const card = page.getByRole('region',{name:'رفع نسخة احتياطية'})
    const pick = card.locator('input[type=file]')
    const upload = card.getByRole('button', {name:'رفع النسخة وحفظها'})
    const preview = card.getByRole('button', {name:'رفع للفحص فقط'})
    const file = (name, data='content') => ({name, mimeType:'application/octet-stream', buffer:Buffer.from(data)})
    for (const [input, message] of [
      [[file('wrong.tar.gz')], 'أرشيف إعدادات'], [[file('empty.sql','')], 'فارغ'],
      [[file('a.enc.part01')], 'مجزأة'], [[file('a.enc.part02'), file('a.enc.part03')], 'مفقود'],
      [[file('a.enc.part01'),file('b.enc.part02')], 'نفسها'],
    ]) {
      await pick.setInputFiles(input)
      await card.getByRole('alert').filter({hasText:message}).waitFor()
      assert.ok(await upload.isDisabled())
    }
    const sql = file('نسخة.sql')
    expected = createHash('sha256').update(sql.buffer).digest('hex')
    await pick.setInputFiles(sql)
    failure=413
    await preview.click()
    await card.getByRole('alert').filter({hasText:'حد الحجم'}).waitFor()
    failure=0
    await preview.click()
    await card.getByText(/نجح الفحص المعزول/).waitFor()
    assert.equal(history.length,0)
    received=[]
    if (width===390) {
      // Actual bot size, selected in reverse. Avoid moving a large fixture over the test driver.
      const size=45*1024*1024
      expected=createHash('sha256').update(Buffer.alloc(size)).update('end').digest('hex')
      await pick.evaluate((input, size)=>{
        const data=new DataTransfer()
        data.items.add(new File(['end'],'bot.sql.gz.enc.part02'))
        data.items.add(new File([new Uint8Array(size)],'bot.sql.gz.enc.part01'))
        input.files=data.files
        input.dispatchEvent(new Event('change',{bubbles:true}))
      },size)
    } else {
      await pick.setInputFiles(file('manual.sql.gz.enc'))
    }
    await upload.click()
    await card.getByText(/حُفظت النسخة/).waitFor({timeout:30000})
    await page.getByText('مرفوعة',{exact:true}).first().waitFor({state:'attached'})
    assert.equal(history.length,1)
    assert.equal(received.length,width===390?12:1)
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.ok(await upload.isDisabled())
    await render('?limited')
    await card.getByText(/يتطلب الرفع/).waitFor()
    assert.equal(await pick.count(),0)
    await page.close()
    console.log('PASS database backup page',width,'px, chunks:',received.length)
  }
  assert.deepEqual(errors, [])
} catch (e) {
  console.error(errors)
  throw e
} finally { await browser.close(); server.close() }
