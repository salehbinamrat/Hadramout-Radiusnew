import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { dashboardPeriodEnd, parseAdenMonthRange } from '@/server/finance/aden-period';
import { originPredicate } from '@/server/finance/revenue-series';
import { externalReceipt } from '@/server/finance/payment-receipts';
import { buildPppoeScopeWhere } from '@/server/auth/tenant-scope';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// GET /api/dashboard/payment-activity?limit=15&routerId=...&month=YYYY-MM
export async function GET(request: NextRequest) {
  try {
    const authCheck = await requirePermission('dashboard.view');
    if (!authCheck.authorized) return authCheck.response;
    const finance = await requirePermission('keuangan.view');
    if (!finance.authorized) return finance.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json(
        { success: false, error: 'ليس لديك صلاحية عرض سجل المدفوعات.' },
        { status: 403 },
      );
    }

    const { searchParams } = new URL(request.url);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get('limit') || '15', 10) || 15));
    const requestedRouterId = searchParams.get('routerId');

    const pppoeScope = buildPppoeScopeWhere(operatorScope, requestedRouterId);
    if (!pppoeScope.allowed) {
      return NextResponse.json(
        { success: false, error: 'ليس لديك صلاحية عرض مدفوعات هذه الشبكة.' },
        { status: 403 },
      );
    }

    const now = new Date();
    const month = searchParams.get('month');
    const period = parseAdenMonthRange(month, now);
    if (!period.valid) return NextResponse.json({ success: false, error: period.error }, { status: 400 });
    const invoiceFields = {
      id: true,
      invoiceNumber: true,
      paidById: true, userId: true,
      customerName: true,
      user: { select: { name: true, username: true } },
      manualPayments: {
        where: { status: 'APPROVED' },
        select: { approvedBy: true, bankName: true, userId: true },
        orderBy: { approvedAt: 'desc' },
        take: 1,
      },
    } as const;
    const channel = { method: true, gateway: { select: { provider: true, name: true } } } as const;
    // A monthly dashboard lists the receipts counted in financials.collected,
    // even if the invoice amount or paidAt differs in a legacy record.
    // Without a month preserve the existing recent paid-invoice feed.
    const scope = originPredicate(pppoeScope);
    const rows = month ? await prisma.$queryRaw<Array<{id:string}>>`
      SELECT p.id FROM payments p JOIN invoices i ON i.id=p.invoiceId
      LEFT JOIN management_origins o ON o.kind='receipt' AND o.recordId=p.id
      WHERE ${scope} AND ${externalReceipt} AND p.paidAt>=${period.startUtc} AND p.paidAt<${dashboardPeriodEnd(period,now)}
      ORDER BY p.paidAt DESC,p.id DESC LIMIT ${limit}` :
      await prisma.$queryRaw<Array<{id:string}>>`
      SELECT i.id FROM invoices i LEFT JOIN management_origins o ON o.kind='invoice' AND o.recordId=i.id
      WHERE ${scope} AND i.status='PAID' AND i.paidAt IS NOT NULL ORDER BY i.paidAt DESC,i.id DESC LIMIT ${limit}`;
    const id = {in:rows.map(r=>r.id)};
    const invoices = month
      ? (await prisma.payment.findMany({
          where: {id},
          select: { ...channel, amount: true, paidAt: true, invoice: { select: invoiceFields } },
          orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
          take: limit,
        })).map(({ invoice, amount, paidAt, ...payment }) => ({ ...invoice, amount, paidAt, payments: [payment] }))
      : await prisma.invoice.findMany({
          where: {
            status: 'PAID', paidAt: { not: null },
            id,
          },
          select: {
            ...invoiceFields, amount: true, paidAt: true,
            payments: { where: { status: 'completed' }, select: channel, take: 1 },
          },
          orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
          take: limit,
        });

    const actorIds = new Set<string>();
    for (const inv of invoices) {
      if (inv.paidById) actorIds.add(inv.paidById);
      const approvedBy = inv.userId && inv.manualPayments[0]?.userId === inv.userId ? inv.manualPayments[0].approvedBy : null;
      if (approvedBy) actorIds.add(approvedBy);
    }
    const actors =
      actorIds.size > 0
        ? await prisma.adminUser.findMany({
            where: { id: { in: [...actorIds] } },
            select: { id: true, name: true, role: true },
          })
        : [];
    const actorMap = new Map(actors.map((a) => [a.id, a]));

    const activities = invoices.map((inv) => {
      const gatewayPayment = inv.payments[0];
      const manualPayment = inv.userId && inv.manualPayments[0]?.userId === inv.userId ? inv.manualPayments[0] : null;

      let methodLabel: string;
      let actorLabel: string;

      const method = gatewayPayment?.method ?? '';
      // Cash and approved transfers now also have a payment row.
      if (gatewayPayment && !inv.paidById && !manualPayment && !method.startsWith('collector_') &&
          !['manual', 'cash', 'transfer', 'manual_transfer'].includes(method)) {
        const gatewayName =
          gatewayPayment.gateway?.name || gatewayPayment.gateway?.provider || gatewayPayment.method;
        methodLabel = 'online';
        actorLabel = `دفع إلكتروني عبر ${gatewayName} من المشترك`;
      } else if (manualPayment) {
        const approver = manualPayment.approvedBy ? actorMap.get(manualPayment.approvedBy) : null;
        methodLabel = 'transfer';
        actorLabel = approver
          ? `تحويل يدوي (${manualPayment.bankName}) معتمد من ${approver.name}`
          : `تحويل يدوي (${manualPayment.bankName}) معتمد من الإدارة`;
      } else if (inv.paidById) {
        const actor = actorMap.get(inv.paidById);
        const isCollector = actor?.role === 'COLLECTOR' || method.startsWith('collector_');
        methodLabel = isCollector ? 'collector' : 'admin';
        actorLabel = actor
          ? isCollector
            ? `تحصيل بواسطة المحصّل ${actor.name}`
            : `سداد يدوي بواسطة المشرف ${actor.name}`
          : 'سداد يدوي';
      } else if (method === 'cash' || method === 'manual') {
        methodLabel = 'admin';
        actorLabel = 'سداد يدوي بواسطة الإدارة';
      } else if (method === 'transfer' || method === 'manual_transfer') {
        methodLabel = 'transfer';
        actorLabel = 'تحويل معتمد من الإدارة';
      } else {
        methodLabel = 'other';
        actorLabel = 'تم تسجيل السداد';
      }

      return {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        customerName: inv.customerName || (operatorScope.isGlobal ? inv.user?.name : null) || '-',
        customerUsername: operatorScope.isGlobal ? inv.user?.username || null : null,
        amount: inv.amount,
        paidAt: inv.paidAt,
        methodLabel,
        actorLabel,
      };
    });

    return NextResponse.json({ success: true, activities, ...(month ? { monthKey: period.monthKey } : {}) });
  } catch (error) {
    logError('Error fetching payment activity:', error);
    return NextResponse.json(
      { success: false, error: 'تعذر تحميل سجل المدفوعات.' },
      { status: 500 },
    );
  }
}
