// MariaDB/Prisma and handlers are real. Device I/O and administrator sessions are fixtures.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test, after } = require('node:test')
const url = new URL(process.env.DATABASE_URL)
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, '33953')
assert.equal(url.pathname, '/phase_radsql')
assert.equal(url.username, 'fixture')
process.env.SECRETS_ENCRYPTION_KEY = randomUUID()
process.env.ANTENNA_MANAGEMENT_NETWORKS = JSON.stringify({ 'airOS-local': { cidrs: ['192.168.236.0/24'] } })
const { prisma: db } = require('@/server/db/client')
const { NextRequest } = require('next/server')
const base = '@/server/antennas/'
const session = { id: 'lab-super', role: 'SUPER_ADMIN' }
const scope = () => ({
  userId: session.id,
  username: session.id,
  role: session.role,
  isGlobal: session.role === 'SUPER_ADMIN',
  isDenied: false,
  allowedRouterIds: ['lab'],
})
function mock(path, exports) {
  const filename = require.resolve(path)
  require.cache[filename] = { filename, id: filename, exports, loaded: true }
}
const grants = require(base + 'policy').grants
let permitted = true
mock('@/server/middleware/api-auth', {
  requirePermission: async () => ({ authorized: true, userId: session.id, session: { user: session } }),
})
mock('@/server/auth/resolve-operator-scope', { resolveSessionOperatorScope: async () => scope() })
mock('@/server/middleware/rate-limit', {
  rateLimit: async () => false,
  RateLimitPresets: { moderate: {} },
  antennaRateLimit: async () => false,
})
mock('@/server/auth/permissions', {
  getUserPermissions: async () =>
    permitted
      ? [
          ...grants.map((g) => 'antennas.' + g),
          ...['view', 'create', 'edit', 'open', 'delete'].map((g) => 'starlink.' + g),
        ]
      : [],
})
let fingerprint = 'SHA256:' + 'a'.repeat(43),
  up = true,
  dispatched = 0
