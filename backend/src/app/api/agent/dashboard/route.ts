import {agentEditions} from '@/server/owners/agent-editions';
import { routerPresence, currentSessionWhere } from '@/server/services/presence';
import { logError } from '@/server/logger';
import { distributionAccess, tree } from '@/server/auth/agent-distribution';
import { agentOperations, agentStatement } from '@/server/services/agent-operations';
import { agentStockContext } from '@/server/owners/agent-editions';
import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { agentStock } from '@/server/services/agent-stock';
import { prisma } from '@/server/db/client';
import { aggregateVoucherRevenueFromDbWithGaps, incompleteSnapshot } from '@/server/finance/historical-pricing';
import { voucherSaleWhere } from '@/server/finance/dashboard-financials';
import { dashboardPeriodEnd, parseAdenMonthRange, startOfAdenDayUtc } from '@/server/finance/aden-period';
import { requireAgentAuth } from '@/server/middleware/agent-auth';
import { qrisOwnOption } from '@/server/services/payment/qris-own.service';

// Keep the portal and installed apps compatible. "income" is the selling
// price, "total" is the commission. Neither is inferred from today's plan.
function periodStats({ summary, ...gaps }: Awaited<ReturnType<typeof aggregateVoucherRevenueFromDbWithGaps>>) {
  return {
    count: summary.count,
    income: summary.totalSellingPrice,
    total: summary.totalResellerFee,
    unestablishedCount: summary.unestablishedCount,
    ...gaps,
  };
}

