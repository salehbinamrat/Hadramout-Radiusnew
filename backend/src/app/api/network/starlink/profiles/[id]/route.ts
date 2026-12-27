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
  computeBillingStatus,
  formatStarlinkAmount,
  parseStarlinkPortalSnapshot,
  profileNeedsUpdate,
  type StarlinkBillingStatus,
} from '@/lib/network/starlink-profile-parser';
import {
  computeSessionExpiry,
  extractUsageAndPlan,
  fetchStarlinkEnterpriseBilling,
  sealStarlinkToken,
  unsealStarlinkToken,
} from '@/server/services/network/starlink-sync';

export const runtime = 'nodejs';
const log = createLogger('api:network:starlink:profiles:id');
const headers = { 'Cache-Control': 'private, no-store' };

const patchProfileSchema = z.object({
  action: z
    .enum(['update', 'sync_snapshot', 'save_session', 'configure_enterprise', 'sync_enterprise', 'sign_out'])
    .default('update'),
  name: z.string().trim().min(1).max(150).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  starlinkEmail: z.string().trim().max(191).nullable().optional(),
  accountNumber: z.string().trim().max(64).nullable().optional(),
  accountHolder: z.string().trim().max(150).nullable().optional(),
  billingStatus: z.enum(['UNKNOWN', 'PAID', 'OVERDUE']).optional(),
  balanceDue: z.coerce.number().min(0).max(9999999).nullable().optional(),
  currency: z.string().trim().min(2).max(12).optional(),
  currencySymbol: z.string().trim().max(12).nullable().optional(),
  dueDate: z.string().trim().nullable().optional(),
  monthlyUsageGb: z.coerce.number().min(0).max(1000000).nullable().optional(),
  servicePlan: z.string().trim().max(120).nullable().optional(),
  terminalId: z.string().trim().max(191).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  rawText: z.string().max(40000).optional(),
  sessionCookie: z.string().trim().max(8000).optional(),
  enterpriseClientId: z.string().trim().max(191).optional(),
  enterpriseClientSecret: z.string().trim().max(512).optional(),
});