const transport = {
  ping: async () => ({ ok: up, latency: null }),
  observeKey: async () => fingerprint,
  ssh: async (target, backup, mac, authorize) => {
    if (!up) throw Error('SSH')
    assert.equal(target.fingerprint, fingerprint)
    if (authorize) {
      await authorize(3600)
      dispatched++
      throw Error('SSH')
    }
    return { identity: { mac: 'AC:00:00:00:00:01' }, radio: { uptime: 3600 }, clients: null }
  },
}
mock(base + 'transport', transport)
const syncPath = '@/server/services/network/starlink-sync'
let enterpriseCalls = 0
mock(syncPath, {
  ...require(syncPath),
  fetchStarlinkEnterpriseBilling: async (number) => {
    assert.equal(number, 'ACC-123456')
    enterpriseCalls++
    await new Promise((resolve) => setTimeout(resolve, 80))
    return { balanceDue: 24, currency: 'USD', dueDate: null, invoices: [] }
  },
})
const { directory } = require('@/app/api/network/starlink/profiles/directory')
const { enroll, cards } = require(base + 'cards')
const { timerAction, runDueAntennaReboots } = require(base + 'timers')
const { sample } = require(base + 'worker')
const access = { scope: scope(), grants }
async function call(op, id, body = '', expected = 200) {
  const data = body ? JSON.stringify(body) : null
  const headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(data ?? '')),
    'x-hadramout-client': 'admin-app',
  }
  const out = await directory(
    new NextRequest('https://fixture.invalid/api/network/starlink/profiles', {
      method: op,
      headers,
      body: data,
    }),
    id,
  )
  const result = await out.json()
  assert.equal(out.status, expected, JSON.stringify(result))
  return result
}
test('isolated A B C A C B, operator and install boundaries, mismatch, duplicate account approval and selective clearing', async () => {
  const add = async (name) => (await call('POST', undefined, { name }, 201)).profile
  const list = await Promise.all(['A', 'B', 'C'].map(add))
  const directory = await call('GET')
  assert.equal(directory.success, true)
  assert.deepEqual(directory.grants.slice().sort(), ['create', 'delete', 'edit', 'open', 'view'])
  for (const pending of list) {
    const row = directory.profiles.find(item => item.id === pending.id)
    assert.equal(row.billingStatus, 'UNKNOWN')
    assert.equal(row.accountNumber, null)
    assert.equal(row.lastSyncedAt, null)
    assert.ok(Number.isFinite(Date.parse(row.version)))
  }
  const install = 'a'.repeat(64)
  const open = async (r, installation = install) =>
    (await call('PATCH', r.id, { action: 'open', version: r.version, installation })).profile
  const order = [0, 1, 2, 0, 2, 1],
    seen = []
  for (const index of order) seen.push(await open(list[index]))
  assert.equal(new Set(seen).size, 3)
  assert.deepEqual(seen.slice(3), [seen[0], seen[2], seen[1]])
  assert.notEqual(await open(list[0], 'b'.repeat(64)), seen[0])
  session.id = 'admin-2'
  assert.notEqual(await open(list[0]), seen[0])
  session.role = 'VIEWER'
  await call('GET', list[0].id, '', 404)
  session.role = 'SUPER_ADMIN'
  session.id = 'lab-super'
  const link = (r, join = false) =>
    call('PATCH', r.id, { action: 'link', version: r.version, number: 'ACC-123456', confirmed: true, join })
  await link(list[0])
  const a = (await call('GET', list[0].id)).profile
  assert.equal(a.accountNumber, 'ACC-••••3456')
  const second = await add('Device 2')
  assert.equal((await link(second)).join, true)
  await link(second, true)
  const joined = (await call('GET', second.id)).profile
  assert.equal(await open(joined), seen[0])
  const invoice = {
    action: 'billing',
    version: a.version,
    number: 'ACC-654321',
    confirmed: true,
    invoice: { amount: 55, currency: 'USD', due: null },
  }
  await call('PATCH', a.id, invoice, 409)
  assert.equal((await call('GET', a.id)).profile.balanceDue, null)
  await call('PATCH', a.id, { ...invoice, number: 'ACC-123456' })
  assert.equal((await call('GET', a.id)).profile.balanceDue, 55)
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: { USD: 5500 }, review: 0 })
  await call(
    'PATCH',
    a.id,
    { action: 'confirm', profile: seen[0], installation: install, number: 'ACC-654321' },
    409,
  )
  await call('PATCH', joined.id, { action: 'open', version: joined.version, installation: install }, 409)
  await call('PATCH', joined.id, { ...invoice, version: joined.version, number: 'ACC-123456' }, 409)
  await call('PATCH', a.id, { action: 'expired', profile: seen[0], installation: install }, 409)
  await call('PATCH', a.id, { action: 'clear', profile: seen[1], installation: install }, 409)
  await call('PATCH', a.id, { action: 'clear', profile: seen[0], installation: install })
  assert.notEqual(await open(joined), seen[0])
  assert.equal(await open(list[1]), seen[1])
  await call('PATCH', joined.id, { ...invoice, version: joined.version, number: 'ACC-123456' })
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: {}, review: 1 })
  await db.starlinkProfile.updateMany({
    where: { id: { in: [a.id, joined.id] } },
    data: { syncMode: 'ENTERPRISE_API', enterpriseClientId: 'fixture', encryptedSessionToken: 'fixture' },
  })
  const targets = await Promise.all([a, joined].map(async (d) => (await call('GET', d.id)).profile))
  const sync = (d, status) => call('PATCH', d.id, { action: 'sync_enterprise', version: d.version }, status)
  const pending = sync(targets[0], 200)
  for (let n = 0; n < 50 && !enterpriseCalls; n++) await new Promise((resolve) => setTimeout(resolve, 2))
  await sync(targets[1], 409)
  await pending
  assert.equal(enterpriseCalls, 1)
  assert.deepEqual((await call('GET')).billingTotals, { minorUnits: { USD: 2400 }, review: 0 })
  for (const d of targets) assert.equal((await call('GET', d.id)).profile.balanceDue, 24)
  assert.equal((await call('GET', list[1].id)).profile.balanceDue, null)
  await call('PATCH', list[1].id, { action: 'save_session', sessionCookie: 'not-a-secret' }, 400)
  permitted = false
  await call('GET', list[1].id, '', 409)
  permitted = true
})
test('ping-only registration, down x3, one recovery, no key entry or credentials sent on untrusted identity', async () => {
  const p = { name: 'airOS', address: '192.168.236.7' }
  await assert.rejects(() => enroll(db, access, { ...p, address: '127.0.0.1' }))
  const { id } = await enroll(db, access, p)
  up = false
  async function cycle() {
    const n = await db.antennaNode.update({
      where: { id },
      data: { lease: randomUUID(), leaseUntil: new Date(Date.now() + 30000) },
    })
    assert.ok(await sample(db, n, transport))
    return (await db.antennaNode.findUnique({ where: { id } })).state
  }
  assert.notEqual(await cycle(), 'UNREACHABLE')
  await cycle()
  assert.equal(await cycle(), 'UNREACHABLE')
  await cycle()
  up = true
  assert.notEqual(await cycle(), 'UNREACHABLE')
  assert.equal(await db.antennaEvent.count({ where: { nodeId: id, code: 'UNREACHABLE' } }), 2)
  const { execute } = require(base + 'service')
  const n = await db.antennaNode.findUniqueOrThrow({ where: { id } })
  await assert.rejects(() => execute(db, access, 'edit', { id, revision: n.revision }))
  await execute(db, access, 'archive', { id, revision: n.revision })
  const replacement = await enroll(db, access, p)
  assert.notEqual(replacement.id, id)
  assert.equal((await db.antennaNode.findUniqueOrThrow({ where: { id } })).state, 'ARCHIVED')
})
test('simultaneous manual requests, loss after dispatch, confirmed count, missed and revoked timers', async () => {
  const p = { name: 'station', address: '192.168.236.8', username: 'fixture', password: randomUUID() }
  const { verify } = await enroll(db, access, p)
  assert.equal(verify, fingerprint)
  const { id } = await enroll(db, access, { ...p, approval: verify })
  const where = { nodeId: id }
  const schedule = () => db.antennaRebootSchedule.findUniqueOrThrow({ where })
  const immediate = () => timerAction(db, access, { id, mode: 'now', version: null })
  const results = await Promise.allSettled([immediate(), immediate()])
  assert.equal(dispatched, 1, JSON.stringify(results))
  const sent = await schedule()
  assert.equal(sent.lastRebootStatus, 'SENT')
  assert.equal(sent.confirmedCount, 0)
  await db.antennaNode.update({
    where: { id },
    data: { latest: { collectedAt: Date.now(), ssh: true, uptime: 0 } },
  })
  await runDueAntennaReboots(db)
  assert.equal((await schedule()).confirmedCount, 1)
  async function save(mode, rule) {
    return timerAction(db, access, { id, mode, rule, version: (await schedule()).updatedAt.toISOString() })
  }
  await save('save', { mode: 'minutes', every: 2 })
  await save('pause')
  assert.equal((await schedule()).enabled, false)
  await save('resume')
  const expire = async (gap) =>
    db.antennaRebootSchedule.update({
      where,
      data: {
        attemptAt: new Date(Date.now() - 3600000),
        lastRebootAt: new Date(Date.now() - 3600000),
        nextRebootAt: new Date(Date.now() - gap),
      },
    })
  await expire(180000)
  await runDueAntennaReboots(db)
  assert.equal(dispatched, 1)
  await save('save', { mode: 'daily' })
  await expire(1000)
  permitted = false
  await runDueAntennaReboots(db)
  assert.equal((await schedule()).lastRebootStatus, 'FAILED')
  assert.equal(dispatched, 1)
  permitted = true
  await expire(1000)
  await Promise.all([runDueAntennaReboots(db), runDueAntennaReboots(db)])
  assert.equal(dispatched, 2)
  assert.ok((await schedule()).nextRebootAt > new Date())
  assert.ok(!JSON.stringify(await cards(db, access)).includes(p.password))
  fingerprint = 'SHA256:' + 'b'.repeat(43)
  const current = await db.antennaNode.findUnique({ where: { id } })
  await assert.rejects(() => enroll(db, access, { ...p, id, revision: current.revision }), /هوية/)
  assert.equal((await db.antennaNode.findUnique({ where: { id } })).state, 'BLOCKED')
})
after(() => db.$disconnect())
