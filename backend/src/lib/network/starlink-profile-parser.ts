/**
 * Phase 32 — Starlink Account Profile Parser & Billing Status Helper
 *
 * Mirrors the simple "Starlink Cash" workflow:
 * - Add a profile with only Name (+ optional Phone; if empty, auto-captured from Starlink account).
 * - Sync by logging into starlink.com directly (Web popup/bookmarklet/paste or Mobile WebView)
 *   without ever storing Starlink passwords or credit card numbers.
 * - Extracts account number (ACC-...), holder name, balance due + multi-currency symbol
 *   (US$, $, ₱, SAR, EUR, YER), due date, and phone number.
 */

export type StarlinkBillingStatus = 'UNKNOWN' | 'PAID' | 'OVERDUE';
export type StarlinkPortalSessionState = 'SIGNED_OUT' | 'SIGNED_IN' | 'EXPIRED';

export interface ParsedStarlinkSnapshot {
  accountNumber: string | null;
  accountHolder: string | null;
  balanceDue: number | null;
  currency: string | null;
  currencySymbol: string | null;
  dueDate: string | null; // ISO-8601
  phone: string | null;
  email: string | null;
  billingStatus: StarlinkBillingStatus;
}

const CURRENCY_MAP: Array<{ pattern: RegExp; code: string; symbol: string }> = [
  { pattern: /US\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'USD', symbol: 'US$' },
  { pattern: /₱\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/, code: 'PHP', symbol: '₱' },
  { pattern: /PHP\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'PHP', symbol: '₱' },
  { pattern: /€\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/, code: 'EUR', symbol: '€' },
  { pattern: /EUR\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'EUR', symbol: '€' },
  { pattern: /£\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/, code: 'GBP', symbol: '£' },
  { pattern: /SAR\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'SAR', symbol: 'SAR' },
  { pattern: /YER\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'YER', symbol: 'YER' },
  { pattern: /USD\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, code: 'USD', symbol: 'US$' },
  { pattern: /\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/, code: 'USD', symbol: 'US$' },
];

export function extractBalanceAndCurrency(text: string): {
  balanceDue: number | null;
  currency: string | null;
  currencySymbol: string | null;
} {
  if (!text) return { balanceDue: null, currency: null, currencySymbol: null };

  // Prefer the section immediately following "Balance Due" / "الرصيد المستحق"
  const balanceSectionMatch = text.match(/(?:Balance\s+Due|Amount\s+Due|الرصيد\s+المستحق)[\s\S]{0,80}/i);
  const searchTargets = balanceSectionMatch ? [balanceSectionMatch[0], text] : [text];

  for (const target of searchTargets) {
    for (const item of CURRENCY_MAP) {
      const m = target.match(item.pattern);
      if (m?.[1]) {
        const numeric = Number(m[1].replace(/,/g, ''));
        if (Number.isFinite(numeric) && numeric >= 0) {
          return {
            balanceDue: Math.round(numeric * 100) / 100,
            currency: item.code,
            currencySymbol: item.symbol,
          };
        }
      }
    }
  }

  return { balanceDue: null, currency: null, currencySymbol: null };
}

export function extractAccountInfo(text: string): {
  accountNumber: string | null;
  accountHolder: string | null;
} {
  if (!text) return { accountNumber: null, accountHolder: null };

  const accMatch = text.match(/\b(ACC-\d{4,12}-\d{3,10}-\d{1,4})\b/i);
  const accountNumber = accMatch ? accMatch[1].toUpperCase() : null;

  let accountHolder: string | null = null;
  if (accountNumber) {
    // Matches "Hasan Awadh • ACC-5317044-53506-8" or "Saleh Bin Zain • ACC-3666347-10099-19"
    const escaped = accountNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const holderMatch = text.match(new RegExp(`([^\\n•|]{2,80})\\s*[•|·-]\\s*${escaped}`, 'i'));
    if (holderMatch?.[1]) {
      const candidate = holderMatch[1].trim().replace(/^Home\s+/i, '').trim();
      if (candidate.length >= 2 && candidate.length <= 120) {
        accountHolder = candidate;
      }
    }
  }

  return { accountNumber, accountHolder };
}

