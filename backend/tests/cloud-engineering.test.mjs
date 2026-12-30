import test from 'node:test'
import assert from 'node:assert/strict'
import { prefixIssue, transferAddress } from '../src/server/services/network/site-prefix.ts'
import { suggestNextSlot, gatewayBootstrap } from '../src/server/services/network/remote-site-planner.ts'

function gateway(index) {
  return {
    id: 'gw_' + String(index).padStart(24, '0'),
    hub: '10.90.' + index + '.1',
    dell: '10.90.' + index + '.2',
  }
}
function binding(slot, g, ip) {
  return {
    kind: 'v7',
    slot,
    onboardingMode: g.id,
    tunnelIp: ip,
    nasSourceIp: ip,
    hubTunnelIp: g.hub,
    dellTunnelIp: g.dell,
    lanPrefix: '192.168.7.0/24',
  }
}
test('overlapping customer LANs require a pair of managed isolated host identities', () => {
  const a = binding(3, gateway(1), '10.90.1.3'),
    b = binding(4, gateway(2), '10.90.2.4')
  assert.equal(prefixIssue(a, [b]), null)
  for (const extra of [
    { kind: 'relay' },
    { onboardingMode: 'management_only' },
    { nasSourceIp: '192.168.7.1' },
    { lanPrefix: '10.90.1.0/24' },
  ]) {
    assert.ok(prefixIssue(a, [{ ...b, ...extra }]))
    assert.ok(prefixIssue({ ...b, ...extra }, [a]))
  }
})
for (const count of [10, 50, 100, 500])
  test('managed site allocation across isolated pools ' + count, () => {
    const rows = []
    for (let n = 0; n < count; n++) {
      const g = gateway(Math.floor(n / 252) + 1),
        slot = suggestNextSlot(
          rows.map((s) => s.slot),
          true,
        )
      const site = binding(slot, g, '')
      const ip = transferAddress(site, g, rows)
      assert.equal(ip, '10.90.' + (Math.floor(n / 252) + 1) + '.' + (3 + (n % 252)))
      rows.push(binding(slot, g, ip))
    }
    assert.equal(new Set(rows.map((r) => r.tunnelIp)).size, count)
    if (count === 500) {
      assert.equal(suggestNextSlot(rows.map((s) => s.slot)), null)
      assert.equal(transferAddress(rows.at(-1), gateway(1), rows), null)
      const script = gatewayBootstrap(
        { ...rows.at(-1), hubPublicIp: '8.8.8.8', wgPort: 51820, apiPort: 8729, existingPeer: false },
        Buffer.alloc(32, 17).toString('base64'),
      )
      assert.match(script, /hr-site-502/)
      assert.doesNotMatch(
        script,
        /0\.0\.0\.0\/0|::\/0|masquerade|mangle|\/ip\/route\/add.*dst-address=0|\/ip\/dhcp|\/ip\/dns/i,
      )
    }
  })

