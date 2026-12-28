import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const helper = fileURLToPath(new URL('./gateway-lab/denial.sh', import.meta.url))
const sent = 'Sent Access-Request id 1\n'
const summary = lost => sent.repeat(2) + 'Packet summary:\n\tAccepted : 0\n\tRejected : 0\n\tLost : ' + lost
function classify(exit, report, round = 1, packets = '2 0 0') {
  const result = spawnSync('bash', ['-eu', '-c', 'source "$1"; shift; denial_result "$@"',
    'test', helper, String(exit), report, String(round), packets], { encoding: 'utf8', timeout: 3000 })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

test('denial needs two real transmissions and a complete loss report', () => {
  assert.equal(classify(1, summary(1)), 'pass')
  for (const report of ['', summary(1).replace(sent, ''), summary(1) + '\nReceived Access-Reject',
    summary(1) + '\nReceived Access-Accept', summary(1) + '\nLost : 0', summary(2), summary(0)]) {
    assert.equal(classify(1, report), 'fail')
  }
  assert.equal(classify(0, summary(1)), 'fail')
  assert.equal(classify(2, summary(1)), 'fail')
})

test('a premature zero-loss report is inconclusive only once, and never passes', () => {
  assert.equal(classify(0, summary(0)), 'incomplete')
  assert.equal(classify(0, summary(0), 2, '4 0 0'), 'fail')
  assert.equal(classify(1, summary(1), 2, '4 0 0'), 'pass')
  assert.equal(classify(1, summary(1), 2, '2 0 0'), 'fail')
  assert.equal(classify(0, summary(0).replace('Rejected : 0', 'Rejected : 1')), 'fail')
  assert.equal(classify(0, summary(0) + '\nReceived Access-Accept'), 'fail')
})

test('a leak, a late response or missing counters cannot be retried as a timing issue', () => {
  for (const counts of ['2 1 0', '2 0 1', '0 0 0', '1 0 0', '3 0 0', '']) {
    assert.equal(classify(0, summary(0), 1, counts), 'fail')
    assert.equal(classify(1, summary(1), 1, counts), 'fail')
  }
  assert.equal(classify(1, summary(1), 2, '4 1 1'), 'fail')
})
