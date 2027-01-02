import { Prisma } from '@prisma/client';
import { protectionPlan } from '@/server/services/voucher-protection';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { readVoucherBalance } from '@/server/services/radius/voucher-balance';
import { changeVoucherAccess } from '@/server/services/voucher-access';
import { sendDisconnectRequest } from '@/server/services/radius/coa.service';
import { audit, authority, batchTargets, checkBatch, deny, id, scoped, type Authority, type Credential, type DB } from './authority';

const batch = z.string().regex(/^BATCH-[a-f0-9]{24}$/);
const command = z.enum(['pause', 'stop', 'resume', 'retry', 'delete', 'archive']);
const rights = {
  pause: 'vouchers.freeze',
  stop: 'vouchers.pause',
  resume: 'vouchers.resume',
  retry: 'vouchers.disconnect',
  delete: 'vouchers.delete',
  retire: 'vouchers.retire',
  archive: 'vouchers.archive',
} as const;
const reasons = {
  pause: 'تجميد مفوّض',
  stop: 'إيقاف مفوّض',
  resume: 'استئناف مفوّض',
  retry: 'إعادة التحقق من فصل الكرت',
};
export async function stockScope(db: DB, ctx: Authority, batchCode: string) {
  checkBatch(ctx, batchCode);
  const saved = await db.voucherUsageScope.findFirst({ where: { batchCode, ownerId: ctx.member.organizationId } });
  if (!saved?.primaryRouter || !['routers', 'networks', 'owner'].includes(saved.kind)) deny();
  if (await db.hotspotVoucher.findFirst({where:{batchCode,agentId:{not:null}},select:{id:true}})) deny();
  const targets = batchTargets(saved.snapshot, saved.primaryRouter, ctx.routers);
  scoped(ctx, 'vouchers.batch_history', targets);
  const scope = scoped(ctx, 'vouchers.view', targets);
  return {
    scope,
    targets,
    where: { retiredAt: null, batchCode, agentId: null, routerId: saved.primaryRouter, usageBinding: { batchCode } },
  };
}

export async function delegatedBalance(ctx: Authority, data: unknown) {
  const {batchCode,card}=z.object({batchCode:batch,card:id}).strict().parse(data);
  const {targets,where}=await stockScope(prisma,ctx,batchCode);
  const scope=scoped(ctx,'vouchers.balance.view',targets);
  if (!await prisma.hotspotVoucher.count({where:{...where,id:card}}) ||
      await prisma.voucherRadiusGrant.count({where:{voucherId:card,routerId:{notIn:targets}}})) deny();
  const balance=await readVoucherBalance(prisma,scope,card);
  if (!balance) deny();
  return {...balance,code:undefined};
}

