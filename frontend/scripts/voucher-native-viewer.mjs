// Exercise the OS browser's built-in PDF viewer against the synthetic 61-card
// fixture. A successful network response by itself does not prove rendering.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { build } from 'esbuild'
import { chromium, firefox } from 'playwright'
import { PNG } from 'pngjs'

const channel = process.argv[2]
assert.ok(['firefox', 'msedge', 'chrome'].includes(channel))
const proof = await readFile('docs/qualification/tenant-plans-final/evidence/pdf/batch-61.pdf')
assert.equal(proof.subarray(0, 5).toString(), '%PDF-')
const code = (await build({
  entryPoints: ['frontend/src/lib/voucher-print-preview.ts'],
  globalName: 'voucherFiles', format: 'iife', bundle: true, write: false,
})).outputFiles[0].text
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<button>Preview</button><a download="cards.pdf">Download</a>')
  }
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', 'inline; filename="cards.pdf"')
  res.end(req.url === '/proof' ? proof : '<html>Unauthorized</html>')
})
// The synthetic background contains large solid regions in two distinct
// shades. Checking both below the toolbar excludes the empty viewer shell.
function rendered(bytes) {
  const { data, width } = PNG.sync.read(bytes)
  let teal = 0, paper = 0
  for (let i = 4 * 160 * width; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
    if (Math.abs(r-19)+Math.abs(g-81)+Math.abs(b-79) < 12) teal++
    if (Math.abs(r-241)+Math.abs(g-250)+Math.abs(b-248) < 12) paper++
  }
  return teal > 5000 && paper > 10000
}
let browser
let stage = 'launch'
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = channel === 'firefox'
    ? await firefox.launch({ firefoxUserPrefs: { 'pdfjs.disabled': false } })
    : await chromium.launch({ channel })
  const page = await browser.newPage({ acceptDownloads: true })
  stage = 'response validation'
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.addScriptTag({ content: code })
  assert.equal(await page.evaluate(async () => {
    document.querySelector('button').onclick = async () => {
      const win = window.open('', '_blank')
      win.opener = null
      const url = URL.createObjectURL(await window.voucherFiles.readVoucherFile(await fetch('/proof'), 'pdf'))
      document.querySelector('a').href = url
      win.location.replace(url)
    }
    return window.voucherFiles.readVoucherFile(await fetch('/invalid'), 'pdf').then(() => false, () => true)
  }), true)
  stage = 'popup'
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('button')])
  stage = 'native rendering'
  let painted = false
  for (let i = 0; i < 40 && !painted; i++) {
    await pause(500)
    painted = rendered(await popup.screenshot({ timeout: 8000 }))
  }
  assert.ok(painted, 'No rendered voucher artwork in native PDF viewer')
  stage = 'binary download'
  await popup.close()
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('a')])
  assert.equal(file.suggestedFilename(), 'cards.pdf')
  assert.ok((await readFile(await file.path())).equals(proof))
  await page.evaluate(() => URL.revokeObjectURL(document.querySelector('a').href))
  console.log('::notice::PASS ' + channel + ' ' + browser.version() + ' native viewer painted fixture, exact download, fake PDF rejected')
} catch (error) {
  console.error('::error::' + channel + ' failed at ' + stage)
  throw error
} finally {
  await browser?.close()
  server.close()
}
