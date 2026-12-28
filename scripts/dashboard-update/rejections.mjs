// Only the isolated mirror's public synthetic manifests may be replaced.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
assert.equal(hostname(),'hr-update-lab')
assert.equal(process.getuid(),0)
assert.equal(readFileSync('/run/systemd/container','utf8').trim(),'systemd-nspawn')
assert.deepEqual(Object.keys(networkInterfaces()),['lo'])
const file='/opt/release.json'
const original=readFileSync(file)
const {commit,archiveSha256}=JSON.parse(original)
const verify = () => spawnSync(process.execPath,
  ['/usr/local/lib/hadramout-update/verify-approval.mjs',commit,archiveSha256],
  {timeout:30000,stdio:'ignore'}).status
const cases=JSON.parse(readFileSync('/opt/negative.json'))
assert.equal(Object.keys(cases).length,7)
for(const manifest of Object.values(cases)){
  try {
    writeFileSync(file,JSON.stringify(manifest))
    assert.equal(verify(),1)
  } finally {
    writeFileSync(file,original)
  }
  // A down mirror or a broken verifier must not count as a correct rejection.
  assert.equal(verify(),0)
}
