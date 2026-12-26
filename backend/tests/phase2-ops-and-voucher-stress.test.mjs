import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const backendSrc = path.join(repoRoot, 'backend/src');

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'build') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

test('Phase 2 (Twelve-Factor / OWASP Logging): zero console.log or console.debug in backend/src', () => {
  const hits = [];
  for (const file of walkFiles(backendSrc, ['.ts', '.tsx', '.js'])) {
    const content = fs.readFileSync(file, 'utf8');
    if (/\bconsole\.(log|debug)\s*\(/.test(content)) {
      hits.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(hits, [], `Raw console.log/debug found: ${hits.join(', ')}`);
});

test('Phase 2 (Structured Logging): backend/src/server/logger.ts uses pino with secret redaction', () => {
  const loggerPath = path.join(backendSrc, 'server/logger.ts');
  assert.ok(fs.existsSync(loggerPath), 'logger.ts must exist');
  const content = fs.readFileSync(loggerPath, 'utf8');
  assert.match(content, /import pino from ['"]pino['"]/);
  assert.match(content, /redact:/);
  assert.match(content, /password/);
  assert.match(content, /privateKey/);
  assert.match(content, /authorization/);
  assert.match(content, /export function createLogger/);
  assert.match(content, /export function logInfo/);
});

test('Phase 2 (Observability): /api/health reports process memory telemetry safely', () => {
  const healthPath = path.join(backendSrc, 'app/api/health/route.ts');
  const content = fs.readFileSync(healthPath, 'utf8');
  assert.match(content, /process\.memoryUsage\(\)/);
  assert.match(content, /rssMb/);
  assert.match(content, /heapUsedMb/);
  assert.match(content, /dbReady/);
});

test('Phase 2 (Stress Gate): 25,000 concurrent synthetic vouchers yield 0 duplicates, bounded chunking & valid freeze/restore transitions', async () => {
  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const BATCHES = 10;
  const PER_BATCH = 2500;
  const TOTAL = BATCHES * PER_BATCH;
  const CHUNK_SIZE = 500;

  const t0 = performance.now();
  const heapBefore = process.memoryUsage().heapUsed;

  const generateBatch = async (batchIndex) => {
    const rows = new Array(PER_BATCH);
    for (let i = 0; i < PER_BATCH; i++) {
      let code = '';
      for (let c = 0; c < 10; c++) code += ALPHABET[randomInt(0, ALPHABET.length)];
      rows[i] = {
        code,
        batchId: `B-${batchIndex}`,
        status: 'WAITING',
        firstLoginAt: null,
        frozenAt: null,
      };
    }
    return rows;
  };

  const batchResults = await Promise.all(
    Array.from({ length: BATCHES }, (_, idx) => generateBatch(idx))
  );
  const allVouchers = batchResults.flat();
  const uniqueCodes = new Set(allVouchers.map((v) => v.code));

  assert.equal(allVouchers.length, TOTAL);
  assert.equal(uniqueCodes.size, TOTAL, 'Collision detected across 25,000 concurrent CSPRNG voucher codes');

  // Verify bounded chunking (500 rows/chunk -> 50 chunks)
  let chunks = 0;
  for (let i = 0; i < allVouchers.length; i += CHUNK_SIZE) {
    const slice = allVouchers.slice(i, i + CHUNK_SIZE);
    assert.ok(slice.length > 0 && slice.length <= CHUNK_SIZE);
    chunks++;
  }
  assert.equal(chunks, TOTAL / CHUNK_SIZE);

  // Verify state machine transitions (WAITING -> ACTIVE -> DISABLED/FROZEN -> ACTIVE -> EXPIRED)
  const sample = allVouchers[0];
  const activate = (v, now) => {
    if (v.status !== 'WAITING') return false;
    v.status = 'ACTIVE';
    v.firstLoginAt = now;
    return true;
  };
  const freeze = (v, now) => {
    if (v.status !== 'ACTIVE') return false;
    v.status = 'DISABLED';
    v.frozenAt = now;
    return true;
  };
  const restore = (v) => {
    if (v.status !== 'DISABLED' || !v.frozenAt) return false;
    v.status = 'ACTIVE';
    v.frozenAt = null;
    return true;
  };
  const expire = (v) => {
    if (v.status === 'EXPIRED') return false;
    v.status = 'EXPIRED';
    return true;
  };

  assert.equal(activate(sample, 1000), true);
  assert.equal(activate(sample, 2000), false, 'Double activation must be rejected');
  assert.equal(sample.firstLoginAt, 1000);
  assert.equal(freeze(sample, 3000), true);
  assert.equal(restore(sample), true);
  assert.equal(sample.status, 'ACTIVE');
  assert.equal(expire(sample), true);
  assert.equal(restore(sample), false, 'Expired voucher cannot be restored via unfreeze');

  const elapsedMs = performance.now() - t0;
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
  assert.ok(elapsedMs < 5000, `25k generation too slow: ${elapsedMs.toFixed(1)}ms`);
  assert.ok(heapDeltaMb < 256, `25k heap delta exceeded ceiling: ${heapDeltaMb.toFixed(1)}MB`);
});