import { summarize, standbyDecision, historicalSample } from '../src/server/network/cloud-performance.ts'
test('transport distinguishes rejection, timeouts, censored loss and counter resets', () => {
  const sample = (at, ms, outcome = 'reply') => ({
    at: at * 1000,
    ms,
    outcome,
    uptime: at,
    rx: at * 100,
    tx: at * 10,
  })
  const rows = [
    sample(1, 30),
    sample(2, 20, 'reject'),
    sample(3, 3000, 'timeout'),
    sample(4, 40),
    sample(6, 10),
    { ...sample(7, 10, 'unavailable'), rx: 1 },
  ]
  const stats = summarize(rows, 1000)
  assert.equal(stats.answered, 4)
  assert.equal(stats.timeouts, 1)
  assert.equal(stats.rejects, 1)
  assert.equal(stats.loss, null)
  assert.equal(stats.missing, 1)
  assert.equal(stats.variation, 10)
  assert.equal(stats.incidents, 2)
  assert.equal(stats.mttr, 1000)
  assert.equal(stats.open, true)
  assert.equal(stats.p50, 20)
  assert.equal(stats.p95, 40)
  assert.equal(stats.p99, 40)
  assert.equal(stats.bytes.rx, 500)
  assert.equal(summarize([{ ...rows[0], sent: 100, lost: 1 }]).loss, 1)
  assert.equal(summarize([]).p50, null)
  assert.equal(summarize(rows).mttr, null)
  assert.equal(summarize([rows[2], rows[4]], 1000).censored, 1)
  assert.deepEqual(historicalSample('invalid'), [])
})
test('same-site standby qualification requires every proof, stable failback and cooldown', () => {
  const target = {
    site: 'a',
    nas: '10.0.1.7',
    tenant: 'org',
    gateway: '2',
    observedAt: 100000,
    passedSince: 93000,
    isolation: true,
    wanUnchanged: true,
    authentication: true,
    accounting: true,
    routes: true,
    sessions: true,
    disconnect: true,
    secure: true,
    compatible: true,
    identity: true,
  }
  const state = {
    site: 'a',
    nas: target.nas,
    active: '1',
    tenant: 'org',
    now: 100000,
    interval: 1000,
    lastSwitch: 0,
    failures: 3,
    failback: false,
    target,
  }
  assert.equal(standbyDecision(state), 'test-standby')
  for (const key of Object.keys(target).filter((k) => target[k] === true)) {
    assert.equal(standbyDecision({ ...state, target: { ...target, [key]: false } }), 'blocked')
  }
  for (const update of [{ site: 'b' }, { tenant: 'other' }, { nas: '10.0.1.8' }])
    assert.equal(standbyDecision({ ...state, ...update }), 'blocked')
  assert.equal(standbyDecision({ ...state, failures: 1 }), 'hold')
  assert.equal(standbyDecision({ ...state, lastSwitch: 95000 }), 'cooldown')
  assert.equal(standbyDecision({ ...state, now: 105000 }), 'stale')
  assert.equal(standbyDecision({ ...state, failback: true }), 'test-primary')
  assert.equal(
    standbyDecision({ ...state, failback: true, target: { ...target, passedSince: 99500 } }),
    'hold',
  )
})
import { comparePaths } from '../../scripts/cloud-path-report.mjs'
test('path comparison needs paired windows, explicit loss evidence and approved independent routes', () => {
  const now = Date.UTC(2026, 0, 15)
  const interval = 3600000
  const make = (ms) => {
    const rows = Array.from({ length: 168 }, (_, i) => ({
      at: now - i * interval,
      ms,
      outcome: 'reply',
      sent: 1,
      lost: 0,
    }))
    return {
      auth: rows,
      accounting: rows,
      workload: 'one',
      proof: {
        tenant: 'org',
        site: 'a',
        nas: 'nas',
        gateway: String(ms),
        passedSince: now - 10 * interval,
        observedAt: now,
        secure: true,
        identity: true,
        sessions: true,
        compatible: true,
        authentication: true,
        accounting: true,
        routes: true,
        disconnect: true,
        wanUnchanged: true,
        isolation: true,
      },
    }
  }
  const primary = make(100),
    secondary = make(80)
  const data = { now, interval, primary, secondary, lastSwitch: 0, minimumGainMs: 10 }
  assert.match(comparePaths(data).advice, /تحسّن/)
  assert.match(comparePaths({ ...data, minimumGainMs: 25 }).advice, /احتفظ/)
  secondary.proof.isolation = false
  assert.equal(comparePaths(data).reports[1].gate, 'blocked')
  secondary.proof.isolation = true
  delete secondary.auth[1].sent
  assert.match(comparePaths(data).advice, /غير كافية/)
  secondary.auth.pop()
  assert.equal(comparePaths(data).reports[1].auth.missing, 1)
  secondary.proof.nas = 'different'
  assert.match(comparePaths(data).advice, /تعارض/)
})

test('dashboard qualifies only contemporaneous paired field observations for its registered NAS', async () => {
  const { fieldComparison } = await import('../src/server/network/cloud-performance.ts')
  const now = Date.UTC(2026, 10, 1)
  const primary = 'gw_' + 'a'.repeat(24), secondary = 'gw_' + 'b'.repeat(24)
  const scope = { tenant: 'org', site: 'c' + 's'.repeat(24), nas: '10.2.1.3', gateway: primary }
  const path = (gateway, ms) => {
    const samples = () => Array.from({ length: 1440 }, (_, i) => ({
      at: now - i * 60000, outcome: 'reply', ms, sent: 1, lost: 0,
    }))
    return {
      workload: 'v7 hotspot', auth: samples(), accounting: samples(),
      proof: {
        ...scope, gateway, observedAt: now, passedSince: now - 700000,
        secure: true, authentication: true, accounting: true, sessions: true, routes: true,
        wanUnchanged: true, isolation: true, disconnect: true, identity: true, compatible: true,
      },
    }
  }
  const record = {
    source: 'field-v1', now, days: 1, interval: 60000, lastSwitch: 0, minimumGainMs: 10,
    primary: path(primary, 140), secondary: path(secondary, 90),
  }
  const result = fieldComparison(record, scope, now)
  assert.equal(result.decision, 'review')
  assert.equal(result.secondary, secondary)
  assert.equal(result.expires, now + 120000)
  assert.equal(result.current.auth, 140)
  assert.equal(result.alternate.accounting, 90)
  assert.doesNotMatch(JSON.stringify(result), /tenant|nas|sessions|workload|secret/)
  for (const key of Object.keys(scope)) {
    assert.throws(() => fieldComparison(record, { ...scope, [key]: 'different' }, now))
  }
  assert.throws(() => fieldComparison({ ...record, source: 'agent-v1' }, scope, now))
  assert.throws(() => fieldComparison(record, scope, now - 1))
  assert.throws(() => fieldComparison(record, scope, now + 120001))
  const alt = record.secondary
  for (const item of [{ workload: 'ppp' }, { proof: { ...alt.proof, wanUnchanged: false } },
    { proof: { ...alt.proof, sessions: false } }, { accounting: alt.accounting.slice(1) },
    { auth: alt.auth.map((r) => ({ ...r, outcome: 'reject' })) },
    { auth: alt.auth.map((r) => ({ ...r, lost: 1 })) },
    { auth: alt.auth.map((r) => ({ ...r, at: r.at - 59000 })) }]) {
    const modified = { ...record, secondary: { ...alt, ...item } }
    assert.equal(fieldComparison(modified, scope, now).decision, 'insufficient')
  }
  assert.equal(fieldComparison({ ...record, minimumGainMs: 70 }, scope, now).decision, 'keep')
})