export async function inventoryPage(ctx: Authority, data: unknown) {
  const { batchCode, page } = z
    .object({ batchCode: batch, page: z.number().int().min(1).max(1250) })
    .strict()
    .parse(data);
  const { targets, where } = await stockScope(prisma, ctx, batchCode);
  const allows = (op:Parameters<typeof scoped>[1])=>targets.every(t=>ctx.rights.get(op)?.includes(t));
  const history=allows('vouchers.removal.history') ? await prisma.managementEvent.findMany({
    where:{organizationId:ctx.member.organizationId,action:'VOUCHER_REMOVED', resource:batchCode},
    orderBy:{createdAt:'desc'},take:10,select:{createdAt:true,evidence:true},
  }) : undefined;
  const [rows, info] = await Promise.all([
    prisma.hotspotVoucher.findMany({
      where,
      take: 21,
      skip: (page - 1) * 20,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        pausedAt: true,
        pauseFreeze: true,
        status: true,
        pauseRevision: true,
        cancelledAt: true,
        firstLoginAt: true,
        soldAt: true,
        settledAt: true,
        disconnectState: true,
      },
    }),
    prisma.voucherIssueBatch.findUniqueOrThrow({
      where: { batchCode },
      select: { printCount: true, total: true, issued: true },
    }),
  ]);
  const ids = rows.map(r=>r.id);
  const plan = ids.length ? await protectionPlan(prisma,Prisma.sql`FROM hotspot_vouchers v
    WHERE v.retired_at IS NULL AND v.id IN (${Prisma.join(ids)})`,ids,true,false,true) : null;
  const extra = ids.length ? await prisma.voucherRadiusGrant.findMany({where:{voucherId:{in:ids},
    routerId:{notIn:targets}},select:{voucherId:true}}) : [];
  const unavailable = new Set([...extra.map(v=>v.voucherId),...plan?.transferred ?? [],...plan?.blocked.map(v=>v.id) ?? []]);
  const archived = new Map((await prisma.managementResource.findMany({
    where: {
      kind: 'voucher-archive', organizationId: ctx.member.organizationId, routerId: where.routerId,
      resourceId: { in: rows.map(r => r.id) }, proof: batchCode,
    },
    select: { resourceId: true, createdAt: true },
  })).map(r => [r.resourceId, r.createdAt]));
  const permits = (op: keyof typeof rights) => targets.every((t) => ctx.rights.get(rights[op])?.includes(t));
  return {
    page,
    more: rows.length > 20, history,
    removeBatch:info.issued===info.total && allows('vouchers.retire.batch'),
    deleteBatch:info.issued===info.total && allows('vouchers.delete.batch'),
    removeExpired:info.issued===info.total && allows('vouchers.retire.expired'),
    cards: rows.slice(0, 20).map((v, i) => {
      const actions: (keyof typeof rights)[] = [];
      const archivedAt = archived.get(v.id);
      if (!v.cancelledAt && v.status === 'EXPIRED' && !archivedAt && info.issued === info.total && permits('archive'))
        actions.push('archive');
      if (!archivedAt && !v.cancelledAt && v.status !== 'EXPIRED' && info.issued === info.total) {
        if (v.pausedAt) {
          if (permits('resume')) actions.push('resume');
          if (permits('retry') && v.disconnectState === 'pending') actions.push('retry');
        } else {
          if (permits('retry') && permits('pause')) actions.push('pause');
          if (permits('retry') && permits('stop')) actions.push('stop');
        }
      }
      if (plan && !unavailable.has(v.id)) {
        const active = plan.active.some(a=>a.id===v.id);
        if (permits('delete') && plan.hard.some(a=>a.id===v.id)) actions.push('delete');
        if (permits('retire') && (!active || (permits('retry') && permits('stop')))) actions.push('retire');
      }
      return {
        id: v.id,
        balance:allows('vouchers.balance.view') && !unavailable.has(v.id),
        bulkRetire:allows('vouchers.retire.bulk') && !unavailable.has(v.id) &&
          (!plan?.active.some(a=>a.id===v.id) || (permits('retry') && permits('stop'))),
        bulkDelete:allows('vouchers.delete.bulk') && !unavailable.has(v.id) && plan?.hard.some(a=>a.id===v.id),
        bulkAuto:!unavailable.has(v.id) && (plan?.hard.some(a=>a.id===v.id) ? allows('vouchers.delete.bulk') :
          allows('vouchers.retire.bulk') && (!plan?.active.some(a=>a.id===v.id) || (permits('retry') && permits('stop')))),
        number: (page - 1) * 20 + i + 1,
        revision: v.pauseRevision,
        actions,
        archivedAt,
        state: archivedAt ? 'ARCHIVED' : v.cancelledAt ? 'CANCELLED' : v.pausedAt ? (v.pauseFreeze ? 'FROZEN' : 'STOPPED') : v.status,
        disconnect: v.disconnectState,
      };
    }),
  };
}

// Use the existing central transition and deletion transactions. Never accept
// a financial adjustment, raw code, arbitrary target or agent request here.
export async function transition(ctx: Authority, credentials: Credential, data: unknown) {
  const { batchCode, card, revision, action } = z
    .object({
      batchCode: batch,
      card: id,
      revision: z.number().int().nonnegative(),
      action: command,
      confirm: z.literal(true),
    })
    .strict()
    .parse(data);
  if (action === 'delete') deny(); // Any removal requires a bound preview.
  const { scope } = await stockScope(prisma, ctx, batchCode);
  const check = async (db: DB, write: boolean) => {
    const live = await authority(db, credentials, write);
    const { targets, where } = await stockScope(db, live, batchCode);
    scoped(live, rights[action], targets);
    if (action === 'pause' || action === 'stop') scoped(live, 'vouchers.disconnect', targets);
    const current = await db.hotspotVoucher.findFirst({
      where: { ...where, id: card, cancelledAt: null },
      select: { status: true, pauseRevision: true },
    });
    if (await db.managementResource.findUnique({
      where: { kind_resourceId: { kind: 'voucher-archive', resourceId: card } },
    })) deny();
    if (!current || (write && current.pauseRevision !== revision)) deny();
    const info = await db.voucherIssueBatch.findUniqueOrThrow({ where: { batchCode } });
    if (info.issued !== info.total) deny();
    if (action === 'archive') {
      if (current.status !== 'EXPIRED' || !write) deny();
      // An owner inventory marker never changes quota, status, or AAA data.
      await db.managementResource.create({ data: {
        kind: 'voucher-archive', resourceId: card, organizationId: live.member.organizationId,
        routerId: where.routerId, proof: batchCode,
      } });
    }
    if (write)
      await audit(
        db,
        live.member.userId,
        'CARD_' + action.toUpperCase(),
        live.member.organizationId,
        live.member,
        card,
        { revision, batchCode },
      );
  };
  if (action === 'archive') {
    await prisma.$transaction(tx => check(tx, true), { isolationLevel: 'Serializable' });
    return { archived: true };
  }
  return changeVoucherAccess(
    scope,
    { id: card, action, revision, reason: reasons[action] },
    async (...args) => {
      await check(prisma, false);
      return sendDisconnectRequest(...args);
    },
    (tx) => check(tx, true),
  );
}
