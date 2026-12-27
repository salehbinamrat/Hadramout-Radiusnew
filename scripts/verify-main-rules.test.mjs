import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCandidate, checkPolicy, proposal, verifyLive } from './verify-main-rules.mjs';

const sha = '1'.repeat(40);
const fixture = () => [...checkPolicy(proposal)].map(name =>
  ({ name, head_sha: sha, app: { id: 15368 }, conclusion: 'success' }));

test('main proposal only requires PR checks from GitHub Actions and squash review', () => {
  const jobs = fixture();
  assert.equal(jobs.length, 59);
  assert.equal(checkCandidate(sha, [...jobs, ...['publish', 'sync-readme', 'radiusplus-main']
    .map(name => ({ ...jobs[0], name, conclusion: 'skipped' }))]), 59);
  for (const name of ['agent (phase2_print, voucher-access)', 'invoice-browser', 'Debian 13 offline boot',
    'Flutter (customer_app)', 'radiusplus-summary']) assert.ok(checkPolicy(proposal).has(name));
});

test('a stale, failed, skipped, missing, ambiguous or foreign check cannot qualify', () => {
  for (const change of [{ head_sha: '2'.repeat(40) }, { conclusion: 'failure' }, { conclusion: 'skipped' },
    { conclusion: null }, { app: { id: 1 } }, { name: 'renamed' }]) {
    const jobs = fixture();
    Object.assign(jobs[0], change);
    assert.throws(() => checkCandidate(sha, jobs));
  }
  assert.throws(() => checkCandidate(sha, fixture().slice(1)));
  assert.throws(() => checkCandidate(sha, [...fixture(), fixture()[0]]));
});

function live() {
  return {
    'branches/main': { protected: true },
    'rulesets/7': { ...structuredClone(proposal), id: 7 },
    'rules/branches/main': structuredClone(proposal.rules).map(rule =>
      ({ ...rule, ruleset_source: 'salehbinamrat/Hadramout-Radiusnew', ruleset_id: 7 })),
  };
}
test('remote verification requires active, applied rules with no bypass on this repository', () => {
  const verify = data => verifyLive(key => data[key]);
  assert.equal(verify(live()).required, 59);
  for (const change of [
    data => { data['branches/main'].protected = false; },
    data => { data['rulesets/7'].enforcement = 'disabled'; },
    data => { delete data['rulesets/7'].bypass_actors; },
    data => { data['rulesets/7'].bypass_actors = [{ actor_id: 1 }]; },
    data => { data['rulesets/7'].conditions.ref_name.include = ['~ALL']; },
    data => { data['rules/branches/main'] = []; },
    data => { data['rules/branches/main'][0].ruleset_source = 'another/repo'; },
    data => { data['rules/branches/main'].find(r => r.type === 'pull_request').parameters.allowed_merge_methods.push('merge'); },
    data => { data['rules/branches/main'].find(r => r.type === 'pull_request').parameters.required_approving_review_count = 0; },
    data => { data['rules/branches/main'].find(r => r.type === 'required_status_checks').parameters.required_status_checks.pop(); },
  ]) {
    const data = live();
    change(data);
    assert.throws(() => verify(data));
  }
});
