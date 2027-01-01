import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'

const { code } = transformSync(
  readFileSync(new URL('../src/components/network/CloudAppProbe.tsx', import.meta.url), 'utf8'),
  { loader: 'tsx', format: 'cjs' },
)
const origin = 'https://panel.example.org'
const probeModule = { exports: {} }
let reply, sent
const request = async (url, options) => {
  sent = { url, ...options }
  return reply
}
new Function('window', 'fetch', 'module', 'require', code)(
  { location: { origin } },
  request,
  probeModule,
  () => ({}),
)
const { probeApp } = probeModule.exports

test('public HTTPS app probes never send a panel session and reject redirects, challenges, caches and wrong roles', async () => {
  await probeApp('https://other.example.org', 'admin')
  assert.equal(sent, undefined)
  for (const role of ['admin', 'customer', 'agent', 'technician', 'collector']) {
    const payload = {
      success: true,
      role,
      product: 'hadramout-radius',
      apiVersion: 1,
      databaseReady: true,
      loginConfigured: true,
      cloudOrigin: origin,
      installation: 'a'.repeat(64),
    }
    const headers = { 'Cache-Control': 'private, no-store' }
    reply = Response.json(payload, { headers })
    assert.match(await probeApp(origin, role), /^استجابة متوافقة/)
    assert.equal(sent.url, '/api/public/mobile-connection?role=' + role)
    assert.equal(sent.redirect, 'error')
    assert.equal(sent.credentials, 'omit')
    assert.equal(sent.mode, 'same-origin')
    assert.equal(sent.cache, 'no-store')
    for (reply of [
      new Response('challenge', { headers: { 'cf-mitigated': 'challenge' } }),
      Response.json(payload),
      Response.json({ ...payload, role: 'wrong' }, { headers }),
      Response.json({ ...payload, loginConfigured: false }, { headers }),
      Response.json(payload, { headers: { ...headers, 'cf-cache-status': 'HIT' } }),
      Response.redirect(origin),
      new Response('busy', { status: 429 }),
    ]) {
      assert.doesNotMatch(await probeApp(origin, role), /^استجابة متوافقة/)
    }
  }
})
