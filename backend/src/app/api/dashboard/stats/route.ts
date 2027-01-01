import { hasPermission } from '@/server/auth/permissions';
import { presencePlan, activeAddresses, samplePlan, summarizeCoverage } from '@/server/services/presence';
import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { externalReceipt } from "@/server/finance/payment-receipts";
import { originPredicate } from "@/server/finance/revenue-series";
import { Prisma } from "@prisma/client";
import { requirePermission } from "@/server/middleware/api-auth";
import { resolveSessionOperatorScope } from "@/server/auth/resolve-operator-scope";
import { buildPppoeScopeWhere, intersectRouterScope } from "@/server/auth/tenant-scope";
import { aggregateVoucherRevenueFromDb } from "@/server/finance/historical-pricing";
import {
  parseAdenMonthRange,
  dashboardPeriodEnd,
  startOfAdenDayUtc,
  combineComprehensiveRevenue,
  formatHadramoutCurrency,
} from "@/server/finance/aden-period";
import { readDashboardFinancials, voucherSaleWhere } from "@/server/finance/dashboard-financials";
import { getRecentActivities } from "@/server/services/activity-log.service";
import { displaySessions, localAccountKey, localSessionCounts } from "@/server/services/mikrotik/display-sampler";
import { readLiveSessionCounts } from "@/server/services/live-sessions";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// Disable caching for this route - always fetch fresh data
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  try {
    const authCheck = await requirePermission('dashboard.view');
    if (!authCheck.authorized) return authCheck.response;

    const { searchParams } = new URL(request.url);
    const monthParam = searchParams.get('month');
    const routerIdParam = searchParams.get('routerId');

    const now = new Date();
    const period = parseAdenMonthRange(monthParam, now);
    if (!period.valid) {
      return NextResponse.json({ success: false, error: period.error }, { status: 400 });
    }

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    const canFinance = operatorScope.isGlobal ||
      (!operatorScope.isDenied && await hasPermission(operatorScope.userId, 'keuangan.view'));
    if (operatorScope.isDenied) {
      return NextResponse.json(
        { success: false, error: 'ليس لديك صلاحية الوصول إلى إحصائيات لوحة التحكم.' },
        { status: 403 },
      );
    }

    const routerScope = intersectRouterScope(operatorScope, routerIdParam, 'routerId');
    if (routerIdParam && routerIdParam !== 'all' && !routerScope.allowed) {
      return NextResponse.json(
        { success: false, error: 'ليس لديك صلاحية عرض إحصائيات هذه الشبكة.' },
        { status: 403 },
      );
    }

    const { startUtc: startOfMonth, periodLabel, monthKey, isCurrentMonth } = period;
    const startOfToday = startOfAdenDayUtc(now);
    const endOfTodaySoFar = new Date(+now + 1);
    const monthEnd = dashboardPeriodEnd(period, now);

    // Unified scope filters for all entities
    const cleanRouterFilter = routerIdParam && routerIdParam !== 'all' ? routerIdParam.trim() : null;

    const scopedVoucherWhere: Record<string, unknown> = routerScope.allowed
      ? (routerScope.where as Record<string, unknown>)
      : { routerId: '__DENIED__' };

    const pppoeScopeResult = buildPppoeScopeWhere(operatorScope, cleanRouterFilter);
    const scopedPppoeWhere: Record<string, unknown> | undefined =
      pppoeScopeResult.allowed && Object.keys(pppoeScopeResult.where).length === 0
        ? undefined
        : pppoeScopeResult.where;

    // Fetch authorized active routers first (used for NAS-scoped radacct + MikroTik supplement)
    const unavailable: string[] = [];
    const directoryScope = intersectRouterScope(operatorScope, null, 'id');
    const allowedRouters = directoryScope.allowed ? await prisma.router.findMany({
      where: directoryScope.where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, nasname: true, ipAddress: true, authMode: true, isActive: true },
    }) : [];
    const selectedRouters = allowedRouters.filter(r => !cleanRouterFilter || r.id === cleanRouterFilter);
    const scopedRouters = selectedRouters.filter(r=>r.isActive);
    if (cleanRouterFilter && !selectedRouters.length) {
      return NextResponse.json({ success: false, error: 'الشبكة المحددة غير متاحة.' }, { status: 404 });
    }

    // ==================== 1. Hotspot Voucher KPIs (6 Prominent Cards) ====================
    let totalVouchers = 0;
    let activeVouchers = 0;
    let unusedVouchers = 0;
    let expiredVouchers = 0;
    let disabledVouchers = 0;
    try {
      // V23 C02/C03: Single grouped status query + unused check instead of 4 separate COUNT queries.
      const [voucherStatusGroups, unused] = await Promise.all([
        prisma.hotspotVoucher.groupBy({
          by: ['status'],
          where: { ...(scopedVoucherWhere as any), retiredAt:null },
          _count: { _all: true },
        }),
        prisma.hotspotVoucher.count({ where: { ...(scopedVoucherWhere as any), retiredAt:null, status: 'WAITING', firstLoginAt: null } }),
      ]);
      for (const row of voucherStatusGroups) {
        const cnt = Number(row._count?._all ?? 0);
        totalVouchers += cnt;
        if (row.status === 'ACTIVE') activeVouchers += cnt;
        else if (row.status === 'EXPIRED') expiredVouchers += cnt;
      }
      unusedVouchers = unused;

      // Exact unbounded SQL COUNT(DISTINCT hv.id) for disabled/revoked vouchers marked Auth-Type := Reject
      if (routerScope.allowed) {
        const routerSqlCondition = cleanRouterFilter
          ? Prisma.sql`AND hv.routerId = ${cleanRouterFilter}`
          : (!operatorScope.isGlobal && operatorScope.allowedRouterIds && operatorScope.allowedRouterIds.length > 0)
            ? Prisma.sql`AND hv.routerId IN (${Prisma.join(operatorScope.allowedRouterIds)})`
            : Prisma.empty;
        const rows = await prisma.$queryRaw<Array<{ cnt: bigint | number }>>(Prisma.sql`
          SELECT COUNT(DISTINCT hv.id) AS cnt
          FROM hotspot_vouchers hv
          INNER JOIN radcheck rc
            ON rc.username = hv.code
           AND rc.attribute = 'Auth-Type'
           AND rc.value = 'Reject'
          WHERE hv.retired_at IS NULL
          ${routerSqlCondition}
        `);
        disabledVouchers = Number(rows?.[0]?.cnt ?? 0);
      }
    } catch (e) {
      unavailable.push('vouchers');
      logError('[Dashboard] Error counting hotspot vouchers:', e);
    }

    // ==================== 2. PPPoE / Broadband Summary ====================
    let totalPppoeUsers = 0;
    let activePppoeUsers = 0;
    let isolatedCount = 0;
    let suspendedCount = 0;
    try {
      // V23 C02/C03: Single grouped status query instead of 4 separate PPPoE COUNT queries.
      const pppoeStatusGroups = await prisma.pppoeUser.groupBy({
        by: ['status'],
        where: scopedPppoeWhere as any,
        _count: { _all: true },
      });
      for (const row of pppoeStatusGroups) {
        const cnt = Number(row._count?._all ?? 0);
        const st = String(row.status || '').toLowerCase();
        totalPppoeUsers += cnt;
        if (st === 'active') activePppoeUsers += cnt;
        else if (st === 'isolated' || st === 'blocked') isolatedCount += cnt;
        else if (st === 'suspended') suspendedCount += cnt;
      }
    } catch (e) {
      unavailable.push('users');
      logError('[Dashboard] Error counting PPPoE users:', e);
    }

    // ==================== 3. Active Sessions (Distinct Users vs Sessions) ====================
    let activeSessionsPPPoE = 0;
    let activeSessionsHotspot = 0;
    let onlineHotspotUsers = 0;
    let onlinePppoeUsers = 0;
    let sessionFreshness: Awaited<ReturnType<typeof displaySessions>>['freshness'] | null = null;
    let radiusReceipts: Awaited<ReturnType<typeof readLiveSessionCounts>>['receipts'] = null;
    // Match /api/sessions. RADIUS is counted in SQL and local accounts
    // come only from local routers. Avoid duplicate polling and counting.
    let coverage:ReturnType<typeof summarizeCoverage>|null=null;
    let localRouterIds:string[]=[];
    try {
      const plan=await presencePlan(prisma, selectedRouters, now);
      localRouterIds=plan.filter(r=>r.local&&r.state==='ready').map(r=>r.id);
      const [radius, sample] = await Promise.all([
        readLiveSessionCounts(prisma, operatorScope, cleanRouterFilter, activeAddresses(plan),now),
        samplePlan(plan).catch(() => null),
      ]);
      coverage=summarizeCoverage(plan,sample?.freshness??null,now);
      sessionFreshness = sample?.freshness ?? null;
      if (!routerScope.allowed) unavailable.push('sessions');
      if (!sample || sample.freshness.ready !== sample.freshness.expected) unavailable.push('mikrotik');

      const rows = sample?.sessions ?? [];
      const allowed = operatorScope.allowedAreaId ? new Set<string>() : undefined;
      if (allowed && rows.length) {
        const usernames = [...new Set(rows.map(row => row.username))];
        for (let i = 0; i < usernames.length; i += 1000) {
          const users = await prisma.pppoeUser.findMany({
            where: { ...scopedPppoeWhere, routerId: { in: localRouterIds }, username: { in: usernames.slice(i, i + 1000) } },
            select: { routerId: true, username: true },
          });
          for (const user of users) allowed.add(localAccountKey(user));
        }
      }
      const local = localSessionCounts(rows, allowed);
      radiusReceipts = radius.receipts;
      activeSessionsPPPoE = radius.pppoe + local.pppoe;
      activeSessionsHotspot = radius.hotspot + local.hotspot;
      onlineHotspotUsers = radius.hotspotUsers + local.hotspotUsers;
      onlinePppoeUsers = radius.pppoeUsers + local.pppoeUsers;
    } catch (e) {
      unavailable.push('sessions');
      logError('[Dashboard] Error counting active sessions:', e);
    }

    // ==================== 4. New Online Registrations ====================
    let newRegistrations = 0;
    try {
      newRegistrations = operatorScope.isGlobal && !cleanRouterFilter
        ? await prisma.registrationRequest.count({
            where: { status: { in: ['PENDING', 'REVIEWING'] } },
          })
        : 0;
    } catch (e) {
      unavailable.push('registrations');
      logError('[Dashboard] Error counting new registrations:', e);
    }

    // ==================== 5. Upcoming / Overdue Invoices (H-7 window) ====================
    type UpcomingInvoice = {
      invoiceNumber: string;
      customerName: string;
      customerUsername: string;
      amount: number;
      dueDate: string;
      status: string;
      daysUntilDue: number;
    };
    let upcomingInvoices: UpcomingInvoice[] = [];
    let dueSummary: { invoices: number; customers: number; past: number } | null = null;
    if (canFinance) try {
      const end = new Date(+startOfToday + 7 * 86400000);
      const [raw, [counts]] = await Promise.all([
        prisma.$queryRaw<Array<{invoiceNumber:string; customerName:string|null; customerUsername:string|null;
            amount:number; dueDate:Date; status:string}>>`
          SELECT i.invoiceNumber,i.customerName,i.customerUsername,i.amount,i.dueDate,i.status
          FROM invoices i LEFT JOIN management_origins o ON o.kind='invoice' AND o.recordId=i.id
          WHERE i.status IN ('PENDING','OVERDUE') AND i.dueDate>=${startOfToday} AND i.dueDate<${end}
            AND ${originPredicate(pppoeScopeResult)} ORDER BY i.dueDate,i.id LIMIT 20`,
        prisma.$queryRaw<Array<{qty: bigint; customers: bigint; past: bigint}>>`
          SELECT COUNT(CASE WHEN i.dueDate >= ${startOfToday} THEN 1 END) AS qty,
            COUNT(DISTINCT CASE WHEN i.dueDate >= ${startOfToday} THEN i.userId END) AS customers,
            COUNT(CASE WHEN i.dueDate < ${startOfToday} THEN 1 END) AS past
          FROM invoices i LEFT JOIN management_origins o ON o.kind='invoice' AND o.recordId=i.id
          WHERE i.status IN ('PENDING','OVERDUE') AND i.dueDate < ${end}
            AND ${originPredicate(pppoeScopeResult)}`,
      ]);
      dueSummary = { invoices: Number(counts.qty), customers: Number(counts.customers), past: Number(counts.past) };
      upcomingInvoices = raw.map(inv => ({
        ...inv, customerName: inv.customerName || '-', customerUsername: inv.customerUsername || '-',
        dueDate: inv.dueDate.toISOString(),
        daysUntilDue: Math.floor((+inv.dueDate - +startOfToday) / 86400000),
      }));
    } catch (e) {
      unavailable.push('upcoming');
      logError('[Dashboard] Error loading upcoming invoices:', e);
    }

    // External receipts and voucher sales are separate measures.
    let financials: Awaited<ReturnType<typeof readDashboardFinancials>> | null = null;
    if (canFinance) try {
      financials = await readDashboardFinancials(prisma, operatorScope, cleanRouterFilter, scopedRouters, period, monthEnd);
    } catch (e) {
      unavailable.push('financials');
      logError('[Dashboard] Error reading period financials:', e);
    }

    // ==================== 6. Hotspot Voucher Revenue (Historical Snapshot Pricing) ====================
    let voucherRevenue = 0;
    let voucherRevenueToday = 0;
    let revenueHistoricalSnapshots = 0;
    let unestablishedCount = 0;
    if (canFinance) try {
      // V23 B10/C02/C03: Database-side grouped aggregation (avoids hydrating all sold vouchers into memory).
      const soldTodayWhere = { ...scopedVoucherWhere, ...voucherSaleWhere(startOfToday, endOfTodaySoFar) };
      const soldMonthWhere = { ...scopedVoucherWhere, ...voucherSaleWhere(startOfMonth, monthEnd) };
      const [todaySummary, monthSummary] = await Promise.all([
        aggregateVoucherRevenueFromDb(prisma, soldTodayWhere),
        aggregateVoucherRevenueFromDb(prisma, soldMonthWhere),
      ]);

      voucherRevenueToday = todaySummary.totalSellingPrice;
      voucherRevenue = monthSummary.totalSellingPrice;
      revenueHistoricalSnapshots = monthSummary.historicalSnapshotCount;
      unestablishedCount = monthSummary.unestablishedCount;
    } catch (e) {
      unavailable.push('voucherRevenue');
      logError('[Dashboard] Error calculating voucher revenue:', e);
    }

    // ==================== 7. Broadband / PPPoE Invoice Revenue ====================
    let invoiceRevenue = 0;
    let invoiceRevenueToday = 0;
    let invoiceCountToday = 0;
    let invoiceCountMonth = 0;
    let unpaidInvoicesCount = 0;
    let totalAllTimeInvoiceRevenue = 0;
    if (canFinance) try {
      // A wallet-funded invoice counts as paid but is not a second cash receipt.
      // Preserve the invoice counts independently of the external amounts.
      if (!pppoeScopeResult.allowed) throw Error('Dashboard customer scope denied');
      const scope = originPredicate(pppoeScopeResult);
      const [[counts], [amounts]] = await Promise.all([
        prisma.$queryRaw<Array<{today:bigint;month:bigint;unpaid:bigint}>>`
          SELECT COUNT(IF(i.status='PAID' AND i.paidAt>=${startOfToday} AND i.paidAt<${endOfTodaySoFar},1,NULL)) AS today,
              COUNT(IF(i.status='PAID' AND i.paidAt>=${startOfMonth} AND i.paidAt<${monthEnd},1,NULL)) AS month,
              COUNT(IF(i.status IN ('PENDING','OVERDUE'),1,NULL)) AS unpaid
          FROM invoices i LEFT JOIN management_origins o ON o.kind='invoice' AND o.recordId=i.id WHERE ${scope}`,
        prisma.$queryRaw<Array<{total:bigint|null;today:bigint|null}>>`
          SELECT SUM(p.amount) AS total,SUM(IF(p.paidAt>=${startOfToday},p.amount,0)) AS today
          FROM payments p JOIN invoices i ON i.id=p.invoiceId
          LEFT JOIN management_origins o ON o.kind='receipt' AND o.recordId=p.id
          WHERE ${scope} AND ${externalReceipt} AND p.paidAt<${endOfTodaySoFar}`,
      ]);
      invoiceCountToday = Number(counts.today);
      invoiceCountMonth = Number(counts.month);
      unpaidInvoicesCount = Number(counts.unpaid);
      totalAllTimeInvoiceRevenue = Number(amounts.total ?? 0);
      if (!financials || !Number.isSafeInteger(totalAllTimeInvoiceRevenue)) throw Error('Dashboard receipts unavailable');
      invoiceRevenue = financials.totals.collected;
      invoiceRevenueToday = Number(amounts.today ?? 0);
    } catch (e) {
      unavailable.push('invoiceRevenue');
      logError('[Dashboard] Error calculating invoice revenue:', e);
    }

    // Comprehensive total revenue across all authorized services (disjoint streams, zero double counting)
    const revenueMonth = combineComprehensiveRevenue({
      hotspotVoucherRevenue: voucherRevenue,
      broadbandInvoiceRevenue: invoiceRevenue,
    });
    const revenueToday = combineComprehensiveRevenue({
      hotspotVoucherRevenue: voucherRevenueToday,
      broadbandInvoiceRevenue: invoiceRevenueToday,
    });

    // ==================== 8. Agent Voucher Sales (this month, scoped & historical pricing) ====================
    const agentSalesData: { agentId: string; agentName: string; sold: number; revenue: number }[] = [];
    const agentSalesTotal = { count: 0, revenue: 0 };
    if (canFinance) try {
      // V23 C02/C03: Database-side grouped aggregation by agentId (snapshot amounts only).
      const agentBaseWhere = {
        ...(scopedVoucherWhere as any),
        agentId: { not: null },
        ...voucherSaleWhere(startOfMonth, monthEnd),
      };
      const snapByAgent = await prisma.hotspotVoucher.groupBy({
        by: ['agentId'], where: agentBaseWhere,
        _count: { _all: true }, _sum: { snapshotSellingPrice: true },
      });

      const agentMap = new Map<string, { sold: number; revenue: number }>();
      for (const row of snapByAgent) {
        if (!row.agentId) continue;
        const entry = agentMap.get(row.agentId) ?? { sold: 0, revenue: 0 };
        entry.sold += Number(row._count?._all ?? 0);
        entry.revenue += Number(row._sum?.snapshotSellingPrice ?? 0);
        agentMap.set(row.agentId, entry);
      }

      const agentIds = [...agentMap.keys()];
      const agents =
        agentIds.length > 0
          ? await prisma.agent.findMany({
              where: { id: { in: agentIds } },
              select: { id: true, name: true },
            })
          : [];
      const agentNameMap = new Map(agents.map((a) => [a.id, a.name]));

      for (const [agentId, data] of agentMap.entries()) {
        agentSalesData.push({
          agentId,
          agentName: agentNameMap.get(agentId) ?? agentId,
          sold: data.sold,
          revenue: data.revenue,
        });
        agentSalesTotal.count += data.sold;
        agentSalesTotal.revenue += data.revenue;
      }
      agentSalesData.sort((a, b) => b.sold - a.sold);
      agentSalesData.splice(5);
    } catch (e) {
      unavailable.push('agents');
      logError('[Dashboard] Error loading agent sales:', e);
    }

    // ==================== 9. RADIUS Auth Log (Global SUPER_ADMIN only to prevent cross-tenant leakage) ====================
    let radiusAuthLog: { username: string; reply: string; authdate: Date | string }[] = [];
    const radiusAuthStats = { acceptToday: 0, rejectToday: 0 };
    if (operatorScope.isGlobal && !cleanRouterFilter) {
      try {
        [radiusAuthLog, radiusAuthStats.acceptToday, radiusAuthStats.rejectToday] = await Promise.all([
          prisma.radpostauth.findMany({
            orderBy: { authdate: 'desc' },
            take: 15,
            select: { username: true, reply: true, authdate: true },
          }),
          prisma.radpostauth.count({
            where: { reply: 'Access-Accept', authdate: { gte: startOfToday } },
          }),
          prisma.radpostauth.count({
            where: { reply: 'Access-Reject', authdate: { gte: startOfToday } },
          }),
        ]);
      } catch (e) {
        logError('[Dashboard] Error loading RADIUS auth log:', e);
      }
    }

    // ==================== Recent Activities (Global SUPER_ADMIN only) ====================
    const activities = operatorScope.isGlobal && !cleanRouterFilter ? await getRecentActivities(10) : [];

    // ==================== System Status ====================
    const databaseStatus = true;
    const apiStatus = true;

    let radiusStatus: boolean | null = null;
    try {
      const { stdout } = await execFileAsync('systemctl', ['is-active', 'freeradius'], { timeout: 3000 });
      radiusStatus = stdout.trim() === 'active';
    } catch (err: unknown) {
      const out = String((err as { stdout?: unknown })?.stdout || '').trim();
      if (out && out !== 'unknown') {
        radiusStatus = false;
      } else {
        // An open row can outlive a stopped daemon. No evidence means unknown.
        radiusStatus = coverage?.sources.some(r=>r.state==='ready'&&
          (r.startAt||r.interimAt||r.stopAt))?true:null;
      }
    }

    return NextResponse.json({
      success: true,
      stats: {
        // 6 Prominent Hotspot Voucher KPIs
        totalVouchers,
        onlineHotspotUsers,
        activeSessionsHotspot,
        activeVouchers,
        unusedVouchers,
        expiredVouchers,
        disabledVouchers,
        disabledVouchersOverlapNote: 'الكروت الموقوفة (Auth-Type := Reject) قد تتداخل مع حالات WAITING/ACTIVE/EXPIRED.',
        // Compact Broadband / PPPoE Summary
        totalPppoeUsers,
        activePppoeUsers,
        onlinePppoeUsers,
        activeSessionsPPPoE,
        isolatedCount,
        suspendedCount,
        newRegistrations,
        ...(canFinance ? {
        upcomingInvoices,
        dueSummary,
        // Comprehensive Total Revenue (non-duplicated across services)
        totalRevenueMonth: revenueMonth.total,
        totalRevenueMonthFormatted: formatHadramoutCurrency(revenueMonth.total),
        totalRevenueToday: revenueToday.total,
        totalRevenueTodayFormatted: formatHadramoutCurrency(revenueToday.total),
        revenueBreakdown: revenueMonth,
        revenueTodayBreakdown: revenueToday,
        pricingSource: { historicalSnapshots: revenueHistoricalSnapshots, profileFallbacks: 0, unestablishedCount },
        // Individual service streams (backward compatible)
        voucherRevenue,
        voucherRevenueFormatted: formatHadramoutCurrency(voucherRevenue),
        voucherRevenueToday,
        voucherRevenueTodayFormatted: formatHadramoutCurrency(voucherRevenueToday),
        invoiceRevenue,
        invoiceRevenueFormatted: formatHadramoutCurrency(invoiceRevenue),
        invoiceRevenueToday,
        invoiceRevenueTodayFormatted: formatHadramoutCurrency(invoiceRevenueToday),
        invoiceCountToday,
        invoiceCountMonth,
        unpaidInvoicesCount,
        totalAllTimeRevenue: totalAllTimeInvoiceRevenue,
        totalAllTimeRevenueFormatted: formatHadramoutCurrency(totalAllTimeInvoiceRevenue),
        } : {}),
      },
      ...(canFinance ? { financials, agentSales: agentSalesData, agentSalesTotal } : {}),
      coverage: coverage && { ...coverage, confirmedAccounts:coverage.canCount?onlineHotspotUsers+onlinePppoeUsers:null,
        confirmedSessions:coverage.canCount?activeSessionsPPPoE+activeSessionsHotspot:null, unconfirmed:radiusReceipts?.unconfirmed??0 },
      sessionFreshness,
      radiusReceipts,
      unavailable,
      quality: {
        unavailable,
        incompleteRouters: sessionFreshness
          ? new Set(sessionFreshness.observations.filter(o => o.status !== 'ready').map(o => o.routerId)).size
          : localRouterIds.length,
        measuredAt: now.toISOString(),
      },
      routers: allowedRouters.map((r) => ({ id: r.id, name: r.name, nasname: r.nasname })),
      selectedRouterId: cleanRouterFilter || 'all',
      scope: {
        isGlobal: operatorScope.isGlobal,
        role: operatorScope.role,
      },
      activities,
      systemStatus: {
        radius: radiusStatus,
        database: databaseStatus,
        api: apiStatus,
      },
      radiusAuthLog,
      radiusAuthStats,
      periodLabel,
      monthKey,
      isCurrentMonth,
      timezone: 'Asia/Aden',
    });
  } catch (error: unknown) {
    logError("Dashboard stats error:", error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'تعذر تحميل إحصائيات لوحة التحكم' },
      { status: 500 },
    );
  }
}
