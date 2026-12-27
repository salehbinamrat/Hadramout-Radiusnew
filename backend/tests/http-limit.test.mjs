import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

test('the boolean rateLimit result cannot become a route handler response', () => {
  const api = new URL('../src/app/api/', import.meta.url);
  let corrected = 0;
  for (const path of readdirSync(api, { recursive: true }).filter(p => p.endsWith('route.ts'))) {
    const text = readFileSync(new URL(path, api), 'utf8');
    for (const [, variable] of text.matchAll(/const (\w+)\s*=\s*await rateLimit\(/g)) {
      assert.doesNotMatch(text, new RegExp('return\\s+' + variable + '\\s*(?:;|$)', 'm'), path);
      if (['limited','rl'].includes(variable) && /status:\s*429/.test(text)) corrected++;
    }
  }
  assert.ok(corrected >= 17, 'missing throttling coverage');
});
