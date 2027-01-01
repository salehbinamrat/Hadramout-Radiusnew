import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {current,historical,summarize} from './radiusplus-ci-summary.mjs';

test('current RadiusPlus checks cannot silently skip, fail or disappear', () => {
  const needs = Object.fromEntries([...current,...historical].map(name =>
    [name,{result: current.includes(name) ? 'success' : 'skipped'}]));
  assert.ok(summarize(needs).valid);
  for (const job of current) for (const result of ['skipped','failure','cancelled',undefined]) {
    assert.equal(summarize({...needs,[job]:{result}}).valid,false,job);
  }
  assert.equal(summarize({...needs,'unreported-check':{result:'skipped'}}).valid,false);
  assert.equal(historical.length,0);
});
test('the summary accounts for every check-web job and both Debian rehearsals', () => {
  const yaml=readFileSync(new URL('../.github/workflows/check-web.yml',import.meta.url),'utf8');
  const jobs=[...yaml.split('\njobs:\n')[1].matchAll(/^  ([\w-]+):$/gm)].map(m=>m[1]).filter(n=>n!=='radiusplus-summary');
  const needs=yaml.split('\n  radiusplus-summary:')[1].match(/needs: \[([^\]]+)\]/)[1].split(', ');
  assert.deepEqual(jobs.sort(),[...current,...historical].sort());
  assert.deepEqual(needs.sort(),jobs);
  assert.match(yaml,/bash scripts\/radiusplus-switch-lab.sh/);
  assert.match(yaml,/debian-runtime-test.sh independent-fresh/);
});

test('the isolated browser job consumes the CSS built for this exact revision', () => {
  const workflow = readFileSync(new URL('../.github/workflows/check-web.yml',import.meta.url),'utf8');
  const job = name => workflow.split('\n  ' + name + ':\n')[1].split(/\n  [\w-]+:\n/)[0];
  const build = job('build');
  const panel = job('update-panel-browser');
  const artifact = 'name: panel-css-${{ github.sha }}';
  assert.ok(build.indexOf(artifact) > build.indexOf('pnpm --filter @salfanet/frontend build'));
  assert.match(build, /path: frontend\/\.next\/static\/chunks\/\*\*\/\*\.css/);
  assert.match(build, /if-no-files-found: error/);
  assert.match(panel, /needs: \[build\]/);
  const runner = readFileSync(new URL('../frontend/scripts/test-update-panel-browser.sh',import.meta.url),'utf8');
  const install = panel.indexOf('pnpm --filter @salfanet/frontend... install --frozen-lockfile');
  assert.ok(install >= 0 && install < panel.indexOf(artifact), 'install the actual frontend before testing its CSS');
  assert.doesNotMatch(runner, /npm install --prefix/);
  for (const suite of ['update-panel','voucher-editor','tunnel','starlink','antennas','portal-links','gateway-manager']) {
    assert.ok(runner.split(/[\s;]+/).includes(suite), 'missing panel browser suite: ' + suite);
  }
  assert.ok(panel.includes(artifact));
  const dir = '${{ runner.temp }}/panel-css';
  assert.ok(panel.includes('path: ' + dir));
  assert.ok(panel.includes('STARLINK_CSS_DIR: ' + dir));
  assert.ok(panel.indexOf(artifact) < panel.indexOf('bash frontend/scripts/test-update-panel-browser.sh'));
});

test('rollback lab pins the reviewed migration and its manifest independently of the PR commit', () => {
  const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const sha256 = file => createHash('sha256').update(read(file)).digest('hex');
  const lab = read('scripts/radiusplus-switch-lab.sh');
  const manifest = 'deploy/migrations-v24.json';
  const migration = '20261227000300_preserve_radacct_closure';
  const file = 'backend/prisma/migrations/' + migration + '/migration.sql';
  assert.equal(Object.keys(JSON.parse(read(manifest))).at(-12), migration);
  const last = Object.keys(JSON.parse(read(manifest))).at(-11);
  for (const name of ['20261229000100_router_connections','20261229000200_site_prefix','20261230000100_antenna_starlink','20261231000100_starlink_billing','20270101000100_central_presence','20270101000200_network_delegation','20270101000300_radius_remediation','20270101000400_router_custody','20270101000500_voucher_retirement','20270101000600_plan_editions']) {
    const path = 'backend/prisma/migrations/'+name+'/migration.sql';
    assert.ok(lab.includes(sha256(path)+'  '+path));
  }
  assert.equal(last,'20261227000400_radacct_receipt');
  const receipt = 'backend/prisma/migrations/' + last + '/migration.sql';
  assert.ok(lab.includes('readonly receipt=' + receipt));
  assert.ok(lab.includes(sha256(receipt) + '  $receipt'));
  assert.ok(lab.includes(sha256('backend/prisma/schema.prisma') + '  backend/prisma/schema.prisma'));
  assert.ok(lab.includes('readonly closure=' + file));
  assert.ok(lab.includes(sha256(file) + '  $closure'));
  assert.ok(lab.includes(sha256(manifest) + '  ' + manifest));
});
