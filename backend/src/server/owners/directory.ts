import {agentChannel,agencyProof} from './agent-editions';
import { originTotals } from './history';
import { terminalReview, detachRequest, detachTerminal } from './terminal-review';
import { transferRequest, transferRouters } from './transfer';
import { externalReceipt } from '@/server/finance/payment-receipts';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { accountEmail } from '@/server/services/account-email';
import {
  access,
  fingerprint,
  audit,
  deny,
  enabled,
  id,
  inventory,
  operations,
  resolveGrants,
  batchTargets,
  grants,
  templates,
  type DB,
} from './authority';

const revision = z.number().int().positive();
const organization = { organizationId: id };
const person = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{N}._-]{3,60}$/u),
    name: id,
    phone: z.string().trim().max(32).optional(),
    email: accountEmail,
    password: z
      .string()
      .min(12)
      .max(72)
      .refine((p) => Buffer.byteLength(p) <= 72),
  })
  .strict();
const change = {
  ...organization,
  policy: access,
  futureConfirmed: z.boolean(),
  clearBatchLimit: z.literal(true).optional(),
  version: revision.optional(),
  userId: id.optional(),
};
const command = z.discriminatedUnion('action', [
  transferRequest,
  detachRequest,
  z.object({action:z.literal('history'),...organization,month:z.string().regex(/^\d{4}-\d{2}$/).optional()}).strict(),
  z
    .object({
      action: z.literal('unassigned'),
      kind: z.enum(['receipt', 'invoice']),
      page: z.number().int().min(1).max(100000),
    })
    .strict(),
  z
    .object({
      action: z.literal('bind'),
      ...organization,
      kind: z.enum(['profile', 'antenna', 'terminal','agent']),
      resourceId: id,
      enrollment: z.enum(['offer','cancel']).optional(),
      routerId: id.optional(),
      confirm: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal('createOrg'), name: id }).strict(),
  z
    .object({ action: z.literal('updateOrg'), ...organization, name: id, active: z.boolean(), version: revision })
    .strict(),
  z
    .object({
      action: z.literal('network'),
      ...organization,
      name: id,
      routerIds: z.array(id).min(1).max(1000),
      confirm: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('assign'),
      ...organization,
      networkId: id,
      routerIds: z.array(id).min(1).max(1000),
      confirm: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('adopt'),
      ...organization,
      networkId: id,
      legacyOwnerId: id,
      confirm: z.literal(true),
      reason: id,
    })
    .strict(),
  z.object({ action: z.literal('preview'), ...change }).strict(),
  z.object({ action: z.literal('save'), ...change, person: person.optional() }).strict(),
  z.object({ action: z.literal('revoke'), sessionId: id }).strict(),
  z.object({ action: z.literal('reset'), userId: id, password: person.shape.password }).strict(),
]);

async function requireRoot(db: DB, actorId: string) {
  const actor = await db.adminUser.findUnique({ where: { id: actorId }, select: { role: true, isActive: true } });
  if (!actor?.isActive || actor.role !== 'SUPER_ADMIN') deny();
}

