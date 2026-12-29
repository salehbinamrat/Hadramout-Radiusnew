// Accept only the guest's closed measurement vocabulary. No URLs or credentials.
import { readFileSync } from 'node:fs'
import { summarize } from '../../backend/src/server/network/cloud-performance.ts'
const text = readFileSync(process.argv[2], 'utf8')
const groups = new Map()
for (const [, nas, service, result, start, end, period] of text.matchAll(
  /^RADIUS sample ([012]) (auth|acct) (Access-Accept|Access-Reject|Accounting-Response) ([0-9]+\.[0-9]+) ([0-9]+\.[0-9]+) (primary|standby|restored|outage|control)$/gm,
)) {
  const key = [nas, service, period].join('/')
  if (!groups.has(key)) groups.set(key, [])
  groups
    .get(key)
    .push({
      at: Number(start) * 1000,
      ms: (Number(end) - Number(start)) * 1000,
      outcome: result === 'Access-Reject' ? 'reject' : 'reply',
      retries: 0,
    })
}
const denial = [...text.matchAll(/^RADIUS expected-denial 1 ([0-9]+\.[0-9]+) ([0-9]+\.[0-9]+) outage$/gm)]
if (denial.length !== 1) throw Error('missing controlled outage')
for (const stage of ['primary', 'standby', 'restored']) {
  for (const service of ['auth', 'acct']) {
    const key = '1/' + service + '/' + stage
    if (!groups.has(key)) throw Error('missing ' + key)
    const values = groups.get(key)
    if (service === 'auth' && !values.some((v) => v.outcome === 'reply')) throw Error('no positive login')
  }
}
for (const [key, rows] of groups) {
  const s = summarize(rows)
  const label =
    'NAS/service/stage ' +
    key +
    ' n=' +
    s.n +
    ' rejected=' +
    s.rejects +
    ' elapsed ms p50=' +
    s.p50 +
    ' p95=' +
    s.p95 +
    ' p99=' +
    s.p99
  console.log(process.env.GITHUB_ACTIONS && key.startsWith('1/') ? '::notice title=Guest client time::' + label : label)
}
const [, start, stop] = denial[0]
const observed = groups.get('1/auth/standby').find((v) => v.outcome === 'reply')
const delay = Math.round(observed.at + observed.ms - Number(start) * 1000)
if (delay <= 0 || Number(stop) < Number(start)) throw Error('invalid guest clock')
console.log(
  '::notice title=Controlled outage::NAS1 first failed probe to next confirmed auth including control checks (ms) ' +
    delay,
)
