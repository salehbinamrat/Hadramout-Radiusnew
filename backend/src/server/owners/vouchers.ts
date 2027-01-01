import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { changeVoucherAccess } from '@/server/services/voucher-access';
import { deleteVoucherSelection } from '@/server/services/voucher-deletion';
import { sendDisconnectRequest } from '@/server/services/radius/coa.service';
import { audit, authority, deny, id, scoped, type Authority, type Credential, type DB } from './authority';

const batch = z.string().regex(/^BATCH-[a-f0-9]{24}$/);
const command = z.enum(['pause', 'stop', 'resume', 'retry', 'delete']);
const rights = {
  pause: 'vouchers.freeze',
  stop: 'vouchers.pause',
  resume: 'vouchers.resume',
  retry: 'vouchers.disconnect',
  delete: 'vouchers.delete',
} as const;
const reasons = {
  pause: 'تجميد مفوّض',
  stop: 'إيقاف مفوّض',
  resume: 'استئناف مفوّض',
  retry: 'إعادة التحقق من فصل الكرت',
};
async function stockScope(db: DB, ctx: Authority, batchCode: string) {
  const saved = await db.voucherUsageScope.findFirst({ where: { batchCode, ownerId: ctx.member.organizationId } });
  if (!saved?.primaryRouter || !['routers', 'networks', 'owner'].includes(saved.kind)) deny();
  const sites = z
    .array(z.object({ id, networkId: id }))
    .min(1)
    .max(256)
    .parse(saved.snapshot);
  const targets = sites.map((s) => s.id);
  if (
    !targets.includes(saved.primaryRouter) ||
    sites.some((s) => !ctx.routers.some((r) => r.id === s.id && r.networkId === s.networkId))
  )
    deny();
  scoped(ctx, 'vouchers.batch_history', targets);
  const scope = scoped(ctx, 'vouchers.view', targets);
  return {
    scope,
    targets,
    where: { batchCode, agentId: null, routerId: saved.primaryRouter, usageBinding: { batchCode } },
  };
}

export async function inventoryPage(ctx: Authority, data: unknown) {
  const { batchCode, page } = z
    .object({ batchCode: batch, page: z.number().int().min(1).max(1250) })
    .strict()
    .parse(data);
  const { targets, where } = await stockScope(prisma, ctx, batchCode);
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
  const permits = (op: keyof typeof rights) => targets.every((t) => ctx.rights.get(rights[op])?.includes(t));
  return {
    page,
    more: rows.length > 20,
    cards: rows.slice(0, 20).map((v, i) => {
      const actions: (keyof typeof rights)[] = [];
      if (!v.cancelledAt && v.status !== 'EXPIRED' && info.issued === info.total) {
        if (v.pausedAt) {
          if (permits('resume')) actions.push('resume');
          if (permits('retry') && v.disconnectState === 'pending') actions.push('retry');
        } else {
          if (permits('retry') && permits('pause')) actions.push('pause');
          if (permits('retry') && permits('stop')) actions.push('stop');
          if (
            permits('delete') &&
            v.status === 'WAITING' &&
            !v.soldAt &&
            !v.firstLoginAt &&
            !v.settledAt &&
            !info.printCount
          )
            actions.push('delete');
        }
      }
      return {
        id: v.id,
        number: (page - 1) * 20 + i + 1,
        revision: v.pauseRevision,
        actions,
        state: v.cancelledAt ? 'CANCELLED' : v.pausedAt ? (v.pauseFreeze ? 'FROZEN' : 'STOPPED') : v.status,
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
    if (!current || (write && current.pauseRevision !== revision)) deny();
    const info = await db.voucherIssueBatch.findUniqueOrThrow({ where: { batchCode } });
    if (info.issued !== info.total) deny();
    if (action === 'delete') {
      if (info.printCount || current.status !== 'WAITING') deny();
      const attempts = await db.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM radius_attempts
        WHERE voucher_id=${card} AND outcome IN ('PENDING','ACCEPT')`;
      if (Number(attempts[0].n)) deny();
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
  if (action === 'delete') {
    await deleteVoucherSelection(
      prisma,
      { id: card, batchCode, agentId: null, pauseRevision: revision },
      1,
      (tx) => check(tx, true),
    );
    return { deleted: true };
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
