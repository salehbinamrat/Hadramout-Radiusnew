import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const pins = JSON.parse(read('docs/qualification/ci-actions.json'));

function inspect(text) {
  const used = new Set();
  for (const line of text.split('\n')) {
    if (!/^\s*(?:-\s+)?uses:/.test(line)) continue;
    const entry = line.match(/^\s*(?:-\s+)?uses:\s+([\w.-]+\/[\w.-]+)@([a-f0-9]{40}) # (v\d+\.\d+\.\d+)$/);
    assert.ok(entry, 'expected a reviewed action pinned by full commit and release');
    const [, action, sha, tag] = entry;
    const pin = pins[action];
    assert.ok(pin && pin.sha === sha && pin.tag === tag, 'unreviewed ref for ' + action);
    assert.equal(pin.url, 'https://github.com/' + action + '/releases/tag/' + tag);
    assert.equal(pin.runner, action === 'subosito/flutter-action' ? 'composite' : 'node24');
    used.add(action);
  }
  return used;
}

test('all workflows and the exported Android project use the reviewed action revisions', () => {
  const dir = '.github/workflows/';
  const used = new Set();
  for (const file of readdirSync(new URL(dir, root)).filter(f => /\.ya?ml$/.test(f))) {
    for (const name of inspect(read(dir + file))) used.add(name);
  }
  const template = inspect(read('backend/src/app/api/admin/download-apk/route.ts'));
  assert.deepEqual(template, new Set(['actions/checkout', 'actions/setup-java',
    'android-actions/setup-android', 'actions/upload-artifact']));
  assert.deepEqual(new Set([...used, ...template]), new Set(Object.keys(pins)));
});

test('reject floating tags, stale annotations and unrelated commits', () => {
  const ref = pins['actions/checkout'];
  for (const bad of ['v4', 'main', ref.sha + ' # v4.0.0', '0'.repeat(40) + ' # ' + ref.tag]) {
    assert.throws(() => inspect('    - uses: actions/checkout@' + bad));
  }
});
