// Read-only. Do not confuse a checked-in ruleset with GitHub enforcement.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const repository = 'salehbinamrat/Hadramout-Radiusnew';
export const proposal = JSON.parse(readFileSync(new URL('../docs/qualification/main-ruleset.json', import.meta.url)));
const actions = 15368;
const conditional = new Set(['publish', 'radiusplus-main', 'sync-readme']);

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
  assert.equal(review.dismiss_stale_reviews_on_push, true);
  assert.equal(review.required_review_thread_resolution, true);
  assert.deepEqual(review.allowed_merge_methods, ['squash']);
  const checks = one(policy.rules, 'required_status_checks');
  assert.equal(checks.strict_required_status_checks_policy, true);
  const contexts = new Set();
  for (const { context, integration_id } of checks.required_status_checks) {
    assert.equal(integration_id, actions);
    assert.ok(context && !conditional.has(context) && !contexts.has(context), 'Invalid check ' + context);
    contexts.add(context);
  }
  assert.ok(contexts.has('radiusplus-summary'));
  return contexts;
}

// Compare the exact candidate to the names emitted by all twelve manual runs.
// This check intentionally rejects missing, failed and skipped required jobs.
export function checkCandidate(sha, runs) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const seen = new Set();
  for (const run of runs) {
    if (run.app.id !== actions || conditional.has(run.name)) continue;
    assert.equal(run.head_sha, sha);
    assert.ok(!seen.has(run.name), 'Ambiguous check ' + run.name);
    assert.equal(run.conclusion, 'success', run.name);
    seen.add(run.name);
  }
  assert.deepEqual(seen, checkPolicy(proposal), 'Missing or unexpected candidate checks');
  return seen.size;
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
    return { repository, branch: 'main', ruleset: id, required: checkPolicy(proposal).size };
  }
  throw new Error('The proposed ruleset is not active on main');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const get = path => JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'repos/' + repository + '/' + path],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  try {
    const sha = process.argv[2];
    if (sha) {
      assert.match(sha, /^[a-f0-9]{40}$/);
      const data = get('commits/' + sha + '/check-runs?filter=latest&per_page=100');
      assert.equal(data.total_count, data.check_runs.length, 'Incomplete check-runs response');
      console.log({ candidate: sha, successfulRequiredChecks: checkCandidate(sha, data.check_runs) });
    }
    console.log(verifyLive(get));
  } catch (error) {
    console.error('HOLD:', error.message);
    process.exitCode = 1;
  }
}