export async function directory(actor: string) {
  enabled();
  await requireRoot(prisma, actor);
  const [
    organizations,
    networks,
    routers,
    people,
    members,
    sessions,
    events,
    review,
    profiles,
    agents,
    antennas,
    terminals,
    resources,
  ] = await Promise.all([
    prisma.managementOrganization.findMany({ orderBy: { name: 'asc' } }),
    prisma.radiusNetwork.findMany({ select: { id: true, name: true, ownerId: true, organizationId: true } }),
    prisma.router.findMany({
      select: {
        id: true,
        name: true,
        isActive: true,
        authMode: true,
        membership: { select: { networkId: true } },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.adminUser.findMany({
      where: { role: 'NETWORK_ADMIN' },
      select: { id: true, name: true, username: true, isActive: true, lastLogin: true },
    }),
    prisma.managementMembership.findMany(),
    prisma.managementSession.findMany({
      where: { revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, membershipId: true, channel: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.managementEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.managementOrigin.groupBy({ by: ['kind'], where: { organizationId: null }, _count: true }),
    prisma.hotspotProfile.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    agentChannel()?prisma.agent.findMany({where:{isActive:true,routerId:{not:null}},select:{id:true,name:true}}):[],
    prisma.antennaNode.findMany({ where: { state: { not: 'ARCHIVED' } }, select: { id: true, name: true } }),
    prisma.starlinkTerminal.findMany({ select: terminalReview }),
    prisma.managementResource.findMany({
      where: { kind: { in: ['profile', 'antenna', 'terminal', 'agent'] } },
      select: { kind: true, resourceId: true, organizationId: true, routerId: true, proof: true },
    }),
  ]);
  return {
    agents, profiles,
    antennas,
    terminals:terminals.map(t=>({id:t.id,name:t.name,routerId:t.routerId,
      ...(t.profiles.length?{digest:fingerprint(JSON.stringify(t)),linkedFiles:t.profiles.length}:{})})),

    resources: resources.map(({proof,...resource}) => ({
      ...resource, ...(resource.kind==='antenna' && proof.startsWith('offer:') ? {offered:true} : {}),
    })),
    organizations,
    networks,
    routers,
    people,
    members,
    sessions,
    events,
    review,
    templates,
    cashReview:process.env.TENANT_CASH_REVIEW_ENABLED==='true',
    plansEnabled: process.env.TENANT_PLANS_ENABLED==='true',
    operations,
  };
}

export async function administer(actor: string, input: unknown) {
  enabled();
  const x = command.parse(input);
  if (x.action === 'unassigned') {
    // Read on demand, outside the serializable grant mutation path. Older
    // records may not have an origin row at all. Do not consult today's NAS.
    await requireRoot(prisma, actor);
    type Entry = { id: string; amount: number; total: string; records: bigint };
    const offset = (x.page - 1) * 30;
    const result =
      x.kind === 'receipt'
        ? await prisma.$queryRaw<Entry[]>`
      SELECT p.id,p.amount,CAST(SUM(p.amount) OVER() AS CHAR) total,COUNT(*) OVER() records
      FROM payments p JOIN invoices i ON i.id=p.invoiceId
      LEFT JOIN management_origins o ON o.kind='receipt' AND o.recordId=p.id
      WHERE (o.organizationId IS NULL OR o.routerId IS NULL OR o.networkId IS NULL) AND ${externalReceipt}
      ORDER BY p.paidAt DESC,p.id LIMIT 30 OFFSET ${offset}`
        : await prisma.$queryRaw<Entry[]>`
      SELECT i.id,i.amount,CAST(SUM(i.amount) OVER() AS CHAR) total,COUNT(*) OVER() records
      FROM invoices i LEFT JOIN management_origins o ON o.kind='invoice' AND o.recordId=i.id
      WHERE o.organizationId IS NULL OR o.routerId IS NULL OR o.networkId IS NULL
      ORDER BY i.id LIMIT 30 OFFSET ${offset}`;
    await requireRoot(prisma, actor);
    const records = Number(result[0]?.records ?? 0);
    if (!records && offset) deny();
    return {
      page: x.page,
      kind: x.kind,
      total: result[0]?.total ?? '0',
      records,
      more: records > offset + result.length,
      rows: result.map(({ id, amount }) => ({ id, amount })),
    };
  }
  const password = x.action === 'save' ? x.person?.password : x.action === 'reset' ? x.password : null;
  const hash = password ? await bcrypt.hash(password, 12) : null;
  return prisma.$transaction(
    async (db) => {
      await requireRoot(db, actor);
      if (x.action === 'history') {
        const sites = await db.radiusNetwork.findMany({
          where:{organizationId:x.organizationId},select:{id:true,name:true},orderBy:{id:'asc'},
        });
        return originTotals(db,x.organizationId,sites,x.month);
      }
      if (x.action === 'detachTerminal') return detachTerminal(db,actor,x);
      if (x.action === 'transfer') return transferRouters(db, actor, x);
      if (x.action === 'createOrg') {
        const org = await db.managementOrganization.create({ data: { id: randomUUID(), name: x.name } });
        await audit(db, actor, 'ORGANIZATION_CREATE', org.id, null);
        return { id: org.id };
      }
      if (x.action === 'revoke') {
        const s = await db.managementSession.update({
          where: { id: x.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
          include: { membership: true },
        });
        await audit(db, actor, 'SESSION_END', s.membership.organizationId, s.membership, s.id);
        return { ok: true };
      }
      if (x.action === 'reset') {
        await db.adminUser.update({ where: { id: x.userId, role: 'NETWORK_ADMIN' }, data: { password: hash! } });
        await db.managementSession.updateMany({
          where: { membership: { userId: x.userId }, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await db.adminTwoFactorPending.deleteMany({ where: { userId: x.userId } });
        await audit(db, actor, 'PASSWORD_RESET', null, null, x.userId);
        return { ok: true };
      }
      const org = x.organizationId;
      if (x.action === 'updateOrg') {
        await db.managementOrganization.update({
          where: { id: org, version: x.version },
          data: { name: x.name, active: x.active, version: { increment: 1 } },
        });
        await db.managementSession.updateMany({
          where: { membership: { organizationId: org }, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await audit(db, actor, 'ORGANIZATION_UPDATE', org, null, null, { active: x.active });
        return { ok: true };
      }
      const organization = await db.managementOrganization.findUniqueOrThrow({ where: { id: org, active: true } });
      if (organization.id !== org) deny();
      if (x.action === 'bind') {
        const resourceId = x.resourceId;
        const routerId = x.routerId ?? null;
        if (
          x.kind !== 'profile' &&
          (!routerId ||
            !(await db.radiusMember.findFirst({ where: { routerId, network: { organizationId: org } } })))
        )
          deny();
        if (x.enrollment && x.kind!=='antenna') deny();
        if (x.enrollment==='cancel') {
          const key={kind:x.kind,resourceId,organizationId:org,routerId};
          const offer=await db.managementResource.findFirst({where:key});
          if (!offer?.proof.startsWith('offer:') || offer.resourceId!==resourceId || offer.routerId!==routerId) deny();
          // This is an unaccepted reservation only. An accepted binding cannot be removed here.
          const released=await db.managementResource.deleteMany({where:{...key,proof:offer.proof}});
          if (released.count!==1) deny();
          await audit(db,actor,'ANTENNA_OFFER_CANCEL',org,null,resourceId,{routerId});
          return {cancelled:true};
        }
        let proof: string;
        if (x.kind === 'profile') {
          if (routerId && !await db.radiusMember.findFirst({where:{routerId,network:{organizationId:org}}})) deny();
          const row = await db.hotspotProfile.findUniqueOrThrow({ where: { id: resourceId, isActive: true } });
          proof = row.createdAt.toISOString();
        } else if (x.kind === 'agent') {
          if(!routerId||!agentChannel())deny();
          const row=await db.agent.findUniqueOrThrow({where:{id:resourceId,isActive:true},
            select:{id:true,routerId:true,createdAt:true,router:{select:{membership:{select:{assignedAt:true}}}}}});
          if(!row.router?.membership||row.id!==resourceId||row.routerId!==routerId)deny();
          proof=agencyProof(row.createdAt,row.router.membership.assignedAt);
        } else if (x.kind === 'antenna') {
          const row = await db.antennaNode.findUniqueOrThrow({ where: { id: resourceId } });
          if (row.state === 'ARCHIVED' || (row.routerId !== routerId && row.routerId !== 'airOS-local')) deny();
          proof = row.fingerprint + '@' + row.createdAt.toISOString();
          if (x.enrollment==='offer') {
            if (row.routerId!==routerId || row.id!==resourceId) deny();
            proof = 'offer:'+row.revision+':'+proof;
          }
        } else {
          const row = await db.starlinkTerminal.findUniqueOrThrow({ where: { id: resourceId } });
          if (row.routerId && row.routerId !== routerId) deny();
          proof = row.linkVersion + '@' + row.createdAt.toISOString();
        }
        await db.managementResource.create({
          data: { resourceId, organizationId: org, routerId, proof, kind: x.kind },
        });
        await audit(db, actor, x.enrollment==='offer'?'ANTENNA_OFFER':'BIND_RESOURCE', org, null, resourceId, { kind: x.kind, routerId });
        return { ok: true };
      }
      if (x.action === 'adopt') {
        // Only unassigned legacy networks may be adopted. No transfer or rewriting sold grants.
        const old = await db.radiusNetwork.findUniqueOrThrow({ where: { id: x.networkId, organizationId: null } });
        if (old.ownerId !== x.legacyOwnerId) deny();
        await db.radiusNetwork.update({
          where: { id: old.id, organizationId: null },
          data: { organizationId: org },
        });
        const proof = await audit(db, actor, 'NETWORK_ADOPT', org, null, old.id, {
          legacyOwner: old.ownerId,
          reason: x.reason,
        });
        await db.$executeRaw`INSERT INTO radius_adoptions(networkId,legacyOwner,organizationId,eventId,adoptedAt)
          VALUES (${old.id},${old.ownerId},${org},${proof.id},${proof.createdAt})`;
        return { id: old.id };
      }
      if (x.action === 'network' || x.action === 'assign') {
        const selected = await db.router.findMany({
          where: { id: { in: x.routerIds }, membership: null },
          select: { id: true },
        });
        if (selected.length !== x.routerIds.length || selected.some((r) => !x.routerIds.includes(r.id))) deny();
        const network =
          x.action === 'network'
            ? await db.radiusNetwork.create({
                data: { id: randomUUID(), name: x.name, organizationId: org, ownerId: org, createdBy: actor },
              })
            : await db.radiusNetwork.findUniqueOrThrow({ where: { id: x.networkId, organizationId: org } });
        await db.radiusMember.createMany({
          data: x.routerIds.map((routerId) => ({ routerId, networkId: network.id, assignedBy: actor })),
        });
        await audit(db, actor, 'NETWORK_ASSIGN', org, null, network.id, { routers: x.routerIds });
        return { id: network.id };
      }
      const p = x.policy;
      if (!x.futureConfirmed && p.grants.some((g) => g.all || g.networks.length)) deny();
      const networks = await inventory(db, org);
      const { rights, routers, batchLimit, history } = resolveGrants(p.grants, networks, true);
      const existing = x.userId
        ? await db.managementMembership.findUnique({
            where: { organizationId_userId: { organizationId: org, userId: x.userId } },
          })
        : null;
      if (existing?.version !== x.version) deny();
      const priorLimit = existing && grants.parse(existing.grants).find(g => g.batches)?.batches;
      if (priorLimit && !batchLimit && !x.clearBatchLimit &&
          p.grants.some(g => ['vouchers.batch_history','vouchers.print'].includes(g.operation))) deny();
      if (batchLimit) {
        const saved = await db.voucherUsageScope.findMany({
          where: { ownerId: org, batchCode: { in: batchLimit }, kind: { in: ['routers','networks','owner'] } },
          select: { batchCode:true, snapshot:true, primaryRouter:true },
        });
        if (saved.length !== batchLimit.length) deny();
        for (const b of saved) {
          const targets = batchTargets(b.snapshot, b.primaryRouter, routers);
          if (!batchLimit.includes(b.batchCode) ||
              !targets.every(r => rights.get('vouchers.batch_history')?.includes(r))) deny();
        }
      }
      if (x.userId) {
        const u = await db.adminUser.findUniqueOrThrow({
          where: { id: x.userId, isActive: true, role: 'NETWORK_ADMIN', areaId: null },
        });
        if (u.id !== x.userId) deny();
      }
      if (x.action === 'preview') {
        const live =
          p.active &&
          Date.parse(p.startsAt) <= Date.now() &&
          (!p.endsAt || Date.parse(p.endsAt) > Date.now()) &&
          (p.web || p.app);
        return {
          organization: organization.name,
          live,
          batchLimit,
          previous: existing?.grants ?? [],
          history: live ? history : [],
          rights: live ? Object.fromEntries(rights) : {},
          denied: operations.filter((k) => !live || (k==='finance.history' ? !history.length : !rights.has(k))),
          future: p.grants.filter((g) => g.all || g.networks.length).map((g) => g.operation),
        };
      }
      if (Boolean(x.userId) === Boolean(x.person)) deny();
      const userId =
        x.userId ??
        (
          await db.adminUser.create({
            data: { ...x.person!, password: hash!, role: 'NETWORK_ADMIN' },
            select: { id: true },
          })
        ).id;
      const fields = { ...p, startsAt: new Date(p.startsAt), endsAt: p.endsAt ? new Date(p.endsAt) : null };
      const m = existing
        ? await db.managementMembership.update({
            where: { id: existing.id, version: existing.version },
            data: { ...fields, version: { increment: 1 } },
          })
        : await db.managementMembership.create({
            data: { ...fields, id: randomUUID(), organizationId: org, userId },
          });
      await db.managementSession.updateMany({
        where: { membershipId: m.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await audit(db, actor, 'MEMBERSHIP_SAVE', org, m, userId, {
        before: existing?.grants ?? [],
        after: p.grants,
        web: p.web,
        app: p.app,
        active: p.active,
      });
      return { id: m.id, userId, version: m.version };
    },
    { isolationLevel: 'Serializable', ...(x.action === 'transfer' ? { timeout: 30000 } : {}) },
  );
}
