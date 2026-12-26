import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

test('Phase 13 (Web Design System): globals.css enforces Glossy Olive-Turquoise + Pure Crisp White Light Mode with prominent borders & option harmony', () => {
  const gcss = fs.readFileSync(path.join(rootDir, 'frontend/src/app/globals.css'), 'utf8');
  const lower = gcss.toLowerCase();

  // Zero conflicting legacy burgundy/crimson hex codes
  for (const legacyHex of ['#941538', '#7d1030', '#a91f49', '#800020', '#9f1239', '#c77d91', '#e49ab3']) {
    assert.equal(lower.includes(legacyHex), false, `Legacy burgundy color ${legacyHex} must be removed from globals.css`);
  }

  // Glossy Olive-Turquoise & Pure White Light Mode tokens present
  for (const token of ['#0f6b66', '#6e9a94', '#5b8a84', '#e6f3f0', '#cee8e3', '#0a2423', '--brand-glossy', '--hr-option-bg']) {
    assert.equal(lower.includes(token), true, `Expected Light Mode Olive-Turquoise token ${token} in globals.css`);
  }
});

test('Phase 13 (Mobile Design System): shared_ui exports unified HadramoutTheme & HadramoutColors matching Light Mode tokens', () => {
  const themePath = path.join(rootDir, 'mobile/shared_ui/lib/src/hadramout_theme.dart');
  const barrelPath = path.join(rootDir, 'mobile/shared_ui/lib/salfanet_shared_ui.dart');
  const themeSrc = fs.readFileSync(themePath, 'utf8');
  const barrelSrc = fs.readFileSync(barrelPath, 'utf8');

  assert.match(themeSrc, /abstract final class HadramoutColors/);
  assert.match(themeSrc, /0xFF0F6B66/);
  assert.match(themeSrc, /0xFF6E9A94/);
  assert.match(themeSrc, /0xFFE6F3F0/);
  assert.match(themeSrc, /static ThemeData light\(/);
  assert.match(barrelSrc, /export 'src\/hadramout_theme\.dart';/);
});
