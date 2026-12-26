import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('Phase 5 (Repo Hygiene): root directory contains <= 12 markdown/json files (excluding package.json)', () => {
  const rootDocs = fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((e) => e.isFile() && (e.name.endsWith('.md') || e.name.endsWith('.json')) && e.name !== 'package.json')
    .map((e) => e.name);
  assert.ok(rootDocs.length <= 12, `Too many root doc/json files (${rootDocs.length}): ${rootDocs.join(', ')}`);
});

test('Phase 5 (Archive Integrity): archived reports and mobile guides exist in docs/', () => {
  const archiveDir = path.join(repoRoot, 'docs/archive/root-reports');
  const mobileGuidesDir = path.join(repoRoot, 'docs/mobile-guides');
  assert.ok(fs.existsSync(archiveDir), 'docs/archive/root-reports must exist');
  assert.ok(fs.existsSync(mobileGuidesDir), 'docs/mobile-guides must exist');
  assert.ok(fs.readdirSync(archiveDir).length >= 30, 'Archived historical reports must be preserved');
  assert.ok(fs.readdirSync(mobileGuidesDir).length >= 8, 'Mobile guides must be organized under docs/mobile-guides');
});

test('Phase 5 (Unified Report): V24.0.9 Phases 1-5 report exists', () => {
  const report = path.join(repoRoot, 'docs/V24.0.9-PHASES-1-TO-5-REPORT-AR.md');
  assert.ok(fs.existsSync(report), 'Unified Phases 1-5 report must exist');
  const txt = fs.readFileSync(report, 'utf8');
  assert.match(txt, /المرحلة 1/);
  assert.match(txt, /المرحلة 5/);
});
