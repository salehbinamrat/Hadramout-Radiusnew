// Only scripts/central-failover.lab.sh creates this isolated SQL and loopback fixture.
const assert = require('node:assert/strict')
const { spawn, execFile } = require('node:child_process')
const { readFileSync, writeFileSync, realpathSync } = require('node:fs')
const { randomBytes } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { once } = require('node:events')
const env = process.env
const url = new URL(env.DATABASE_URL)
assert.equal(url.host, '127.0.0.1:33953')
assert.equal(url.pathname, '/phase_radsql')
assert.equal(env.RADIUSPLUS_LAB_MARIADB, '1')
assert.equal(env.V24_DISPOSABLE_DB, 'yes')
assert.equal(env.LAB_SCENARIO, 'cohort')
assert.match(env.FR, /\/(?:lab|hrn-lab)\.[a-zA-Z0-9]{6}\/fr$/)
assert.equal(realpathSync(env.FR + '/clients.conf'), env.FR + '/clients.conf')
assert.equal(env.DB, env.FR.slice(0, -2) + 'db')
assert.equal(readFileSync(env.FR + '/clients.conf', 'utf8').startsWith('client localfixture {'), true)
assert.equal(env.LAB_SECRET_FILE, env.FR.slice(0, -2) + 'secret')
const { prisma: db } = require('../src/server/db/client.ts')
const { generateVouchers } = require('../src/server/services/hotspot.service.ts')
const { summarize } = require('../src/server/network/cloud-performance.ts')
const address = (n) => '127.41.' + Math.floor(n / 250) + '.' + (1 + (n % 250))
const secret = (n) => env.LAB_SECRET_FILE + '-cohort-' + n
let radius
let payload = ''
for (let i = 0; i < 500; i++) {
  const key = randomBytes(24).toString('hex')
  writeFileSync(secret(i), key + '\n', { mode: 0o600, flag: 'wx' })
  payload +=
    `client cohort` +
    i +
    ` {\n ipaddr = ` +
    address(i) +
    `\n secret = "` +
    key +
    `"\n require_message_authenticator = yes\n}\n`
}
writeFileSync(env.FR + '/clients.conf', payload, { mode: 0o600 })
payload = ''
const status = () => {
  const stat = readFileSync('/proc/' + radius.pid + '/stat', 'utf8').split(' ')
  return {
    cpuTicks: Number(stat[13]) + Number(stat[14]),
    rssKB: Number(readFileSync('/proc/' + radius.pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]),
  }
}
async function exercise(count, suffix='') {
  const session = 'only-lab-' + count + suffix
  const operator = { user: { id: 'fixture', username: 'fixture', role: 'SUPER_ADMIN' } }
  const rows = []
  for (let n = 0; n < count; n++) {
    const routerId = 'lab-' + n,
      batchCode = 'issue-' + count + '-' + n + suffix
    await generateVouchers(
      { routerId, profileId: 'cohort', batchCode, quantity: 1, codeLength: 10, voucherType: 'same' },
      operator,
    )
    const { code } = await db.hotspotVoucher.findFirstOrThrow({
      where: { routerId, batchCode },
      select: { code: true },
    })
    rows.push({ code, n })
  }
  const auth = [],
    acct = []
  let sent = 0
  const exchange = async ({ n, code }, kind, octets, tag) => {
    const isAuth = kind === 'auth'
    const request = [
      'Packet-Src-IP-Address = ' + address(n),
      'NAS-IP-Address = ' + address(n),
      'NAS-Port = 8',
      'User-Name = "' + code + '"',
      'Message-Authenticator = 0x00',
    ]
    if (isAuth) request.push('CHAP-Password = "' + code + '"')
    else
      request.push(
        'Acct-Session-Id = "' + session + '"',
        'Acct-Status-Type = ' + kind,
        'Class = ' + tag,
        'Acct-Session-Time = ' + octets,
        'Acct-Input-Octets = ' + octets,
        'Acct-Output-Octets = ' + octets * 2,
      )
    const at = Date.now(),
      start = performance.now()
    const raw = await new Promise((resolve) => {
      const proc = execFile(
        'radclient',
        [
          '-d',
          env.FR,
          '-D',
          env.LAB_DICTIONARY,
          '-t',
          '4',
          '-r',
          '2',
          '-x',
          '-S',
          secret(n),
          isAuth ? '127.0.0.1:38152' : '127.0.0.1:38153',
          isAuth ? 'auth' : 'acct',
        ],
        { timeout: 11000 },
        (err, out) => resolve(out || ''),
      )
      proc.stdin.on('error', () => {})
      proc.stdin.end(request.join('\n') + '\n')
    })
    const ms = performance.now() - start
    const attempts = raw.match(/^Sent /gm)?.length ?? 0
    sent += attempts
    const ok = raw.includes(isAuth ? 'Received Access-Accept ' : 'Received Accounting-Response ')
    ;(isAuth ? auth : acct).push({
      at,
      ms,
      outcome: ok ? 'reply' : raw.includes('Received Access-Reject') ? 'reject' : 'unavailable',
      retries: Math.max(0, attempts - 1),
    })
    assert.ok(ok && attempts === 1, 'unconfirmed ' + kind + ' for fixture ' + n + ' sends ' + attempts)
    return raw.match(/\bClass = (0x[0-9a-f]+)/i)?.[1]
  }
  let next = 0
  const before = status(),
    start = performance.now()
  const workers = Array.from({ length: 4 }, async () => {
    while (next < count) {
      const row = rows[next++]
      const tag = await exchange(row, 'auth')
      assert.ok(tag, 'missing Class')
      for (const [stage, n] of [
        ['Start', 0],
        ['Interim-Update', 100],
        ['Stop', 180],
      ])
        await exchange(row, stage, n, tag)
    }
  })
  const finished = await Promise.allSettled(workers)
  const after = status(),
    elapsed = performance.now() - start
  const stats = (rows) => {
    const { n, answered, p50, p95, p99, retryRate } = summarize(rows)
    return { n, answered, p50, p95, p99, retryRate }
  }
  console.log(
    JSON.stringify({
      count,
      sent,
      elapsedMs: Math.round(elapsed),
      perSecond: Math.round((sent * 10000) / elapsed) / 10,
      auth: stats(auth),
      acct: stats(acct),
      radiusCpuTicks: after.cpuTicks - before.cpuTicks,
      radiusRssKB: after.rssKB,
    }),
  )
  for (const result of finished) if (result.status === 'rejected') throw result.reason
  const records = await db.radacct.findMany({ where: { acctsessionid: session } })
  assert.equal(records.length, count)
  const byIp = new Map(records.map((s) => [s.nasipaddress, s]))
  const sales = await db.transaction.groupBy({
    by: ['reference'],
    where: { reference: { in: rows.map((r) => 'VOUCHER-' + r.code) }, amount: 100 },
    _count: { _all: true },
  })
  assert.equal(sales.length, count)
  assert.ok(sales.every((r) => r._count._all === 1))
  for (const { n, code } of rows) {
    const s = byIp.get(address(n))
    assert.ok(
      s &&
        s.username === code &&
        s.acctstoptime &&
        Number(s.acctinputoctets) === 180 &&
        Number(s.acctoutputoctets) === 360,
      'session mismatch',
    )
  }
  console.log('PASS cohort ' + count + ' unique sales and closed same-id sessions')
  return {auth:stats(auth),acct:stats(acct)}
}
async function run() {
  await db.transactionCategory.create({ data: { id: 'cat-income-hotspot', name: 'Hotspot', type: 'INCOME' } })
  await db.hotspotProfile.create({
    data: {
      id: 'cohort',
      name: 'LabScale',
      sellingPrice: 100,
      costPrice: 50,
      speed: '2M/2M',
      validityValue: 1,
      validityUnit: 'DAYS',
      sharedUsers: 1,
      usageQuota: 720n,
    },
  })
  await db.router.createMany({
    data: Array.from({ length: 500 }, (_, n) => ({
      id: 'lab-' + n,
      name: 'lab-' + n,
      shortname: 'lab-' + n,
      ipAddress: address(n),
      nasname: address(n),
      secret: readFileSync(secret(n), 'utf8').trim(),
      isActive: true,
      authMode: 'radius',
    })),
  })
  radius = spawn('freeradius', ['-f', '-l', 'stdout', '-d', env.FR, '-D', env.LAB_DICTIONARY], {
    stdio: 'ignore',
  })
  await wait(1400)
  assert.equal(radius.exitCode, null)
  if (env.LAB_MIXED==='yes') return require('./owners-cohort.lab.cjs')(db,exercise)
  for (const n of [10, 50, 100, 500]) await exercise(n)
}
run()
  .catch((error) => {
    console.error(
      'cohort failed',
      error.name,
      error.code || '',
      error.message?.match(/unconfirmed \w+ for fixture \d+ sends \d+/)?.[0] || '',
      error.stack
        .split('\n')
        .filter((line) => line.includes('cloud-cohort.lab.cjs:'))
        .join(' '),
    )
    process.exitCode = 1
  })
  .finally(async () => {
    if (radius && radius.exitCode === null && radius.signalCode === null) {
      const ended = once(radius, 'exit')
      radius.kill()
      await ended
    }
    await db.$disconnect()
  })
