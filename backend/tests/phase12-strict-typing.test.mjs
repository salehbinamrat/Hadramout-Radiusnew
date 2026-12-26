import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

const ANY_PATTERN = /:\s*any\b|\bas\s+any\b|<any>|Array<any>/g;

const PHASE12_FILES = [
  'backend/src/server/services/notifications/telegram-bot.service.ts',
  'backend/src/app/api/whatsapp/broadcast/route.ts',
  'backend/src/app/api/network/auto-connect/route.ts',
  'backend/src/server/services/mikrotik/active-sessions.service.ts',
  'backend/src/server/services/pppoe.service.ts',
];

test('Phase 12: zero explicit any types across all 5 high-volume backend service/route files and no stray BOM', () => {
  for (const relPath of PHASE12_FILES) {
    const absPath = path.join(rootDir, relPath);
    const content = fs.readFileSync(absPath, 'utf8');
    const matches = content.match(ANY_PATTERN) || [];
    assert.equal(
      matches.length,
      0,
      `Expected 0 explicit any usages in ${relPath}, found ${matches.length}: ${matches.join(', ')}`
    );
    assert.equal(
      content.startsWith('\uFEFF'),
      false,
      `Expected no stray UTF-8 BOM in ${relPath}`
    );
  }
});
