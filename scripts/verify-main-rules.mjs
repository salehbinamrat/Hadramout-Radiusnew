// Read-only. Do not confuse a checked-in ruleset with GitHub enforcement.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const repository = 'salehbinamrat/Hadramout-Radiusnew';
export const proposal = JSON.parse(readFileSync(new URL('../docs/qualification/main-ruleset.json', import.meta.url)));
const actions = 15368;
const conditional = new Set(['publish', 'radiusplus-main', 'sync-readme']);
// phase5a gates its required summary on both signed update labs. Require
// explicit evidence for them too, independently of the live branch policy.
const dashboardLabs = ['Debian 12 signed dashboard', 'Debian 13 signed dashboard'];
// The protected canonical summary now also depends on both two-OS matrices.
const maintenanceLabs = ['exact-baseline', 'signed-maintenance-worker']
  .flatMap(name => ['bookworm','trixie'].map(os => name + ' (' + os + ')'));

function one(rules, type) {
  const matches = rules.filter(rule => rule.type === type);
  assert.equal(matches.length, 1, 'Expected one ' + type + ' rule');
  return matches[0].parameters;
}

export function checkPolicy(policy) {
  assert.equal(policy.target, 'branch');
  assert.equal(policy.enforcement, 'active');
  assert.deepEqual(policy.conditions.ref_name, { include: ['refs/heads/main'], exclude: [] });
  assert.deepEqual(policy.bypass_actors, [], 'Cannot verify an empty bypass list');
  for (const type of ['deletion', 'non_fast_forward', 'required_linear_history']) one(policy.rules, type);
  const review = one(policy.rules, 'pull_request');
  // A sole maintainer cannot approve their own PR. Still require a PR, all
  // checks, resolved feedback and squash. No admin or application bypass.
  assert.equal(review.required_approving_review_count, 0);
  assert.equal(review.require_code_owner_review, false);
  assert.equal(review.require_last_push_approval, false);
  assert.ok(!review.required_reviewers?.length);
  // GitHub defaults this Copilot setting to true. The REST schema applies
  // it only with a nonzero approval count, which the assertion above rejects.
  if (review.require_extra_approval_for_unattributed_changes !== undefined)
    assert.equal(typeof review.require_extra_approval_for_unattributed_changes, 'boolean');
  assert.equal(review.dismiss_stale_reviews_on_push, true);
  assert.equal(review.required_review_thread_resolution, true);
  assert.deepEqual(review.allowed_merge_methods, ['squash']);
  const checks = one(policy.rules, 'required_status_checks');
  assert.equal(checks.strict_required_status_checks_policy, true);
  assert.ok(!checks.do_not_enforce_on_create);
  const contexts = new Set();
  for (const { context, integration_id } of checks.required_status_checks) {
    assert.equal(integration_id, actions);
    assert.ok(context && !conditional.has(context) && !contexts.has(context), 'Invalid check ' + context);
    contexts.add(context);
  }
  assert.ok(contexts.has('radiusplus-summary'));
  assert.equal(contexts.size, 69);
  return contexts;
}

// Check only the suites associated with this PR and head revision.
// This check intentionally rejects missing, failed and skipped required jobs.
export function checkCandidate(sha, runs) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const seen = new Set();
  for (const run of runs) {
    if (run.app.id !== actions) continue;
    if (run.name === 'publish' || run.name === 'radiusplus-main') {
      assert.equal(run.conclusion, 'skipped', run.name);
      continue;
    }
    if (run.name === 'sync-readme') {
      assert.equal(run.conclusion, 'success', run.name);
      continue;
    }
    assert.equal(run.head_sha, sha);
    assert.ok(!seen.has(run.name), 'Ambiguous check ' + run.name);
    assert.equal(run.conclusion, 'success', run.name);
    seen.add(run.name);
  }
  const required = checkPolicy(proposal);
  assert.deepEqual(seen, new Set([...required, ...dashboardLabs, ...maintenanceLabs]), 'Missing or unexpected candidate checks');
  return required.size;
}

