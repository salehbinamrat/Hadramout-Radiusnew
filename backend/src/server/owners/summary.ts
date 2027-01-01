import { historicalTotals } from './history';
import { notifications } from './notifications';
import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { parseAdenMonthRange } from '@/server/finance/aden-period';
import { externalReceipt } from '@/server/finance/payment-receipts';
import { presencePlan, activeAddresses, samplePlan, summarizeCoverage } from '@/server/services/presence';
import { localSessionCounts } from '@/server/services/mikrotik/display-sampler';
import { readLiveSessionCounts } from '@/server/services/live-sessions';
import { deny, describe, scoped, type Authority, type Operation } from './authority';

async function presence(ctx: Authority, ids: string[], now: Date) {
  const scope = scoped(ctx, 'presence', ids);
  const selected = await prisma.router.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      isActive: true,
      authMode: true,
      ipAddress: true,
      nasname: true,
    },
  });
  const plan = await presencePlan(prisma, selected, now);
  const [counts, sample] = await Promise.all([
    readLiveSessionCounts(prisma, scope, null, activeAddresses(plan), now),
    samplePlan(plan).catch(() => null),
  ]);
  const local = localSessionCounts(sample?.sessions ?? [], undefined);
  const result = summarizeCoverage(plan, sample?.freshness ?? null, now);
  const pair = (source: typeof result.hotspot, users: number, sessions: number) => ({
    state: source.state,
    ready: source.ready,
    linked: source.linked,
    accounts: source.canCount ? users : null,
    sessions: source.canCount ? sessions : null,
    issues: source.issues,
  });
  return {
    state: result.state,
    registered: result.registered,
    linked: result.linked,
    waiting: result.waiting,
    disabled: result.disabled,
    ready: result.ready,
    failed: result.failed,
    disconnected: result.disconnected,
    eligibleRouters: plan.filter((r) => !['disabled', 'waiting'].includes(r.state)).length,
    unconfirmed: counts.receipts?.unconfirmed ?? 0,
    issues: result.issues,
    hotspot: pair(result.hotspot, counts.hotspotUsers + local.hotspotUsers, counts.hotspot + local.hotspot),
    pppoe: pair(result.pppoe, counts.pppoeUsers + local.pppoeUsers, counts.pppoe + local.pppoe),
    ...(ctx.rights.has('routers')
      ? { sources: result.sources.filter((r) => ctx.rights.get('routers')!.includes(r.id)) }
      : {}),
  };
}

export async function receipts(ctx: Authority, ids: string[], month?: string) {
  scoped(ctx, 'finance.receipts', ids);
  const period = parseAdenMonthRange(month);
  if (!period.valid || !ids.length) deny();
  const rows = await prisma.$queryRaw<Array<{ site: string; amount: bigint }>>`
    SELECT o.routerId AS site, SUM(p.amount) AS amount FROM management_origins o
    JOIN payments p ON p.id=o.recordId JOIN invoices i ON i.id=p.invoiceId
    WHERE o.kind='receipt' AND o.organizationId=${ctx.member.organizationId}
      AND o.routerId IN (${Prisma.join(ids)}) AND ${externalReceipt}
      AND p.paidAt>=${period.startUtc} AND p.paidAt<${period.endExclusiveUtc} GROUP BY o.routerId`;
  return {
    period: period.monthKey,
    currency: 'YER',
    amount: rows.reduce((sum, r) => sum + BigInt(r.amount), 0n).toString(),
    sites: ctx.routers
      .filter((r) => ids.includes(r.id))
      .map((r) => ({
        id: r.id,
        name: r.name,
        network: r.network,
        amount: String(rows.find((row) => row.site === r.id)?.amount ?? 0),
      })),
  };
}