export function extractDueDate(text: string): string | null {
  if (!text) return null;

  // Look near "Due", "Payment Due", "Billing", "تاريخ الاستحقاق"
  const contextMatch = text.match(
    /(?:Payment\s+Due|Due\s+Date|Next\s+Billing|Due\s+on|تاريخ\s+الاستحقاق)[^\n]{0,60}/i
  );
  const target = contextMatch ? contextMatch[0] : '';
  if (!target) return null;

  // ISO YYYY-MM-DD
  const iso = target.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso?.[1]) {
    const dt = new Date(`${iso[1]}T00:00:00.000Z`);
    if (Number.isFinite(dt.getTime())) return dt.toISOString();
  }

  // Month DD, YYYY (e.g. Jan 15, 2027 or January 15, 2027)
  const named = target.match(
    /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d{2})\b/i
  );
  if (named?.[1]) {
    const dt = new Date(named[1]);
    if (Number.isFinite(dt.getTime())) return dt.toISOString();
  }

  // DD/MM/YYYY or MM/DD/YYYY (prefer YYYY at end)
  const slash = target.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const y = Number(slash[3]);
    const month = a > 12 ? b : a;
    const day = a > 12 ? a : b;
    const dt = new Date(Date.UTC(y, month - 1, day));
    if (Number.isFinite(dt.getTime())) return dt.toISOString();
  }

  return null;
}

export function extractPhone(text: string): string | null {
  if (!text) return null;
  // Look for labeled phone or international/Yemeni number
  const labeled = text.match(/(?:Phone|Mobile|Tel|الهاتف|الجوال)\s*[:#-]?\s*(\+?[0-9][0-9\s-]{6,17}[0-9])/i);
  if (labeled?.[1]) {
    return labeled[1].replace(/[^\d+]/g, '');
  }
  return null;
}

export function extractEmail(text: string): string | null {
  if (!text) return null;
  const m = text.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  return m?.[1]?.toLowerCase() ?? null;
}

export function computeBillingStatus(params: {
  balanceDue: number | null;
  dueDate: Date | string | null;
  rawText?: string | null;
  explicitStatus?: StarlinkBillingStatus | null;
  now?: Date;
}): StarlinkBillingStatus {
  if (params.explicitStatus && ['PAID', 'OVERDUE', 'UNKNOWN'].includes(params.explicitStatus)) {
    return params.explicitStatus;
  }

  const now = params.now ?? new Date();
  const text = params.rawText ?? '';

  if (/\b(?:past\s+due|overdue|suspended|payment\s+failed)\b/i.test(text)) {
    return 'OVERDUE';
  }

  if (params.balanceDue !== null && Number.isFinite(params.balanceDue)) {
    if (params.balanceDue <= 0) {
      return 'PAID';
    }
    if (params.dueDate) {
      const due = params.dueDate instanceof Date ? params.dueDate : new Date(params.dueDate);
      if (Number.isFinite(due.getTime()) && due.getTime() < now.getTime()) {
        return 'OVERDUE';
      }
    }
    return 'UNKNOWN';
  }

  return 'UNKNOWN';
}

export function parseStarlinkPortalSnapshot(rawText: string, now: Date = new Date()): ParsedStarlinkSnapshot {
  const cleaned = rawText.replace(/\r/g, '').trim();
  const { accountNumber, accountHolder } = extractAccountInfo(cleaned);
  const { balanceDue, currency, currencySymbol } = extractBalanceAndCurrency(cleaned);
  const dueDate = extractDueDate(cleaned);
  const phone = extractPhone(cleaned);
  const email = extractEmail(cleaned);
  const billingStatus = computeBillingStatus({ balanceDue, dueDate, rawText: cleaned, now });

  return {
    accountNumber,
    accountHolder,
    balanceDue,
    currency,
    currencySymbol,
    dueDate,
    phone,
    email,
    billingStatus,
  };
}

export function profileNeedsUpdate(lastSyncedAt: Date | string | null, now: Date = new Date(), staleHours = 24): boolean {
  if (!lastSyncedAt) return true;
  const ts = lastSyncedAt instanceof Date ? lastSyncedAt.getTime() : Date.parse(lastSyncedAt);
  if (!Number.isFinite(ts)) return true;
  return now.getTime() - ts >= staleHours * 3600 * 1000;
}

export function formatStarlinkAmount(
  balanceDue: number | string | null | undefined,
  currency = 'USD',
  currencySymbol?: string | null
): string {
  if (balanceDue === null || balanceDue === undefined || balanceDue === '') return '—';
  const num = typeof balanceDue === 'string' ? Number(balanceDue) : balanceDue;
  if (!Number.isFinite(num)) return '—';
  const sym = currencySymbol || (currency === 'USD' ? 'US$' : currency === 'PHP' ? '₱' : `${currency} `);
  return `${sym}${num.toFixed(2)}`;
}

export function normalizeWhatsAppPhone(phone: string | null | undefined, defaultCountryCode = '967'): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.length === 9 && /^(70|71|73|77|78)/.test(digits)) {
    digits = `${defaultCountryCode}${digits}`;
  } else if (digits.startsWith('0') && digits.length === 10) {
    digits = `${defaultCountryCode}${digits.slice(1)}`;
  }
  return digits.length >= 8 ? digits : null;
}