// A dispatch on the same SHA must never stand in for an ordinary review run.
export function verifyPullRequest(number, get) {
  assert.match(String(number), /^[1-9][0-9]*$/);
  const route = 'pulls/' + number;
  const pr = get(route);
  const sha = pr.head.sha;
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(pr.state, 'open');
  assert.equal(pr.draft, false);
  assert.equal(pr.auto_merge, null);
  assert.equal(pr.base.repo.full_name, repository);
  assert.equal(pr.base.ref, 'main');
  assert.equal(get('branches/main').commit.sha, pr.base.sha);
  const data = get('actions/runs?event=pull_request&head_sha=' + sha + '&per_page=100');
  assert.equal(data.total_count, data.workflow_runs.length, 'Incomplete review run list');
  const suites = new Set();
  for (const run of data.workflow_runs) {
    if (run.event !== 'pull_request' || run.head_sha !== sha) continue;
    if (!run.pull_requests.some(p => p.number === Number(number) && p.base.ref === 'main' &&
        p.base.sha === pr.base.sha && p.head.sha === sha)) continue;
    assert.equal(run.conclusion, 'success', run.path);
    assert.ok(Number.isSafeInteger(run.check_suite_id));
    suites.add(run.check_suite_id);
  }
  const checks = get('commits/' + sha + '/check-runs?filter=latest&per_page=100');
  assert.equal(checks.total_count, checks.check_runs.length, 'Incomplete check-runs response');
  const review = checks.check_runs.filter(c => suites.has(c.check_suite.id));
  const count = checkCandidate(sha, review);
  const current = get(route);
  assert.equal(current.head.sha, sha, 'PR head changed');
  assert.equal(current.base.sha, pr.base.sha, 'PR base changed');
  assert.equal(current.state, 'open');
  assert.equal(current.draft, false);
  assert.equal(current.auto_merge, null);
  return { number: Number(number), candidate: sha, successfulRequiredChecks: count,
    successfulDashboardChecks: dashboardLabs.length, successfulMaintenanceChecks: maintenanceLabs.length };
}

// Zero independent approvals only fits this repository while its owner
// remains the only writer. Reject incomplete evidence without changing rules.
function verifySingleOwner(get) {
  const repo = get('');
  assert.equal(repo.full_name, repository);
  assert.equal(repo.default_branch, 'main');
  assert.equal(repo.allow_squash_merge, true);
  assert.equal(repo.allow_auto_merge, false);
  const seen = new Set();
  const writers = [];
  for (let page = 1; ; page++) {
    const users = get('collaborators?affiliation=all&per_page=100&page=' + page);
    assert.ok(Array.isArray(users) && users.length <= 100, 'Incomplete collaborators response');
    for (const account of users) {
      assert.ok(typeof account.login === 'string' && account.login && !seen.has(account.login));
      seen.add(account.login);
      assert.equal(typeof account.permissions?.push, 'boolean', 'Cannot confirm write permissions');
      if (account.permissions.push) writers.push(account.login);
    }
    if (users.length < 100) break;
  }
  assert.deepEqual(writers, [repository.split('/')[0]], 'Review the single-owner policy and current writers');
  return writers[0];
}

export function verifyLive(get) {
  const branch = get('branches/main');
  assert.equal(branch.protected, true, 'main is unprotected');
  const effective = get('rules/branches/main');
  // GitHub combines overlapping rulesets. A second approval rule may still
  // require another reviewer even when the repository policy requires zero.
  assert.equal(effective.filter(r => r.type === 'pull_request').length, 1,
    'Review missing or overlapping pull request rules on main');
  const ids = new Set(effective.filter(r => r.ruleset_source === repository).map(r => r.ruleset_id));
  for (const id of ids) {
    assert.ok(Number.isSafeInteger(id) && id > 0);
    const policy = get('rulesets/' + id);
    if (policy.name !== proposal.name) continue;
    assert.equal(policy.id, id);
    assert.deepEqual(checkPolicy(policy), checkPolicy(proposal));
    const applied = effective.filter(r => r.ruleset_source === repository && r.ruleset_id === id);
    assert.deepEqual(checkPolicy({ ...policy, rules: applied }), checkPolicy(proposal));
    return { repository, branch: 'main', ruleset: id, soleWriter: verifySingleOwner(get), required: checkPolicy(proposal).size };
  }
  throw new Error('The proposed ruleset is not active on main');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const get = path => JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'repos/' + repository + (path ? '/' + path : '')],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  try {
    const args = process.argv.slice(2);
    if (args.length) {
      assert.ok(args[0] === '--pr' && (args.length === 2 || (args.length === 3 && args[2] === '--checks-only')),
        'Usage: node scripts/verify-main-rules.mjs [--pr NUMBER [--checks-only]]');
      console.log(verifyPullRequest(args[1], get));
    }
    if (args[2] !== '--checks-only') console.log(verifyLive(get));
  } catch (error) {
    console.error('HOLD:', error.message);
    process.exitCode = 1;
  }
}