// GET - Get agent dashboard data
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAgentAuth(request);
    if (!auth.authorized) return auth.response;
    const { agentId } = auth;

    const { searchParams } = new URL(request.url);
    if (searchParams.get('view') === 'identity') {
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, sessionVersion: auth.sessionVersion, isActive: true },
        select: { id: true, name: true, phone: true, balance: true },
      });
      if (!agent) return NextResponse.json({ error: 'انتهت الجلسة' }, { status: 401 });
      return NextResponse.json({ agent, binding: auth.binding }, {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
    // Pagination & filter params (V23 C05: bounded limits)
    const page = Math.min(100000, Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1));
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '20', 10) || 20));
    const status = searchParams.get('status') || '';
    const search = searchParams.get('search') || '';
    const profileId = searchParams.get('profileId') || '';

    const listOnly = searchParams.get('view') === 'vouchers';
    const agent = await prisma.agent.findUnique({
      where: { id: agentId }, include: tree,
    });

    if (!agent) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
    }

    const access = distributionAccess(agent);
    if (searchParams.get('view') === 'statement') {
      if (!Number.isInteger(page) || !agent.routerId || !access.active ||
          !await prisma.router.findFirst({where:{id:agent.routerId,isActive:true,authMode:'radius'},select:{id:true}})) {
        return NextResponse.json({error:'راجع الشبكة أو رقم الصفحة.'},{status:403});
      }
      return NextResponse.json(await agentStatement(agentId, agent.routerId, page, searchParams.get('unit')==='month'), {
        headers:{'Cache-Control':'private, no-store'},
      });
    }
    const {where:scope} = await agentStockContext(prisma,agent);
    // Preserve the sales history of retired cards while excluding them from stock.
    const salesScope = {AND:[{...scope,retiredAt:undefined}]};
    const voucherWhere: Prisma.hotspotVoucherWhereInput = { ...scope,
      ...(access.profileIds && {AND:{profileId:{in:access.profileIds}}}) };
    if (status === 'PAUSED') {
      voucherWhere.pausedAt = {not:null};
    } else if (status && status !== 'ALL') {
      voucherWhere.pausedAt = null;
      if (status !== 'WAITING' && status !== 'ACTIVE' && status !== 'EXPIRED' && status !== 'SOLD') {
        return NextResponse.json({ error: 'حالة الكرت غير صالحة' }, { status: 400 });
      }
      voucherWhere.status = status;
    }
    
    if (search) {
      voucherWhere.code = { contains: search };
    }
    
    if (profileId) {
      voucherWhere.profileId = profileId;
    }

    const totalVouchers = await prisma.hotspotVoucher.count({
      where: voucherWhere,
    });

    const allVouchers = await prisma.hotspotVoucher.findMany({
      where: voucherWhere,
      include: {
        profile: {include:{edition:{select:{title:true}}}},
        router: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    });
    
    const candidates=allVouchers.flatMap(v=>
      v.status==='WAITING' && v.batchCode?.startsWith('AGENT-') && v.profile.edition &&
      !v.agentPrintCount && !v.pausedAt && !v.soldAt && v.fundingSource==='WALLET' && v.settlementPoint==='ISSUE'
        ?[v.batchCode]:[]);
    const eligible=new Set<string>();
    if (access.canSell && access.canPrint && candidates.length && process.env.TENANT_CASH_DELIVERY_ENABLED==='true') {
      const {handoffEnabled}=await import('@/server/finance/cash-delivery');
      if(handoffEnabled()){
        const rows=await prisma.voucherIssueBatch.findMany({
          where:{batchCode:{in:candidates},printCount:0,total:1,issued:1,printDesignId:{not:null}},
          select:{batchCode:true},
        });
        for(const row of rows)eligible.add(row.batchCode);
      }
    }
    const now = new Date();
    const stats = listOnly ? undefined : await (async () => {
      // V23 B09/B10/B11 + C01/C03: Database-side grouped aggregation using immutable
      // historical price snapshots (missing amounts are reported separately) instead of loading all vouchers into RAM.
      const month = parseAdenMonthRange(null, now);
      if (!month.valid) throw new Error(month.error);
      const end = dashboardPeriodEnd(month, now);
      // Use the same Aden cut-off and SOLD-without-login rule as the admin dashboard.
      // Neither the voucher list filters nor its page limit apply to these totals.
      const todayWhere = { ...salesScope, ...voucherSaleWhere(startOfAdenDayUtc(now), end) };
      const [stock, statusGroups, sales] = await Promise.all([
        agent.routerId ? agentStock(prisma, {allowed:true, where:{routerId:agent.routerId}}, new Map([[agentId, access]]), now) : null,
        prisma.hotspotVoucher.groupBy({
          by: ['status'],
          where: scope,
          _count: { _all: true },
        }),
        prisma.$transaction(async tx => {
          const today = await aggregateVoucherRevenueFromDbWithGaps(tx, todayWhere);
          const currentMonth = await aggregateVoucherRevenueFromDbWithGaps(tx, {
            ...salesScope, ...voucherSaleWhere(month.startUtc, end),
          });
          const allTime = await aggregateVoucherRevenueFromDbWithGaps(tx, {
            ...salesScope, ...voucherSaleWhere(new Date(0), end),
          });
          const incompleteToday = today.summary.unestablishedCount > 0
            ? await tx.hotspotVoucher.findMany({
                where: { AND: [todayWhere, incompleteSnapshot], ...(access.profileIds && {profileId:{in:access.profileIds}}) },
                select: { id: true, code: true, snapshotSellingPrice: true, snapshotResellerFee: true, snapshotCostPrice: true },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: 10,
              })
            : [];
          return { today, currentMonth, allTime, incompleteToday };
        }, { isolationLevel: 'RepeatableRead' }),
      ]);

      let generatedCount = 0;
      const inventory = stock?.get(agentId);
      let soldCount = 0;
      let usedCount = 0;
      for (const row of statusGroups) {
        const cnt = Number(row._count?._all ?? 0);
        generatedCount += cnt;
        if (row.status === 'SOLD' || row.status === 'ACTIVE' || row.status === 'EXPIRED') soldCount += cnt;
        if (row.status === 'ACTIVE' || row.status === 'EXPIRED') usedCount += cnt;
      }

      return {
        currentMonth: periodStats(sales.currentMonth),
        allTime: periodStats(sales.allTime),
        today: {
          ...periodStats(sales.today),
          incompleteVouchers: sales.incompleteToday.map(v => ({
            id: v.id,
            code: v.code,
            sellingPrice: v.snapshotSellingPrice,
            resellerFee: v.snapshotResellerFee,
            missingCost: v.snapshotCostPrice === null,
          })),
        },
        generated: generatedCount,
        waiting: inventory?.available ?? 0,
        pausedStock: inventory?.paused ?? 0,
        cancelledStock: inventory?.cancelled ?? 0,
        sold: soldCount,
        used: usedCount,
      };
    })();

    const reserved=await prisma.managementResource.findMany({where:{kind:'profile'},select:{resourceId:true}});
    const publicProfiles = await prisma.hotspotProfile.findMany({
      where: {
        agentAccess: true,
        edition:null,id:{notIn:reserved.map(p=>p.resourceId),...(access.profileIds && {in:access.profileIds})},
        isActive: true,
      },
      select:{id:true,name:true,sellingPrice:true,resellerFee:true,speed:true,validityValue:true,validityUnit:true,
        usageQuota:true,usageDuration:true,usageDurationUnit:true,sharedUsers:true},
      orderBy: { name: 'asc' },
    });

    const privateProfiles=(await agentEditions(prisma,agent)).map(({profile:p,title,mode,edition,unit})=>({
      id:p.id,name:title,mode,edition,unit,sellingPrice:p.sellingPrice,resellerFee:p.resellerFee,speed:p.speed,
      validityValue:p.validityValue,validityUnit:p.validityUnit,usageQuota:p.usageQuota,
      usageDuration:p.usageDuration,usageDurationUnit:p.usageDurationUnit,sharedUsers:p.sharedUsers,
    }));
    const profiles=[...publicProfiles,...privateProfiles];
    const deposits = listOnly ? [] : await prisma.agentDeposit.findMany({
      where: { agentId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    const observedAt = new Date();
    const routerStatus=await routerPresence(prisma,agent.routerId,observedAt);
    const sessions=allVouchers.length?await prisma.radacct.groupBy({by:['username'],
      where:{username:{in:allVouchers.map(v=>v.code)},...currentSessionWhere(routerStatus,'hotspot',observedAt)},
      _max:{acctstarttime:true}}):[];
    const online = new Map(sessions.map(s=>[s.username,s._max.acctstarttime?.getTime() ?? 0]));
    const qris = listOnly ? null : await qrisOwnOption();
    const paymentGateways = listOnly ? [] : await prisma.paymentGateway.findMany({
      where: { isActive: true },
      select: {
        provider: true,
        name: true,
      },
    });

    // Parse speed string (e.g. "10M/5M") to downloadSpeed / uploadSpeed numbers
    const parseSpeed = (speed: string | null) => {
      if (!speed) return { downloadSpeed: 0, uploadSpeed: 0 };
      const part = speed.split(' ')[0]; // take first segment before space
      const [dl, ul] = part.split('/');
      const parse = (s: string | undefined) => {
        if (!s) return 0;
        const n = parseInt(s.replace(/[^0-9]/g, '')) || 0;
        return s.toLowerCase().includes('k') ? Math.ceil(n / 1000) : n;
      };
      return { downloadSpeed: parse(dl), uploadSpeed: parse(ul) };
    };

    return NextResponse.json({
      agent: {
        id: agent.id,
        role: access.role, canIssue: access.canIssue, canPrint: access.canPrint, canSell: access.canSell,
        dailyIssueLimit: agent.dailyIssueLimit, monthlyIssueLimit: agent.monthlyIssueLimit,
        name: agent.name,
        phone: agent.phone,
        email: agent.email,
        creditLimit: agent.creditLimit, creditUsed: agent.creditUsed,
        accrualPoint:agent.accrualPoint,creditReserved:agent.creditReserved,balanceReserved:agent.balanceReserved,
        availableCredit: agent.creditLimit - agent.creditUsed - agent.creditReserved,
        balance: agent.balance,
        minBalance: agent.minBalance,
        lastLogin: agent.lastLogin,
        voucherStock: stats?.waiting,
      },
      stats,
      recentOperations: searchParams.get('recent') === '1' && agent.routerId
        ? (await agentOperations(agentId, { allowed: true, where: {routerId: agent.routerId} }, 1, 5)).operations.map(({actor: _actor,...op})=>op)
        : [],
      profiles: profiles.map((p) => ({ ...p, usageQuota: p.usageQuota?.toString() ?? null, ...parseSpeed(p.speed) })),
      deposits: deposits.map((d) => ({
        id: d.id,
        amount: d.amount,
        status: d.status,
        paymentGateway: d.paymentGateway,
        paymentUrl: d.paymentUrl,
        targetBankName: d.targetBankName,
        targetBankAccountNumber: d.targetBankAccountNumber,
        targetBankAccountName: d.targetBankAccountName,
        senderAccountName: d.senderAccountName,
        senderAccountNumber: d.senderAccountNumber,
        receiptImage: d.receiptImage,
        note: d.note,
        paidAt: d.paidAt,
        expiredAt: d.expiredAt,
        createdAt: d.createdAt,
      })),
      paymentGateways: [
        ...paymentGateways.map((g) => ({ provider: g.provider, name: g.name })),
        ...(qris ? [{ provider: qris.provider, name: qris.name }] : []),
      ],
      vouchers: allVouchers.map((v) => ({
        id: v.id,
        code: v.code,
        batchCode: v.batchCode, soldAt:v.soldAt,
        ...(v.batchCode && eligible.has(v.batchCode) && {cashDelivery:true}),
        status: v.status, settlementPoint:v.settlementPoint,settledAt:v.settledAt,fundingSource:v.fundingSource,cancelledAt:v.cancelledAt, agentPrintCount:v.agentPrintCount, agentPrintedAt:v.agentPrintedAt,
        online:routerStatus?.state==='ready'&&routerStatus.services.includes('hotspot')?(online.get(v.code) ?? 0) >= v.createdAt.getTime():null, pausedAt:v.pausedAt, pauseRevision:v.pauseRevision,
        pauseFreeze:v.pauseFreeze, disconnectState:v.disconnectState,
        remainingSeconds:v.pauseFreeze && v.pausedAt && v.pauseDeadline
          ? Math.max(0,Math.floor((v.pauseDeadline.getTime()-(v.firstLoginAt?v.pausedAt:now).getTime())/1000))
          : v.expiresAt ? Math.max(0,Math.floor((v.expiresAt.getTime()-now.getTime())/1000)) : null,
        profileName: v.profile?.edition?.title || v.profile?.name || 'Unknown',
        sellingPrice: v.snapshotSellingPrice,
        resellerFee: v.snapshotResellerFee,
        routerName: v.router?.name || null,
        password: ['username_only', 'username-only'].includes(v.voucherType) ? '' : v.voucherType === 'different' ? v.password : v.code,
        voucherType: v.voucherType,
        validity: v.profile ? `${v.profile.validityValue} ${v.profile.validityUnit}` : null,
        speed: v.profile?.speed ?? null,
        usageQuota: v.profile?.usageQuota == null ? null : v.profile.usageQuota > BigInt(Number.MAX_SAFE_INTEGER)
          ? v.profile.usageQuota.toString() : Number(v.profile.usageQuota),
        usageDuration: v.profile?.usageDuration ?? null,
        firstLoginAt: v.firstLoginAt ? v.firstLoginAt.toISOString() : null,
        expiresAt: v.expiresAt ? v.expiresAt.toISOString() : null,
        createdAt: v.createdAt.toISOString(),
      })),
      pagination: {
        page,
        limit,
        total: totalVouchers,
        totalPages: Math.ceil(totalVouchers / limit),
      },
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    logError('تعذّر تحميل لوحة الوكيل');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
