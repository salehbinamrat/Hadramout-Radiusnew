import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { checkCandidate, checkPolicy, proposal, verifyLive, verifyPullRequest } from './verify-main-rules.mjs';

const sha = '1'.repeat(40);
const extraLabs = ['Debian 12 signed dashboard', 'Debian 13 signed dashboard',
  'exact-baseline (bookworm)', 'exact-baseline (trixie)',
  'signed-maintenance-worker (bookworm)', 'signed-maintenance-worker (trixie)'];
const fixture = () => [...checkPolicy(proposal), ...extraLabs].map(name =>
  ({ name, head_sha: sha, app: { id: 15368 }, conclusion: 'success' }));

test('main proposal only requires PR checks from GitHub Actions and a squash-only PR with one maintainer', () => {
  const jobs = fixture();
  assert.equal(checkPolicy(proposal).size, 69);
  assert.equal(jobs.length, 75);
  assert.equal(checkCandidate(sha, [...jobs, ...['publish', 'sync-readme', 'radiusplus-main']
    .map(name => ({ ...jobs[0], name, conclusion: name === 'sync-readme' ? 'success' : 'skipped' }))]), 69);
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

test('both dashboard and all four maintenance labs must succeed in addition to all 69 protected contexts', () => {
  for (const name of extraLabs) {
    const jobs = fixture();
    assert.throws(() => checkCandidate(sha, jobs.filter(job => job.name !== name)));
    for (const conclusion of ['failure', 'skipped', null]) {
      assert.throws(() => checkCandidate(sha, jobs.map(job => job.name === name ? {...job, conclusion} : job)));
    }
    assert.throws(() => checkCandidate(sha, [...jobs, jobs.find(job => job.name === name)]));
  }
  assert.throws(() => checkCandidate(sha, [...fixture(), {...fixture()[0], name:'unexpected'}]));
});

function live() {
  return {
    '': { full_name: 'salehbinamrat/Hadramout-Radiusnew', default_branch: 'main',
      allow_auto_merge: false, allow_squash_merge: true },
    'collaborators?affiliation=all&per_page=100&page=1': [
      { login: 'salehbinamrat', permissions: { push: true } },
      { login: 'observer', permissions: { push: false } },
    ],
    'branches/main': { protected: true },
    'rulesets/7': { ...structuredClone(proposal), id: 7 },
    'rules/branches/main': structuredClone(proposal.rules).map(rule =>
      ({ ...rule, ruleset_source: 'salehbinamrat/Hadramout-Radiusnew', ruleset_id: 7 })),
  };
}
test('remote verification requires active, applied rules with no bypass on this repository', () => {
  const verify = data => verifyLive(key => data[key]);
  assert.equal(verify(live()).required, 69);
  for (const change of [
    data => { data['branches/main'].protected = false; },
    data => { data['rulesets/7'].enforcement = 'disabled'; },
    data => { delete data['rulesets/7'].bypass_actors; },
    data => { data['rulesets/7'].bypass_actors = [{ actor_id: 1 }]; },
    data => { data['rulesets/7'].conditions.ref_name.include = ['~ALL']; },
    data => { data['rules/branches/main'] = []; },
    data => { data['rules/branches/main'].push({ type: 'pull_request', ruleset_id: 9,
      ruleset_source: 'parent', parameters: { required_approving_review_count: 1 } }); },
    data => { data['rules/branches/main'][0].ruleset_source = 'another/repo'; },
    data => { data['rules/branches/main'].find(r => r.type === 'pull_request').parameters.allowed_merge_methods.push('merge'); },
    data => { data['rules/branches/main'].find(r => r.type === 'pull_request').parameters.required_approving_review_count = 1; },
    data => { data['rules/branches/main'].find(r => r.type === 'pull_request').parameters.require_code_owner_review = true; },
    data => { data['rulesets/7'].rules.find(r => r.type === 'pull_request').parameters.require_last_push_approval = true; },
    data => { data['rulesets/7'].rules.find(r => r.type === 'pull_request').parameters.required_reviewers = [{ reviewer: 1 }]; },
    data => { data['rules/branches/main'] = data['rules/branches/main'].filter(r => r.type !== 'pull_request'); },
    data => { data['rules/branches/main'].find(r => r.type === 'required_status_checks').parameters.required_status_checks.pop(); },
  ]) {
    const data = live();
    change(data);
    assert.throws(() => verify(data));
  }
});

test('a skipped job cannot count as a completed required suite on a main PR', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const required = checkPolicy(proposal);
  const gaps = [];
  for (const file of readdirSync(dir).filter(name => /\.ya?ml$/.test(name))) {
    const yaml = readFileSync(new URL(file, dir), 'utf8');
    const pull = yaml.match(/^  pull_request:\n((?:    .*\n)+)/m)?.[1];
    assert.ok(pull?.includes('branches: [main]'), file);
    if (file === 'sync-readme-changelog.yml') {
      assert.match(pull, /paths:/);
      assert.ok(!required.has('sync-readme'));
      continue;
    }
    assert.doesNotMatch(pull, /paths|types:|branches-ignore/);
    const guard = file === 'check-web.yml' ? 'radiusplus-summary' : 'qualify-' + file.split('.')[0];
    const body = yaml.split('\n  ' + guard + ':\n')[1];
    if (!body?.includes('if: always()') || !required.has(guard)) {
      gaps.push(file);
      continue;
    }
    const jobs = yaml.split('\njobs:\n')[1];
    const names = [...jobs.matchAll(/^  ([\w-]+):$/gm)].map(m => m[1])
      .filter(k => ![guard, 'radiusplus-main', 'publish'].includes(k)).sort();
    assert.deepEqual(body.match(/needs: \[([^\]]+)\]/)[1].split(', ').sort(), names, file);
    if (guard !== 'radiusplus-summary') {
      assert.match(body, /if: always\(\) && \(github.event_name == 'pull_request' \|\| github.event_name == 'merge_group'\)/);
      const keys = JSON.parse(body.match(/keys == \((\[.*?\]) \| sort\)/)[1]);
      assert.deepEqual(keys.sort(), names, file);
      assert.ok(body.includes('all(.[]; .result == "success")'), file);
    }
  }
  assert.deepEqual(gaps, [], 'Missing always-run qualification for required jobs');
});

