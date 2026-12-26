import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');

test('Phase 14 (Centralized Zod Validation): request-validator.ts and api-schemas.ts exist with constant-time secret comparison', () => {
  const validatorSrc = fs.readFileSync(
    path.join(rootDir, 'backend/src/server/validation/request-validator.ts'),
    'utf8'
  );
  const schemasSrc = fs.readFileSync(
    path.join(rootDir, 'backend/src/server/validation/api-schemas.ts'),
    'utf8'
  );

  assert.match(validatorSrc, /export async function parseJsonBody/);
  assert.match(validatorSrc, /crypto\.timingSafeEqual/);
  assert.match(schemasSrc, /export const firstInvoicePreviewSchema/);
  assert.match(schemasSrc, /export const whatsappBroadcastSchema/);
  assert.match(schemasSrc, /export const networkAutoConnectSchema/);
  assert.match(schemasSrc, /export const vpnClientCreateSchema/);
});

test('Phase 14 (Route Hardening): 4 JSON mutation routes use parseJsonBody and agent/record-sales uses timingSafeSecretEqual without BOM', () => {
  const zodRoutes = [
    'backend/src/app/api/billing/first-invoice-preview/route.ts',
    'backend/src/app/api/whatsapp/broadcast/route.ts',
    'backend/src/app/api/network/auto-connect/route.ts',
    'backend/src/app/api/network/vpn-client/route.ts',
  ];

  for (const rel of zodRoutes) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.match(src, /parseJsonBody\(/, `Expected parseJsonBody in ${rel}`);
  }

  const salesSrc = fs.readFileSync(
    path.join(rootDir, 'backend/src/app/api/agent/record-sales/route.ts'),
    'utf8'
  );
  assert.equal(salesSrc.startsWith('\uFEFF'), false, 'Expected no stray BOM in agent/record-sales/route.ts');
  assert.match(salesSrc, /timingSafeSecretEqual\(/);
});