function serialize(row: {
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

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requirePermission('network.view');
    if (!auth.authorized) return auth.response;

    const { id } = await context.params;
    const existing = await prisma.starlinkProfile.findUnique({
      where: { id },
      include: { terminal: { select: { id: true, name: true, site: true } } },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'ملف ستارلينك غير موجود.' },
        { status: 404, headers }
      );
    }

    return NextResponse.json({ success: true, profile: serialize(existing) }, { headers });
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to fetch starlink profile');
    return NextResponse.json(
      { success: false, error: 'تعذّر جلب ملف ستارلينك.' },
      { status: 500, headers }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.moderate);
    if (rl) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

    const auth = await requirePermission('network.edit');
    if (!auth.authorized) return auth.response;

    const { id } = await context.params;
    const existing = await prisma.starlinkProfile.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'ملف ستارلينك غير موجود.' },
        { status: 404, headers }
      );
    }

    const parsed = await parseBody(request, patchProfileSchema);
    if (parsed.error) return parsed.error;
    const data = parsed.data;

    if (data.action === 'sign_out') {
      const updated = await prisma.starlinkProfile.update({
        where: { id },
        data: {
          portalSessionState: 'SIGNED_OUT',
          encryptedSessionToken: null,
          sessionExpiresAt: null,
        },
        include: { terminal: { select: { id: true, name: true, site: true } } },
      });
      return NextResponse.json({ success: true, profile: serialize(updated) }, { headers });
    }

    if (data.action === 'configure_enterprise') {
      if (!data.enterpriseClientId || !data.enterpriseClientSecret) {
        return NextResponse.json(
          { success: false, error: 'أدخل Client ID و Client Secret لحساب Starlink Enterprise.' },
          { status: 400, headers }
        );
      }
      const updated = await prisma.starlinkProfile.update({
        where: { id },
        data: {
          syncMode: 'ENTERPRISE_API',
          enterpriseClientId: data.enterpriseClientId,
          encryptedSessionToken: sealStarlinkToken(data.enterpriseClientSecret),
          portalSessionState: 'SIGNED_IN',
        },
        include: { terminal: { select: { id: true, name: true, site: true } } },
      });
      return NextResponse.json({ success: true, profile: serialize(updated) }, { headers });
    }

    if (data.action === 'sync_enterprise') {
      const clientId = data.enterpriseClientId || existing.enterpriseClientId;
      const clientSecret =
        data.enterpriseClientSecret || unsealStarlinkToken(existing.encryptedSessionToken);
      if (!clientId || !clientSecret) {
        return NextResponse.json(
          { success: false, error: 'اضبط بيانات Starlink Enterprise API أولًا قبل المزامنة.' },
          { status: 422, headers }
        );
      }

      const billing = await fetchStarlinkEnterpriseBilling({ clientId, clientSecret });
      const updated = await prisma.starlinkProfile.update({
        where: { id },
        data: {
          syncMode: 'ENTERPRISE_API',
          enterpriseClientId: clientId,
          ...(data.enterpriseClientSecret
            ? { encryptedSessionToken: sealStarlinkToken(data.enterpriseClientSecret) }
            : {}),
          balanceDue: billing.balanceDue,
          currency: billing.currency,
          currencySymbol: billing.currencySymbol,
          dueDate: billing.dueDate ? new Date(billing.dueDate) : existing.dueDate,
          billingStatus: billing.billingStatus,
          portalSessionState: 'SIGNED_IN',
          lastSyncedAt: new Date(),
        },
        include: { terminal: { select: { id: true, name: true, site: true } } },
      });
      return NextResponse.json(
        { success: true, profile: serialize(updated), billing },
        { headers }
      );
    }

    if (data.action === 'sync_snapshot' || data.action === 'save_session') {
      const snapshot = data.rawText ? parseStarlinkPortalSnapshot(data.rawText) : null;
      const usagePlan = data.rawText ? extractUsageAndPlan(data.rawText) : null;

      const nextBalance =
        data.balanceDue !== undefined
          ? data.balanceDue
          : snapshot?.balanceDue ?? (existing.balanceDue !== null ? Number(existing.balanceDue) : null);
      const nextDueDate =
        data.dueDate !== undefined
          ? data.dueDate
            ? new Date(data.dueDate)
            : null
          : snapshot?.dueDate
            ? new Date(snapshot.dueDate)
            : existing.dueDate;

      const nextStatus = computeBillingStatus({
        balanceDue: nextBalance,
        dueDate: nextDueDate,
        rawText: data.rawText,
        explicitStatus: data.billingStatus ?? null,
      });

      const nextPhone =
        existing.phone && existing.phone.trim().length > 0
          ? existing.phone
          : data.phone || snapshot?.phone || null;

      const encryptedCookie = data.sessionCookie ? sealStarlinkToken(data.sessionCookie) : undefined;

      const updated = await prisma.starlinkProfile.update({
        where: { id },
        data: {
          accountNumber: data.accountNumber ?? snapshot?.accountNumber ?? existing.accountNumber,
          accountHolder: data.accountHolder ?? snapshot?.accountHolder ?? existing.accountHolder,
          starlinkEmail: data.starlinkEmail ?? snapshot?.email ?? existing.starlinkEmail,
          phone: nextPhone,
          balanceDue: nextBalance,
          currency: data.currency ?? snapshot?.currency ?? existing.currency,
          currencySymbol: data.currencySymbol ?? snapshot?.currencySymbol ?? existing.currencySymbol,
          dueDate: nextDueDate,
          monthlyUsageGb:
            data.monthlyUsageGb ?? usagePlan?.monthlyUsageGb ?? existing.monthlyUsageGb,
          servicePlan: data.servicePlan ?? usagePlan?.servicePlan ?? existing.servicePlan,
          billingStatus: nextStatus,
          lastSyncedAt: new Date(),
          portalSessionState: 'SIGNED_IN',
          ...(data.action === 'save_session' || encryptedCookie
            ? {
                syncMode: 'WEBVIEW_SESSION',
                ...(encryptedCookie ? { encryptedSessionToken: encryptedCookie } : {}),
                sessionExpiresAt: computeSessionExpiry(),
              }
            : {}),
        },
        include: { terminal: { select: { id: true, name: true, site: true } } },
      });

      return NextResponse.json(
        { success: true, profile: serialize(updated), parsed: snapshot },
        { headers }
      );
    }

    // Standard edit / manual update
    const nextBalance =
      data.balanceDue !== undefined
        ? data.balanceDue
        : existing.balanceDue !== null
          ? Number(existing.balanceDue)
          : null;
    const nextDueDate =
      data.dueDate !== undefined ? (data.dueDate ? new Date(data.dueDate) : null) : existing.dueDate;

    const updated = await prisma.starlinkProfile.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.phone !== undefined && { phone: data.phone || null }),
        ...(data.starlinkEmail !== undefined && { starlinkEmail: data.starlinkEmail || null }),
        ...(data.accountNumber !== undefined && { accountNumber: data.accountNumber || null }),
        ...(data.accountHolder !== undefined && { accountHolder: data.accountHolder || null }),
        ...(data.balanceDue !== undefined && { balanceDue: data.balanceDue }),
        ...(data.currency !== undefined && { currency: data.currency }),
        ...(data.currencySymbol !== undefined && { currencySymbol: data.currencySymbol }),
        ...(data.dueDate !== undefined && { dueDate: nextDueDate }),
        ...(data.monthlyUsageGb !== undefined && { monthlyUsageGb: data.monthlyUsageGb }),
        ...(data.servicePlan !== undefined && { servicePlan: data.servicePlan }),
        ...(data.terminalId !== undefined && { terminalId: data.terminalId || null }),
        ...(data.notes !== undefined && { notes: data.notes || null }),
        billingStatus:
          data.billingStatus ??
          computeBillingStatus({ balanceDue: nextBalance, dueDate: nextDueDate }),
        ...(data.balanceDue !== undefined || data.billingStatus !== undefined || data.dueDate !== undefined
          ? { lastSyncedAt: new Date() }
          : {}),
      },
      include: { terminal: { select: { id: true, name: true, site: true } } },
    });

    return NextResponse.json({ success: true, profile: serialize(updated) }, { headers });
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to update starlink profile');
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'تعذّر تحديث ملف ستارلينك.' },
      { status: 500, headers }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.moderate);
    if (rl) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

    const auth = await requirePermission('network.edit');
    if (!auth.authorized) return auth.response;

    const { id } = await context.params;
    const existing = await prisma.starlinkProfile.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'ملف ستارلينك غير موجود.' },
        { status: 404, headers }
      );
    }

    await prisma.starlinkProfile.delete({ where: { id } });
    return NextResponse.json({ success: true, id }, { headers });
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to delete starlink profile');
    return NextResponse.json(
      { success: false, error: 'تعذّر حذف ملف ستارلينك.' },
      { status: 500, headers }
    );
  }
}
