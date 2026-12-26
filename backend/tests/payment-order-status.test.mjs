import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/app/api/payment/check-order/route.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
function lookup({ deposit, invoice, limited = false } = {}) {
  const deps = {
    'next/server': { NextResponse: Response },
    '@/server/logger': { logError: assert.fail },
    '@/server/finance/gateway-invoice': { gatewayInvoiceId: async () => invoice ? 'fixture' : null },
    '@/server/middleware/rate-limit': { rateLimit: async () => limited, RateLimitPresets: { relaxed: {} } },
    '@/server/db/client': { prisma: {
      agentDeposit: { findUnique: async () => deposit },
      invoice: { findUnique: async () => invoice },
    } },
  };
  const handlers = {};
  new Function('exports', 'require', outputText)(handlers, name => deps[name]);
  return handlers.GET({ nextUrl: new URL('https://fixture.invalid/?orderId=example') });
}

test('order-only checks return status without a receipt, payment link, customer or balance', async () => {
  const invoice = { invoiceType: 'TOPUP', status: 'PAID', paymentToken: 'fixture', customerName: 'fixture' };
  const deposit = { status: 'PENDING', agent: { name: 'fixture', balance: 42 } };
  const res = await lookup({ invoice });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { success: true, type: 'topup', status: 'settlement' });
  assert.deepEqual(await (await lookup({ deposit })).json(), { success: true, type: 'agent_deposit', status: 'pending' });
  assert.equal((await (await lookup({ deposit: { status: 'EXPIRED' } })).json()).status, 'cancel');
});

test('missing or throttled orders do not issue payment confirmation', async () => {
  assert.equal((await lookup()).status, 404);
  assert.equal((await lookup({ limited: true })).status, 429);
});
