import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const backendSrc = path.join(repoRoot, 'backend/src');
const mobileDir = path.join(repoRoot, 'mobile');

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

test('Phase 1 (CWE-338 / NIST SP 800-90A): zero Math.random() calls in backend/src', () => {
  const hits = [];
  for (const file of walkFiles(backendSrc, ['.ts', '.tsx', '.js'])) {
    const content = fs.readFileSync(file, 'utf8');
    if (content.includes('Math.random')) {
      hits.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(hits, [], `Unexpected Math.random() usages found: ${hits.join(', ')}`);
});

test('Phase 1 (CWE-338): secure-random.ts uses node:crypto CSPRNG primitives', () => {
  const srPath = path.join(backendSrc, 'server/crypto/secure-random.ts');
  assert.ok(fs.existsSync(srPath), 'secure-random.ts must exist');
  const content = fs.readFileSync(srPath, 'utf8');
  assert.match(content, /from ['"]node:crypto['"]/);
  assert.match(content, /\brandomBytes\b/);
  assert.match(content, /\brandomInt\b/);
  assert.match(content, /\brandomUUID\b/);
});

test('Phase 1 (CWE-89 / OWASP ASVS V5.3.4): zero $queryRawUnsafe or $executeRawUnsafe in backend/src', () => {
  const hits = [];
  for (const file of walkFiles(backendSrc, ['.ts', '.tsx', '.js'])) {
    const content = fs.readFileSync(file, 'utf8');
    if (content.includes('$queryRawUnsafe') || content.includes('$executeRawUnsafe')) {
      hits.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(hits, [], `RawUnsafe Prisma queries found: ${hits.join(', ')}`);

  const retention = fs.readFileSync(path.join(backendSrc, 'server/services/radius/radacct-retention.ts'), 'utf8');
  assert.match(retention, /db\.\$queryRaw</);

  const stale = fs.readFileSync(path.join(backendSrc, 'server/services/radius/stale-sessions.ts'), 'utf8');
  assert.doesNotMatch(stale, /\$(?:query|execute)Raw/);
  assert.match(stale, /return reconcileStaleSessions\(prisma,/);
  const reconcile = fs.readFileSync(path.join(backendSrc, 'server/services/radius/pppoe-session-sync.ts'), 'utf8');
  assert.doesNotMatch(reconcile, /\$executeRaw/);
  // Epoch changes invalidate the NAS. A link loss only invalidates reads
  // started earlier. Both boundaries are pinned before and inside the write.
  assert.equal((reconcile.match(/MAX\(IF\(kind='epoch',read_at,NULL\)\) AS cutoff/g) || []).length, 2);
  assert.equal((reconcile.match(/MAX\(IF\(kind='link-down',read_at,NULL\)\) AS down/g) || []).length, 2);
  assert.equal((reconcile.match(/WHERE router_id=\$\{router\.id\} AND kind IN \('epoch','link-down'\)/g) || []).length,2);
  assert.match(reconcile,/down && down >= observed/);
  assert.match(reconcile,/row\.receivedAt <= cutoff/);
  assert.match(reconcile, /tx\.radacct\.updateMany\([\s\S]*?acctstoptime: null,\s*OR: group,/);
  assert.match(reconcile, /receivedAt: true/);
});

test('Phase 1 (CWE-78 / OWASP ASVS V5.2.4): VPN peer routes use argv-only execFile without shell', () => {
  for (const rel of [
    'backend/src/app/api/network/vps-wg-peer/route.ts',
    'backend/src/app/api/network/vps-l2tp-peer/route.ts',
  ]) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /shell:\s*['"]\/bin\/bash['"]/, `${rel} must not invoke /bin/bash`);
    assert.doesNotMatch(content, /(?<!\.)\bexec\s*\(/, `${rel} must not call child_process.exec`);
    assert.doesNotMatch(content, /wg addpeer/, `${rel} must use valid 'wg set' subcommand`);
    assert.match(content, /\bexecFile\b/, `${rel} must use execFile`);
  }

  const wg = fs.readFileSync(path.join(repoRoot, 'backend/src/app/api/network/vps-wg-peer/route.ts'), 'utf8');
  assert.match(wg, /\^\[a-zA-Z0-9_-\]\{1,15\}\$/, 'WG_IFACE must be strictly validated');
});

test('Phase 1 (CWE-295 / OWASP ASVS V9.1.2): no unconditional rejectUnauthorized: false in backend/src', () => {
  const waStatus = fs.readFileSync(
    path.join(backendSrc, 'app/api/whatsapp/providers/[id]/status/route.ts'),
    'utf8'
  );
  assert.doesNotMatch(waStatus, /rejectUnauthorized:\s*false/);
  assert.match(waStatus, /minVersion:\s*['"]TLSv1\.2['"]/);

  const mtClient = fs.readFileSync(
    path.join(backendSrc, 'server/services/mikrotik/client.ts'),
    'utf8'
  );
  assert.doesNotMatch(mtClient, /rejectUnauthorized:\s*false/);
  assert.match(mtClient, /tlsCaCert/);
  assert.match(mtClient, /MIKROTIK_TLS_STRICT/);
  assert.match(mtClient, /minVersion:\s*['"]TLSv1\.2['"]/);
});

test('Phase 1 (OWASP MASVS): mobile apps use encryptedSharedPreferences via FlutterSecureStorage', () => {
  const plainPrefs = [];
  for (const file of walkFiles(mobileDir, ['.dart'])) {
    const content = fs.readFileSync(file, 'utf8');
    if (/\bSharedPreferences\b/.test(content)) {
      plainPrefs.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(plainPrefs, [], `Plain SharedPreferences found in mobile apps: ${plainPrefs.join(', ')}`);
});
