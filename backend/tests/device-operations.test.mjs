import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootConfirmed, nextTime, timerRule } from '../src/server/antennas/timers.ts'
import { evidence } from '../src/server/antennas/cards.ts'
import { identify, status, stations } from '../src/server/antennas/telemetry.ts'
import { verifiedBilling } from '../src/server/services/network/starlink-sync.ts'
import { readFileSync } from 'node:fs'

test('Aden civil time, weekly, elapsed intervals and skipped cycles', () => {
  const t = new Date('2026-01-01T22:00:00Z')
  const next = (rule, from) => nextTime(timerRule.parse(rule), t, from)?.toISOString()
  assert.equal(next({ mode: 'daily' }), '2026-01-02T00:00:00.000Z')
  assert.equal(next({ mode: 'weekly', day: 6 }), '2026-01-03T00:00:00.000Z')
  assert.equal(next({ mode: 'minutes', every: 45 }), '2026-01-01T22:45:00.000Z')
  assert.equal(next({ mode: 'hours', every: 3 }), '2026-01-02T01:00:00.000Z')
  assert.equal(next({ mode: 'once', date: '2026-01-10' }), '2026-01-10T00:00:00.000Z')
  assert.equal(next({ mode: 'minutes' }, t), undefined)
  assert.equal(next({ mode: 'days', every: 3 }, new Date('2025-12-28T00:00:00Z')), '2026-01-03T00:00:00.000Z')
  assert.throws(() => next({ mode: 'once', date: '2024-01-10' }))
  assert.throws(() => next({ mode: 'days', zone: 'unsupported' }))
  assert.throws(() => next({ mode: 'days', every: 0 }))
})
test('dispatch, SSH loss and stale measurements never prove reboot', () => {
  const sent = new Date(100000),
    now = new Date(150000)
  const data = { collectedAt: 130000, uptime: 5, ssh: true }
  assert.ok(bootConfirmed(sent, 4000, data, now))
  for (const overrides of [
    { ssh: false },
    { collectedAt: 99999 },
    { collectedAt: 160000 },
    { uptime: null },
    { uptime: 90 },
    { uptime: 4100 },
  ]) {
    assert.equal(bootConfirmed(sent, 4000, { ...data, ...overrides }, now), false)
  }
})
test('airOS format fixtures never promote an AP client signal or an old observation', () => {
  for (const model of ['LiteBeam 5AC Gen2', 'PowerBeam 5AC']) {
    assert.equal(identify('board.name=' + model, 'WA.v8.7.22').firmware, '8.7.22')
  }
  const m = {
    ...status(JSON.stringify({ wireless: { mode: 'sta', associated: true, signal: -55 } })),
    ssh: true,
    collectedAt: 100,
  }
  assert.equal(evidence(m, 160, 70).signal, -55)
  assert.equal(evidence(m, 180, 70).signal, undefined)
  assert.equal(evidence({ ...m, associated: false }, 160, 70).signal, null)
  assert.equal(evidence({ ...m, signal: null, snmpSignal: -60 }, 160, 70).signal, -60)
  assert.equal(evidence({ ...m, mode: 'AP', count: 2 }, 160, 70).signal, null)
  assert.equal(evidence({ ...m, mode: 'AP', count: 0 }, 160, 70).linked, false)
  assert.equal(stations('[{"mac":"aa:bb:cc:dd:ee:01","signal":-49}]')[0].signal, -49)
})
test('enterprise sync rejects other accounts, missing amounts and invoices in an undeclared currency', () => {
  const a = 'ACC-123456'
  const account = {accountNumber:a}
  const b = {balances:[{currency:'USD',dueAmount:19.95}]}
  const bill = {invoiceId:'INV-1',status:'OPEN',currency:'USD',dueAmount:19.95,dueDate:null}
  const i = {totalCount:1,results:[bill]}
  assert.equal(verifiedBilling(a, account, b, [i]).balanceDue, 19.95)
  assert.throws(() => verifiedBilling(a, account, b,[{ ...i, accountNumber: 'ACC-345678' }]))
  assert.throws(() => verifiedBilling(a, account, {balances:[{currency:'USD'}]},[i]))
  assert.throws(() => verifiedBilling(a, account, b,[{ ...i, results: [{ ...bill, currency: 'EUR' }] }]))
})
test('native bridges assign non-default persistent profiles before first navigation, no cookie export', () => {
  const read = (name) => readFileSync(new URL('../../mobile/admin_app/' + name, import.meta.url), 'utf8')
  const android = read('android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt')
  const apple = read('ios/Runner/AppDelegate.swift')
  const flutter = read('lib/features/network_hub/starlink_portal_webview_screen.dart')
  assert.match(
    android,
    /MULTI_PROFILE[\s\S]+setProfile\(web, key\)[\s\S]+loadUrl\("https:\/\/www.starlink.com\/account"/,
  )
  assert.match(apple, /WKWebsiteDataStore\(forIdentifier: id\)[\s\S]+WKWebView\(frame:[\s\S]+browser.load\(/)
  for (const code of [android, apple, flutter])
    assert.doesNotMatch(
      code,
      /evaluateJavaScript|runJavaScript|CookieManager|clearCookies|sessionCookie|addJavascriptInterface/,
    )
})

test('authPriv recovery accepts fresh station evidence only and never confirms a reboot', async () => {
  const { snmpFallbackValues, snmp } = await import('../src/server/antennas/transport.ts')
  const pinned = '02:11:22:33:44:55'
  const input = ['"02 11 22 33 44 55 "', '4300', '1', '1', '12 34 56 AA BB CC', '-57']
  const read = (replace = {}) => snmpFallbackValues(Object.assign([...input], replace).join('\n'), pinned)
  assert.deepEqual(read(), { fallback: true, uptime: 43, signal: -57, noise: null })
  assert.throws(() => read({ 0: '12 34 56 AA BB CC' }), /SNMP_IDENTITY/)
  assert.throws(() => read({ 0: 'No Such Instance' }), /SNMP_IDENTITY/)
  assert.equal(read({ 1: 'No Such Object' }).uptime, null)
  for (const fields of [{ 2: '2' }, { 3: '2' }, { 4: pinned }, { 4: '00 00 00 00 00 00' }, { 5: '53' }])
    assert.equal(read(fields).signal, null)
  const m = { ssh: false, snmp: true, snmpFallback: true, collectedAt: 150, snmpSignal: -57, uptime: 43 }
  assert.deepEqual(evidence(m, 160, 20), { signal: -57, uptime: 43 })
  assert.deepEqual(evidence(m, 171, 20), {})
  assert.deepEqual(evidence({ ...m, snmp: false }, 160, 20), {})
  await assert.rejects(snmp({ config: { snmp: 'v2c' } }, pinned), /SNMP_IDENTITY/)
})

test('HRN 8 reboot evidence belongs to the dispatch window, never a later unrelated boot', () => {
  const sent = new Date(100000)
  for (const [elapsed, expected] of [[299999,true],[300000,true],[300001,false],[1800000,false]]) {
    const now = new Date(+sent + elapsed)
    assert.equal(bootConfirmed(sent,86400,{ssh:true,collectedAt:+now,uptime:5},now),expected)
  }
  assert.equal(bootConfirmed(sent,86400,{ssh:true,collectedAt:100500,uptime:1},new Date(101000)),false)
})
test('HRN 8 exact association encodings only; no AP, disconnected or missing link signal', () => {
  for (const [v,flag] of [[1,true],['1',true],['true',true],[true,true],[false,false],['false',false],[0,false],['0',false],['yes',null],[2,null],[null,null]]) {
    for(const raw of [JSON.stringify({wireless:{mode:'sta',associated:v,signal:-58}}),'mode=sta,associated='+v+',signal=-58']) {
      const m = status(raw)
      assert.equal(m.associated,flag)
      assert.equal(evidence({...m,ssh:true,collectedAt:100},105,10).signal,flag===true?-58:null)
    }
  }
})

test('HRN 6 source route isolation and enrollment cannot be asserted by the client', async () => {
  const {routeFor}=await import('../src/server/antennas/sites.ts')
  const west={source:'10.1.0.2',device:'west'}
  const east={source:'10.2.0.2',device:'east'}
  for(const raw of ['{','[]','{}',JSON.stringify({west,east:{...east,source:west.source}}),
    JSON.stringify({west,east:{...east,device:west.device}})]) assert.throws(()=>routeFor('west',raw))
  assert.deepEqual(routeFor('west',JSON.stringify({west,east})),west)
})
test('HRN 7 and 8 blocked state and stale management proof override successful IP reach', async () => {
  const {alive,managementReady,failedConnection}=await import('../src/server/antennas/health.ts')
  const n={state:'ONLINE',mac:'AA:BB:CC:DD:EE:01',fingerprint:'SHA256:'+'a'.repeat(43)}
  const m={ssh:true,reach:true,collectedAt:10000}
  const c={poll:60}
  assert.ok(managementReady(n,c,m,12000))
  assert.ok(!managementReady({...n,state:'BLOCKED'},c,m,12000))
  for(const issue of ['FINGERPRINT','TIMEOUT','SSH','STATUS','AUTH','UNSUPPORTED','IDENTITY']) {
    assert.equal(managementReady(n,c,{...m,issue},12000),false)
  }
  assert.ok(!managementReady(n,c,m,100001))
  assert.ok(!managementReady(n,c,m,9999))
  assert.ok(!managementReady(n,{...c,pingOnly:true},m,12000))
  assert.ok(!alive(12001,12000))
  assert.ok(!alive(1,45001))
  const messages=new Set()
  for(const issue of ['AUTH','IDENTITY','UNSUPPORTED','STATUS','TIMEOUT','REFUSED','ROUTE']) {
    assert.throws(()=>failedConnection(Error(issue)),(e)=>{messages.add(e.message);return e.status===409})
  }
  assert.equal(messages.size,7)
  assert.throws(()=>failedConnection(Error('sensitive fixture')),(e)=>!e.message.includes('sensitive'))
})

test('HRN 6 owner telemetry expires with the binding, sample or heartbeat and suppresses AP and blocked RSSI', async () => {
  const {ownerReading}=await import('../src/server/antennas/health.ts')
  const now=12_000_000
  const m={mode:'Station',associated:true,signal:-58,ssh:true,collectedAt:now,raw:'never-return'}
  const read=({changes={},state='ONLINE',since=now,beat=now,time=now}={})=>
    ownerReading({...m,...changes},new Date(since),state,{poll:60},beat,time)
  assert.deepEqual(read(),{at:new Date(now),metrics:{signal:-58}})
  assert.deepEqual(read({changes:{mode:'AP'}}).metrics,{})
  assert.deepEqual(read({changes:{associated:false}}).metrics,{})
  assert.equal(read({since:now+1}),null)
  assert.equal(read({beat:now-45000}),null)
  assert.equal(read({beat:now+90001,time:now+90001}),null)
  assert.equal(read({state:'BLOCKED'}),null)
})

test('HRN 6 transfer and route removal hide a sealed site from delegated users without adding legacy grants', async () => {
  const {delegatedRows,routeStamp}=await import('../src/server/antennas/sites.ts')
  const original=process.env.ANTENNA_SITE_ROUTES
  try {
    process.env.ANTENNA_SITE_ROUTES=JSON.stringify({r1:{source:'10.21.1.5',device:'lab1'}})
    const assignedAt=new Date('2027-01-01T00:00:00Z')
    const live={routerId:'r1',networkId:'n1',network:{organizationId:'o1'},assignedAt}
    const db={radiusMember:{findMany:async()=>[live]}}
    const item={routerId:'r1',config:{routeStamp:routeStamp('r1','n1','o1',assignedAt)}}
    assert.deepEqual(await delegatedRows(db,[item]),[item])
    live.network.organizationId='o2'
    assert.deepEqual(await delegatedRows(db,[item]),[])
    live.network.organizationId='o1'
    live.assignedAt=new Date(0)
    assert.deepEqual(await delegatedRows(db,[item]),[])
    live.assignedAt=assignedAt
    delete process.env.ANTENNA_SITE_ROUTES
    assert.deepEqual(await delegatedRows(db,[item]),[])
    assert.deepEqual(await delegatedRows(db,[]),[])
  } finally {
    if(original===undefined) delete process.env.ANTENNA_SITE_ROUTES
    else process.env.ANTENNA_SITE_ROUTES=original
  }
})
