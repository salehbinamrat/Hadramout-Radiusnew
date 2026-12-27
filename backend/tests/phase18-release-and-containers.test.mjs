import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

test('Phase 18 (Containers): Dockerfile.backend and Dockerfile.frontend are multi-stage, non-root, and include HEALTHCHECK', () => {
  const be = fs.readFileSync(path.join(rootDir, 'deploy/Dockerfile.backend'), 'utf8');
  const fe = fs.readFileSync(path.join(rootDir, 'deploy/Dockerfile.frontend'), 'utf8');

  for (const [name, src, port] of [['Dockerfile.backend', be, '3001'], ['Dockerfile.frontend', fe, '3000']]) {
    assert.match(src, /AS builder/, `${name} must use multi-stage build`);
    assert.match(src, /AS runner/, `${name} must define runner stage`);
    assert.match(src, /USER node/, `${name} must run as non-root USER node`);
    assert.match(src, new RegExp(`EXPOSE ${port}`), `${name} must expose port ${port}`);
    assert.match(src, /HEALTHCHECK /, `${name} must define HEALTHCHECK`);
  }
  assert.match(be, /freeradius-utils/, 'Dockerfile.backend must install freeradius-utils for radclient CoA');
});

test('Phase 18 (Compose & Release Guide): docker-compose.prod.yml enforces healthchecks without hardcoded secrets and release guide exists', () => {
  const compose = fs.readFileSync(path.join(rootDir, 'deploy/docker-compose.prod.yml'), 'utf8');
  assert.match(compose, /condition:\s*service_healthy/);
  assert.match(compose, /DB_PASSWORD:\?/);
  assert.match(compose, /DB_ROOT_PASSWORD:\?/);
  assert.match(compose, /127\.0\.0\.1:3001:3001/);

  const guide = fs.readFileSync(path.join(rootDir, 'docs/PRODUCTION-RELEASE-AND-ROLLBACK-GUIDE-AR.md'), 'utf8');
  assert.match(guide, /Rollback|الاسترجاع/);
  assert.match(guide, /\/api\/health/);
});

test('Docker builds include the workspace compiler and the standalone icon and wrapper inputs', () => {
  const server = fs.readFileSync(path.join(rootDir, 'deploy/Dockerfile.backend'), 'utf8');
  const web = fs.readFileSync(path.join(rootDir, 'deploy/Dockerfile.frontend'), 'utf8');
  assert.match(web, /pnpm install .*--filter @salfanet\/shared-types/);
  for (const asset of ['pwa/apple-touch-icon.png', 'pwa/icon-192.png', 'pwa/icon-512.png', 'android-template/gradle-wrapper.jar']) {
    const file = 'frontend/public/' + asset;
    assert.ok(fs.statSync(path.join(rootDir, file)).size > 0);
    assert.ok(server.split('\n').some(line => line.startsWith('COPY ') && line.split(' ').includes(file)), file);
  }
  for (const recipe of [server, web]) {
    assert.match(recipe, /randomBytes\(32\)/);
    assert.doesNotMatch(recipe, /^(?:ENV|ARG) NEXTAUTH_SECRET/m);
  }
});
