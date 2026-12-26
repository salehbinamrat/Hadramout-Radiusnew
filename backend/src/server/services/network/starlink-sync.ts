/**
 * Phase 33 — Starlink Automated Sync Service
 *
 * Supports:
 * 1. Official Starlink Enterprise Billing API v2 (https://starlink.com/api/public/v2):
 *    - GET /public/v2/billing/balance
 *    - GET /public/v2/billing/invoices
 * 2. Encrypted 15-day refreshable session token storage (inspired by Eitol/starlink-client
 *    and DaveyHert/dishylink) using secret-vault AES-256-GCM encryption.
 *    NEVER stores Starlink passwords or credit card numbers.
 */

import {
  decryptSecretSafe,
  encryptSecretIfConfigured,
} from '@/server/crypto/secret-vault';
import {
  computeBillingStatus,
  type StarlinkBillingStatus,
} from '@/lib/network/starlink-profile-parser';

export const STARLINK_SESSION_TTL_DAYS = 15;
const DEFAULT_ENTERPRISE_API_BASE = 'https://starlink.com/api/public/v2';
const DEFAULT_ENTERPRISE_TOKEN_URL = 'https://starlink.com/api/auth/connect/token';

export interface EnterpriseBillingSyncResult {
  balanceDue: number;
  currency: string;
  currencySymbol: string;
  dueDate: string | null;
  billingStatus: StarlinkBillingStatus;
  invoiceCount: number;
}

function currencySymbolFor(code: string): string {
  switch (code.toUpperCase()) {
    case 'USD':
      return 'US$';
    case 'PHP':
      return '₱';
    case 'EUR':
      return '€';
    case 'GBP':
      return '£';
    default:
      return `${code.toUpperCase()} `;
  }
}

export function sealStarlinkToken(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    throw new Error('الرمز فارغ ولا يمكن تشفيره.');
  }
  const stored = encryptSecretIfConfigured(trimmed);
  if (!stored) throw new Error('تعذّر حفظ رمز ستارلينك.');
  return stored;
}

export function unsealStarlinkToken(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const decrypted = decryptSecretSafe(stored);
  return decrypted && decrypted.trim().length > 0 ? decrypted.trim() : null;
}

export function computeSessionExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + STARLINK_SESSION_TTL_DAYS * 24 * 3600 * 1000);
}

export function extractUsageAndPlan(rawText: string): {
  monthlyUsageGb: number | null;
  servicePlan: string | null;
} {
  if (!rawText) return { monthlyUsageGb: null, servicePlan: null };

  let monthlyUsageGb: number | null = null;
  const gbMatch = rawText.match(/\b([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*GB\b/i);
  if (gbMatch?.[1]) {
    const val = Number(gbMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 0 && val <= 1000000) {
      monthlyUsageGb = Math.round(val * 100) / 100;
    }
  } else {
    const tbMatch = rawText.match(/\b([0-9]+(?:\.[0-9]{1,2})?)\s*TB\b/i);
    if (tbMatch?.[1]) {
      const val = Number(tbMatch[1]) * 1024;
      if (Number.isFinite(val) && val >= 0 && val <= 1000000) {
        monthlyUsageGb = Math.round(val * 100) / 100;
      }
    }
  }

  let servicePlan: string | null = null;
  const planMatch = rawText.match(
    /\b(Residential(?:\s+Lite)?|Roam(?:\s+Unlimited|\s+50GB)?|Mobile\s+Regional|Priority\s+\d+(?:GB|TB)|Mobile\s+Priority\s+\d+(?:GB|TB)|Standard|Business)\b/i
  );
  if (planMatch?.[1]) {
    servicePlan = planMatch[1].trim();
  }

  return { monthlyUsageGb, servicePlan };
}

function assertHttpsUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:') {
    throw new Error('يجب أن يستخدم Starlink Enterprise API بروتوكول HTTPS فقط.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Fetches live account balance and latest invoices from official Starlink Enterprise Billing API v2.
 */
export async function fetchStarlinkEnterpriseBilling(params: {
  clientId: string;
  clientSecret: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
}): Promise<EnterpriseBillingSyncResult> {
  const baseUrl = assertHttpsUrl(
    params.apiBaseUrl || process.env.STARLINK_ENTERPRISE_API_BASE || DEFAULT_ENTERPRISE_API_BASE
  );
  const tokenUrl = assertHttpsUrl(
    params.tokenUrl || process.env.STARLINK_ENTERPRISE_TOKEN_URL || DEFAULT_ENTERPRISE_TOKEN_URL
  );
  const timeoutMs = params.timeoutMs ?? 12000;

  // 1. OAuth2 Client Credentials token exchange
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: params.clientId,
    client_secret: params.clientSecret,
  });

  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!tokenRes.ok) {
    throw new Error(`فشل توثيق Starlink Enterprise API (HTTP ${tokenRes.status}).`);
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  const accessToken = tokenJson.access_token;
  if (!accessToken) {
    throw new Error('لم يُرجع خادم Starlink رمز وصول صالح.');
  }

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };

  // 2. GET /public/v2/billing/balance and /public/v2/billing/invoices in parallel
  const [balanceRes, invoicesRes] = await Promise.all([
    fetch(`${baseUrl}/billing/balance`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    }),
    fetch(`${baseUrl}/billing/invoices?limit=5`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    }),
  ]);

  if (!balanceRes.ok) {
    throw new Error(`تعذّر قراءة الرصيد من Starlink Billing API (HTTP ${balanceRes.status}).`);
  }

  const balancePayload = (await balanceRes.json()) as {
    content?: {
      currencyBalances?: Array<{ currencyCode?: string; balance?: number; dueAmount?: number }>;
    };
  };
  const firstBalance = balancePayload?.content?.currencyBalances?.[0];
  let currency = (firstBalance?.currencyCode || 'USD').toUpperCase();
  let balanceDue = Number(firstBalance?.dueAmount ?? firstBalance?.balance ?? 0);
  if (!Number.isFinite(balanceDue)) balanceDue = 0;

  let dueDate: string | null = null;
  let invoiceCount = 0;

  if (invoicesRes.ok) {
    const invPayload = (await invoicesRes.json()) as {
      content?: {
        results?: Array<{
          dueAmount?: number;
          amount?: number;
          currencyCode?: string;
          dueDate?: string | null;
        }>;
      };
    };
    const results = invPayload?.content?.results ?? [];
    invoiceCount = results.length;
    const openInvoice = results.find((inv) => Number(inv.dueAmount ?? 0) > 0) ?? results[0];
    if (openInvoice) {
      if (openInvoice.dueDate) dueDate = openInvoice.dueDate;
      if (openInvoice.currencyCode) currency = openInvoice.currencyCode.toUpperCase();
      if (balanceDue === 0 && Number(openInvoice.dueAmount ?? 0) > 0) {
        balanceDue = Number(openInvoice.dueAmount);
      }
    }
  }

  const billingStatus = computeBillingStatus({
    balanceDue,
    dueDate,
  });

  return {
    balanceDue: Math.round(balanceDue * 100) / 100,
    currency,
    currencySymbol: currencySymbolFor(currency),
    dueDate,
    billingStatus,
    invoiceCount,
  };
}