test('only successful checks from this ordinary PR qualify, even if a dispatch used the same commit', () => {
  const base = '2'.repeat(40);
  const pr = { number: 8, state: 'open', draft: false, auto_merge: null, head: { sha },
    base: { ref: 'main', sha: base, repo: { full_name: 'salehbinamrat/Hadramout-Radiusnew' } } };
  const run = { check_suite_id: 12, event: 'pull_request', head_sha: sha, conclusion: 'success', pull_requests: [pr] };
  function review(change = () => {}) {
    const checks = fixture().map(c => ({ ...c, check_suite: { id: 12 } }));
    const runs = [structuredClone(run), { ...run, event: 'workflow_dispatch', check_suite_id: 13 }];
    change(checks, runs);
    const data = {
      'pulls/8': pr, 'branches/main': { commit: { sha: base } },
      ['actions/runs?event=pull_request&head_sha=' + sha + '&per_page=100']: { total_count: 2, workflow_runs: runs },
      ['commits/' + sha + '/check-runs?filter=latest&per_page=100']: { total_count: checks.length, check_runs: checks },
    };
    return verifyPullRequest(8, key => data[key]);
  }
  assert.equal(review().successfulRequiredChecks, 69);
  assert.equal(review().successfulDashboardChecks, 2);
  assert.equal(review().successfulMaintenanceChecks, 4);
  for (const mutate of [
    checks => { checks[0].check_suite.id = 13; },
    checks => { checks[0].conclusion = 'neutral'; },
    checks => { checks.push({ ...checks[0], name: 'sync-readme', conclusion: 'failure' }); },
    (_, runs) => { runs[0].pull_requests[0].number = 7; },
    (_, runs) => { runs[0].pull_requests[0].base.sha = '3'.repeat(40); },
    (_, runs) => { runs[0].conclusion = 'failure'; },
    (_, runs) => { runs[0].event = 'push'; },
  ]) assert.throws(() => review(mutate));
});

test('GitHub Copilot defaults cannot require an extra review when the minimum is zero', () => {
  const data = live();
  for (const rows of [data['rules/branches/main'], data['rulesets/7'].rules]) {
    const review = rows.find(r => r.type === 'pull_request').parameters;
    review.required_reviewers = [];
    review.require_extra_approval_for_unattributed_changes = true;
  }
  assert.equal(verifyLive(key => data[key]).required, 69);
  const review = data['rules/branches/main'].find(r => r.type === 'pull_request').parameters;
  review.required_approving_review_count = 1;
  assert.throws(() => verifyLive(key => data[key]));
  review.required_approving_review_count = 0;
  review.require_extra_approval_for_unattributed_changes = 'true';
  assert.throws(() => verifyLive(key => data[key]));
});

test('single-owner verification checks repository settings and all pages of collaborator permissions', () => {
  const page = 'collaborators?affiliation=all&per_page=100&page=';
  const verify = data => verifyLive(key => data[key]);
  for (const change of [
    d => { d[''].allow_auto_merge = true; },
    d => { d[''].allow_squash_merge = false; },
    d => { d[''].default_branch = 'other'; },
    d => { d[''].full_name = 'another/repo'; },
    d => { d[page + 1][0].login = 'other'; },
    d => { d[page + 1][1].permissions.push = true; },
    d => { delete d[page + 1][1].permissions; },
    d => { d[page + 1] = []; },
  ]) {
    const data = live();
    change(data);
    assert.throws(() => verify(data));
  }
  const many = live();
  for (let i = 2; i < 100; i++) many[page + 1].push({ login: 'reader' + i, permissions: { push: false } });
  assert.throws(() => verify(many));
  many[page + 2] = [{ login: 'another', permissions: { push: true } }];
  assert.throws(() => verify(many));
  many[page + 2][0].permissions.push = false;
  assert.equal(verify(many).soleWriter, 'salehbinamrat');
});