export function buildStarlinkWhatsAppUrl(profile: {
  name: string;
  phone: string | null;
  accountNumber?: string | null;
  balanceDue?: number | string | null;
  currency?: string;
  currencySymbol?: string | null;
  dueDate?: Date | string | null;
}): string | null {
  const waPhone = normalizeWhatsAppPhone(profile.phone);
  if (!waPhone) return null;
  const amount = formatStarlinkAmount(profile.balanceDue, profile.currency, profile.currencySymbol);
  const due = profile.dueDate
    ? new Date(profile.dueDate).toISOString().slice(0, 10)
    : 'غير محدد';
  const lines = [
    `السلام عليكم، بخصوص حساب ستارلينك: ${profile.name}`,
    profile.accountNumber ? `رقم الحساب: ${profile.accountNumber}` : null,
    amount !== '—' ? `المبلغ المستحق: ${amount}` : null,
    `تاريخ الاستحقاق: ${due}`,
  ].filter(Boolean);
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(lines.join('\n'))}`;
}

type BillingRow = {
  group: string | null
  archived: boolean
  source: string | null
  balanceDue: number | null
  currency: string
  dueDate: Date | null
  invoices: unknown
}

// Aggregate only the caller's already scoped records. An official balance is
// account-wide. A device ID can never stand in for a manual invoice number.
export function starlinkBillingTotals(items: BillingRow[]) {
  const accounts = new Map<string, BillingRow[]>()
  for (const row of items) {
    if (!row.group || row.archived || row.balanceDue === null) continue
    const rows = accounts.get(row.group) ?? []
    rows.push(row)
    accounts.set(row.group, rows)
  }
  const minorUnits: Record<string, number> = {}
  let review = 0
  for (const rows of accounts.values()) {
    const official = rows.filter((r) => r.source === 'ENTERPRISE')
    const bills = new Map<string, { currency: string; amount: number; due: number | undefined }>()
    const valid = (official.length ? official : rows).every((row) => {
      const { source, currency, balanceDue, dueDate, invoices } = row
      if (!/^[A-Z]{3}$/.test(currency) || balanceDue === null || balanceDue < 0) return false
      const amount = Math.round(balanceDue * 100)
      if (!Number.isSafeInteger(amount)) return false
      const raw: unknown = Array.isArray(invoices) ? invoices[0]?.reference : null
      const reference = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
      if (!official.length && (source !== 'MANUAL' || (rows.length > 1 && !reference))) return false
      const key = official.length ? '' : reference
      const due = dueDate?.getTime()
      const previous = bills.get(key)
      if (previous)
        return previous.currency === currency && previous.amount === amount && previous.due === due
      bills.set(key, { currency, amount, due })
      return true
    })
    if (!valid) {
      review++
      continue
    }
    for (const { currency, amount } of bills.values())
      minorUnits[currency] = (minorUnits[currency] ?? 0) + amount
  }
  return { minorUnits, review }
}
