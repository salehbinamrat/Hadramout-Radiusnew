import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

const ANY_PATTERN = /:\s*any\b|\bas\s+any\b|<any>|Array<any>/g;
const CONSOLE_PATTERN = /\bconsole\.(error|warn)\b/g;

const PHASE15_FILES = [
  'backend/src/server/services/mikrotik/ppp-secret.service.ts',
  'backend/src/server/services/mikrotik/arp-hotspot.service.ts',
  'backend/src/server/services/notifications/email.service.ts',
  'backend/src/server/cron/invoice-jobs.ts',
  'backend/src/lib/olt/vendors/raisecom.ts',
];

test('Phase 15 (Logger): backend/src/server/logger.ts exports logWarn and logError backed by pino', () => {
  const loggerSrc = fs.readFileSync(path.join(rootDir, 'backend/src/server/logger.ts'), 'utf8');
  assert.match(loggerSrc, /export function logWarn/);
  assert.match(loggerSrc, /export function logError/);
});

test('Phase 15 (Strict Typing & Pino Error Migration): zero explicit any and zero console.error/warn across all 5 core backend services', () => {
  for (const rel of PHASE15_FILES) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const anyHits = src.match(ANY_PATTERN) || [];
    const conHits = src.match(CONSOLE_PATTERN) || [];
    assert.equal(anyHits.length, 0, `Expected 0 explicit any in ${rel}, found ${anyHits.length}`);
    assert.equal(conHits.length, 0, `Expected 0 console.error/warn in ${rel}, found ${conHits.length}`);
  }
});
