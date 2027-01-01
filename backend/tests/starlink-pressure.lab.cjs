// Local pressure fixture only. The provider documents are synthetic. The parallel
// FreeRADIUS process and the database in central-failover.lab.sh are real.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { setTimeout: pause } = require('node:timers/promises')
const url = new URL(process.env.DATABASE_URL)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, '33953')
assert.equal(url.pathname, '/phase_radsql')
assert.equal(url.username, 'fixture')
assert.equal(process.env.NODE_ENV, 'test')
assert.equal(process.env.V24_DISPOSABLE_DB, 'yes')
assert.equal(process.env.RADIUSPLUS_LAB_MARIADB, '1')
assert.equal(process.env.LAB_SCENARIO, 'starlink-pressure')
const { prisma: db } = require('@/server/db/client')
const { verifiedBilling } = require('@/server/services/network/starlink-sync')
const { recordBills } = require('@/server/services/network/starlink-ledger')
let stop = false
process.once('SIGUSR2', () => {
  stop = true
})
async function run() {
  const tenant = randomUUID().replaceAll('-', '').repeat(2)
  const accounts = await Promise.all(
    ['ACC-LAB1', 'ACC-LAB2', 'ACC-LAB3'].map((number) =>
      db.starlinkAccount.create({ data: { number, tenant } }),
    ),
  )
  const start = performance.now()
  let cycles = 0,
    discarded = 0
  while (!stop && performance.now() - start < (process.env.LAB_MIXED==='yes' ? 300000 : 120000)) {
    for (const { id, number } of accounts) {
      const results = Array.from({ length: 16 }, (_, n) => ({
        invoiceId: 'TEST-' + n,
        dueDate: null,
        currency: 'USD',
        dueAmount: (cycles % 2) + 1,
        status: 'Open',
      }))
      const totalCount = results.length
      const pages = [
        { page: 0, results: results.slice(0, 8), totalCount },
        { page: 1, results: results.slice(8), totalCount },
      ]
      const balance = { balances: [{ currency: 'USD', dueAmount: 16 * ((cycles % 2) + 1) }] }
      const account = { accountNumber: number }
      if (number === 'ACC-LAB2') {
        assert.throws(() => verifiedBilling(number, account, balance, pages.slice(0, 1)), {
          code: 'INCOMPLETE',
        })
        discarded++
        continue
      }
      const read = verifiedBilling(number, account, balance, pages)
      await db.$transaction((tx) => recordBills(tx, id, 'pressure', read))
    }
    if (++cycles === 1) console.log('pressure_ready')
    await pause(100)
  }
  assert.ok(stop && cycles > 1 && discarded === cycles)
  assert.equal(await db.starlinkBill.count({ where: { accountId: accounts[1].id } }), 0)
  assert.equal(await db.starlinkBill.count({ where: { account: { tenant } } }), 32)
  console.log(JSON.stringify({ cycles, discarded, elapsedMs: Math.round(performance.now() - start) }))
}
run()
  .catch(() => {
    console.error('Starlink pressure lab failed')
    process.exitCode = 1
  })
  .finally(() => db.$disconnect())
