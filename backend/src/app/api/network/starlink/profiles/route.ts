import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { getErrorMessage } from '@/lib/error-utils';
import {
  buildStarlinkWhatsAppUrl,
  extractEmail,
  formatStarlinkAmount,
  profileNeedsUpdate,
  type StarlinkBillingStatus,
} from '@/lib/network/starlink-profile-parser';
import { sealStarlinkToken } from '@/server/services/network/starlink-sync';

export const runtime = 'nodejs';
const log = createLogger('api:network:starlink:profiles');
const headers = { 'Cache-Control': 'private, no-store' };

const createProfileSchema = z.object({
  name: z.string().trim().min(1, 'أدخل اسم الملف أو البريد الإلكتروني.').max(150),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  syncMode: z.enum(['PORTAL_MANUAL', 'WEBVIEW_SESSION', 'ENTERPRISE_API']).default('PORTAL_MANUAL'),
  enterpriseClientId: z
    .string()
    .trim()
    .max(191)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  enterpriseClientSecret: z
    .string()
    .trim()
    .max(512)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  terminalId: z
    .string()
    .trim()
    .max(191)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  notes: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

function serializeProfile(row: {
  id: string;
  name: string;
  phone: string | null;
  starlinkEmail: string | null;
  accountNumber: string | null;
  accountHolder: string | null;
  billingStatus: string;
  balanceDue: unknown;
  currency: string;
  currencySymbol: string | null;
  dueDate: Date | null;
  lastSyncedAt: Date | null;
  portalSessionState: string;
  syncMode: string;
  encryptedSessionToken: string | null;
  sessionExpiresAt: Date | null;
  enterpriseClientId: string | null;
  monthlyUsageGb: unknown;
  servicePlan: string | null;
  terminalId: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  terminal?: { id: string; name: string; site: string } | null;
}) {
  const balanceNumber =
    row.balanceDue === null || row.balanceDue === undefined ? null : Number(row.balanceDue);
  const usageNumber =
    row.monthlyUsageGb === null || row.monthlyUsageGb === undefined ? null : Number(row.monthlyUsageGb);
  const status = (['PAID', 'OVERDUE', 'UNKNOWN'].includes(row.billingStatus)
    ? row.billingStatus
    : 'UNKNOWN') as StarlinkBillingStatus;

  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    starlinkEmail: row.starlinkEmail,
    accountNumber: row.accountNumber,
    accountHolder: row.accountHolder,
    billingStatus: status,
    balanceDue: Number.isFinite(balanceNumber) ? balanceNumber : null,
    currency: row.currency,
    currencySymbol: row.currencySymbol,
    formattedAmount: formatStarlinkAmount(balanceNumber, row.currency, row.currencySymbol),
    dueDate: row.dueDate ? row.dueDate.toISOString() : null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    needsUpdate: profileNeedsUpdate(row.lastSyncedAt),
    portalSessionState: row.portalSessionState,
    syncMode: row.syncMode,
    hasSavedSession: Boolean(row.encryptedSessionToken),
    sessionExpiresAt: row.sessionExpiresAt ? row.sessionExpiresAt.toISOString() : null,
    enterpriseClientId: row.enterpriseClientId,
    monthlyUsageGb: Number.isFinite(usageNumber) ? usageNumber : null,
    servicePlan: row.servicePlan,
    terminalId: row.terminalId,
    terminalName: row.terminal?.name ?? null,
    terminalSite: row.terminal?.site ?? null,
    notes: row.notes,
    whatsappUrl: buildStarlinkWhatsAppUrl({
      name: row.name,
      phone: row.phone,
      accountNumber: row.accountNumber,
      balanceDue: balanceNumber,
      currency: row.currency,
      currencySymbol: row.currencySymbol,
      dueDate: row.dueDate,
    }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requirePermission('network.view');
    if (!auth.authorized) return auth.response;

    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const statusFilter = (url.searchParams.get('status') ?? 'ALL').toUpperCase();

    const rows = await prisma.starlinkProfile.findMany({
      include: { terminal: { select: { id: true, name: true, site: true } } },
      orderBy: [{ createdAt: 'desc' }],
    });

    const allSerialized = rows.map(serializeProfile);

    const counts = {
      all: allSerialized.length,
      paid: allSerialized.filter((p) => p.billingStatus === 'PAID').length,
      overdue: allSerialized.filter((p) => p.billingStatus === 'OVERDUE').length,
      unknown: allSerialized.filter((p) => p.billingStatus === 'UNKNOWN').length,
      needsUpdate: allSerialized.filter((p) => p.needsUpdate).length,
    };

    const filtered = allSerialized.filter((p) => {
      if (statusFilter !== 'ALL' && p.billingStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone ?? '').toLowerCase().includes(q) ||
        (p.accountNumber ?? '').toLowerCase().includes(q) ||
        (p.accountHolder ?? '').toLowerCase().includes(q) ||
        (p.starlinkEmail ?? '').toLowerCase().includes(q)
      );
    });

    let contacts: Array<{ name: string; phone: string }> = [];
    try {
      const users = await prisma.pppoeUser.findMany({
        where: { phone: { not: '' } },
        select: { name: true, phone: true },
        take: 100,
        orderBy: { name: 'asc' },
      });
      const seen = new Set<string>();
      contacts = users
        .filter((u) => {
          const p = (u.phone ?? '').trim();
          if (!p || seen.has(p)) return false;
          seen.add(p);
          return true;
        })
        .map((u) => ({ name: u.name, phone: u.phone }));
    } catch {
      contacts = [];
    }

    return NextResponse.json(
      {
        success: true,
        profiles: filtered,
        counts,
        contacts,
      },
      { headers }
    );
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to list starlink profiles');
    return NextResponse.json(
      { success: false, error: 'تعذّر تحميل ملفات ستارلينك.' },
      { status: 500, headers }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.moderate);
    if (rl) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

    const auth = await requirePermission('network.edit');
    if (!auth.authorized) return auth.response;

    const parsed = await parseBody(request, createProfileSchema);
    if (parsed.error) return parsed.error;

    const { name, phone, syncMode, enterpriseClientId, enterpriseClientSecret, terminalId, notes } =
      parsed.data;
    const detectedEmail = extractEmail(name);
    const encryptedSecret = enterpriseClientSecret ? sealStarlinkToken(enterpriseClientSecret) : null;

    const created = await prisma.starlinkProfile.create({
      data: {
        name,
        phone,
        starlinkEmail: detectedEmail,
        billingStatus: 'UNKNOWN',
        portalSessionState: 'SIGNED_OUT',
        syncMode: enterpriseClientId && encryptedSecret ? 'ENTERPRISE_API' : syncMode,
        enterpriseClientId,
        encryptedSessionToken: encryptedSecret,
        terminalId,
        notes,
        createdBy: auth.userId,
      },
      include: { terminal: { select: { id: true, name: true, site: true } } },
    });

    return NextResponse.json(
      {
        success: true,
        profile: serializeProfile(created),
      },
      { status: 201, headers }
    );
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to create starlink profile');
    return NextResponse.json(
      { success: false, error: 'تعذّرت إضافة ملف ستارلينك.' },
      { status: 500, headers }
    );
  }
}