async function devices(ctx: Authority, ids: string[], kind: 'antenna' | 'terminal') {
  const bindings = await prisma.managementResource.findMany({
    where: { organizationId: ctx.member.organizationId, kind, routerId: { in: ids } },
    take: 500,
    orderBy: { resourceId: 'asc' },
  });
  const proof = new Map(bindings.map((r) => [r.resourceId, r]));
  const where = { id: { in: [...proof.keys()] } };
  if (kind === 'antenna') {
    const rows = await prisma.antennaNode.findMany({
      where,
      select: {
        id: true,
        routerId: true,
        name: true,
        state: true,
        lastSeen: true,
        revision: true,
        fingerprint: true,
        createdAt: true,
      },
    });
    return rows
      .filter(
        (r) =>
          r.state !== 'ARCHIVED' &&
          proof.get(r.id)?.proof === r.fingerprint + '@' + r.createdAt.toISOString() &&
          (r.routerId === 'airOS-local' || r.routerId === proof.get(r.id)?.routerId),
      )
      .map(({ id, name, state, lastSeen, revision }) => ({
        name, state, lastSeen,
        ...(ctx.rights.get('antennas.remove')?.includes(proof.get(id)!.routerId!) ?
          { removal: { kind, id, revision } } : {}),
      }));
  }
  const rows = await prisma.starlinkTerminal.findMany({
    where,
    select: { id: true, routerId: true, name: true, linkVersion: true, createdAt: true, updatedAt: true,
      _count: { select: { profiles: true } } },
  });
  return rows
    .filter(
      (r) =>
        proof.get(r.id)?.proof === r.linkVersion + '@' + r.createdAt.toISOString() &&
        (!r.routerId || r.routerId === proof.get(r.id)?.routerId),
    )
    .map(r => ({
      name: r.name,
      ...(r.routerId && !r._count.profiles && ctx.rights.get('starlink.remove')?.includes(r.routerId) ?
        { removal: { kind, id: r.id, revision: r.linkVersion, updatedAt: r.updatedAt } } : {}),
    }));
}

export async function summary(
  ctx: Authority,
  filter: { networkId?: string; routerId?: string; month?: string; page?: number; alert?: string },
) {
  const info = describe(ctx);
  const selected = info.routers.filter(
    (r) =>
      (!filter.routerId || filter.routerId === r.id) && (!filter.networkId || r.networkId === filter.networkId),
  );
  const history = !filter.routerId && ctx.history?.some(n=>!filter.networkId || n.id===filter.networkId);
  if ((filter.routerId || filter.networkId) && !selected.length && !history) deny();
  const wanted = new Set(selected.map((r) => r.id));
  const now = new Date();
  const values: Record<string, unknown> = {};
  const jobs: Promise<void>[] = [];
  function load(op: Operation, read: (ids: string[]) => Promise<unknown>) {
    const ids = ctx.rights.get(op)?.filter((id) => wanted.has(id)) ?? [];
    if (ids.length)
      jobs.push(
        read(ids).then((data) => {
          values[op] = data;
        }),
      );
  }
  if (filter.alert && !ctx.rights.get('notifications.receive')?.some(r => wanted.has(r))) deny();
  load('notifications.receive', ids => notifications(ctx, ids, now, filter.alert));
  load('presence', (ids) => presence(ctx, ids, now));
  load('routers', async (ids) => {
    const rows = await prisma.router.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, authMode: true, isActive: true, nasname: true, ipAddress: true },
    });
    return (await presencePlan(prisma, rows, now)).map(
      ({ id, state, lastSuccess, authenticationAt, interimAt, stopAt }) => ({
        id,
        state,
        lastSuccess,
        authenticationAt,
        interimAt,
        stopAt,
      }),
    );
  });
  load('subscribers.count', (ids) =>
    prisma.pppoeUser.groupBy({ by: ['status'], where: { routerId: { in: ids } }, _count: true }),
  );
  load('subscribers.list', async (ids) => {
    const rows = await prisma.pppoeUser.findMany({
      where: { routerId: { in: ids } },
      orderBy: { id: 'asc' },
      take: 51,
      skip: 50 * ((filter.page ?? 1) - 1),
      select: { id: true, routerId: true, name: true, status: true },
    });
    const contacts = rows
      .slice(0, 50)
      .filter((r) => r.routerId && ctx.rights.get('subscribers.phone')?.includes(r.routerId));
    const phones = new Map(
      contacts.length
        ? (
            await prisma.pppoeUser.findMany({
              where: {
                id: { in: contacts.map((c) => c.id) },
                routerId: { in: ctx.rights.get('subscribers.phone')! },
              },
              select: { id: true, phone: true },
            })
          ).map((r) => [r.id, r.phone] as const)
        : [],
    );
    return {
      more: rows.length > 50,
      rows: rows
        .slice(0, 50)
        .map((r) => ({ name: r.name, routerId: r.routerId, status: r.status, phone: phones.get(r.id) })),
    };
  });
  if (history) jobs.push(historicalTotals(ctx,filter.networkId,filter.month).then(data=>{
    values['finance.history']=data;
  }));
  load('finance.receipts', (ids) => receipts(ctx, ids, filter.month));
  load('vouchers.count', (ids) =>
    prisma.hotspotVoucher.groupBy({
      by: ['status'],
      where: { retiredAt: null, routerId: { in: ids }, usageBinding: { snapshot: { ownerId: ctx.member.organizationId } } },
      _count: true,
    }),
  );
  load('antennas.view', (ids) => devices(ctx, ids, 'antenna'));
  load('starlink.view', (ids) => devices(ctx, ids, 'terminal'));
  await Promise.all(jobs);
  return { info, values, measuredAt: now.toISOString() };
}
