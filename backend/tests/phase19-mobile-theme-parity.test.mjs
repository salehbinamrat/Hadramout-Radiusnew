import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MOBILE_DIR = path.join(ROOT, 'mobile');

const LEGACY_BURGUNDY = [
  '800020', '580018', '9F1239', 'C77D91', 'FFF4F6',
  'E49AB3', '805164', 'B97B91', '941538', '7D1030',
  'A91F49', 'B91F3C', '48000E',
];
const LEGACY_RE = new RegExp(`(?:0xFF|#)(?:${LEGACY_BURGUNDY.join('|')})\\b`, 'i');

function walkDartFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '.dart_tool' || entry.name === 'build') continue;
      walkDartFiles(full, out);
    } else if (entry.name.endsWith('.dart')) {
      out.push(full);
    }
  }
  return out;
}

test('Phase 19: zero legacy burgundy/crimson hexes across all Flutter apps and shared_ui', () => {
  const dartFiles = walkDartFiles(MOBILE_DIR);
  assert.ok(dartFiles.length >= 20, 'Expected mobile Dart codebase to be present');
  const offenders = [];
  for (const file of dartFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const match = content.match(LEGACY_RE);
    if (match) {
      offenders.push(`${path.relative(ROOT, file)} (${match[0]})`);
    }
  }
  assert.deepEqual(offenders, [], `Legacy burgundy hexes found: ${offenders.join(', ')}`);
});

test('Phase 19: all 5 Flutter apps enforce Glossy Olive-Turquoise + Crisp White Light Mode with prominent borders', () => {
  const apps = ['admin_app', 'agent_app', 'collector_app', 'technician_app', 'customer_app'];
  for (const app of apps) {
    const themePath = path.join(MOBILE_DIR, app, 'lib', 'core', 'theme', 'app_theme.dart');
    const src = fs.readFileSync(themePath, 'utf8');
    assert.match(src, /0xFF0F6B66/i, `${app} must use Olive-Turquoise primary 0xFF0F6B66`);
    assert.match(src, /0xFFFFFFFF/i, `${app} must use Pure Crisp White 0xFFFFFFFF`);
    assert.match(src, /0xFF6E9A94/i, `${app} must use prominent Light Mode border 0xFF6E9A94`);
    assert.match(src, /0xFFE6F3F0/i, `${app} must use harmonious Light Mode option surface 0xFFE6F3F0`);
    assert.match(src, /0xFF0A2423/i, `${app} must use deep petroleum ink 0xFF0A2423`);
    assert.match(src, /0xFF2D5451/i, `${app} must use muted petroleum ink 0xFF2D5451`);
  }

  const authSrc = fs.readFileSync(path.join(MOBILE_DIR, 'shared_ui', 'lib', 'src', 'hadramout_auth.dart'), 'utf8');
  assert.match(authSrc, /0xFF0F6B66/i, 'hadramout_auth.dart must use primary 0xFF0F6B66');
  assert.match(authSrc, /0xFF3F6B35/i, 'hadramout_auth.dart gradient must include olive 0xFF3F6B35');
  assert.match(authSrc, /0xFF0A4F4B/i, 'hadramout_auth.dart gradient must include deep 0xFF0A4F4B');
});
