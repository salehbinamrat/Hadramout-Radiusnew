import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, managementMembership, antennaNode } from '@prisma/client';
import type { OperatorScope } from '@/server/auth/tenant-scope';

export type DB = Prisma.TransactionClient;
export type Channel = 'app' | 'web';
export const operations = [
  'plans.view',
  'plans.create',
  'plans.edit',
  'plans.clone',
  'plans.publish',
  'plans.unpublish',
  'plans.archive',
  'plans.delete',
  'plans.assign_routers',
  'plans.assign_networks',
  'plans.assign_all_owned',
  'plans.manage_pricing',
  'plans.view_cost',
  'plans.view_profit',
  'plans.manage_commission',
  'plans.manage_agents',
  'plans.manage_channels',
  'plans.manage_limits',
  'plans.manage_templates',
  'plans.manage_schedules',
  'plans.view_statistics',
  'plans.export',
  'plans.view_history',
  'plans.request_approval',
  'templates.view',
  'templates.create',
  'templates.edit',
  'templates.clone',
  'templates.delete',
  'templates.assign',
  'templates.preview_pdf',
  'templates.import',
  'templates.export',
  'templates.manage_layout',
  'presence',
  'routers',
  'subscribers.count',
  'subscribers.list',
  'subscribers.phone',
  'finance.receipts',
  'finance.history',
  'vouchers.count',
  'vouchers.issue',
  'vouchers.multi',
  'vouchers.owner',
  'vouchers.independent',
  'vouchers.view',
  'vouchers.freeze',
  'vouchers.pause',
  'vouchers.resume',
  'vouchers.disconnect',
  'vouchers.delete',
  'vouchers.retire',
  'vouchers.balance.view',
  'vouchers.delete.bulk',
  'vouchers.retire.bulk',
  'vouchers.delete.batch',
  'vouchers.retire.batch',
  'vouchers.retire.expired',
  'vouchers.removal.history',

  'vouchers.archive',
  'vouchers.batch_history',
  'vouchers.print',
  'vouchers.reprint',
  'vouchers.codes',
  'vouchers.qr',
  'antennas.view',
  'antennas.create',
  'antennas.testConnection',
  'antennas.monitor',
  'antennas.update',
  'antennas.remove',
  'starlink.view',
  'starlink.monitor',
  'starlink.testConnection',
  'starlink.create',
  'starlink.update',
  'starlink.remove',
  'notifications.receive',
  'notifications.view',
  'reports.csv',
] as const;
export type Operation = (typeof operations)[number];
export const templates: Record<string, Operation[]> = {
  'مسؤول شبكات المالك': [
    'presence',
    'routers',
    'subscribers.count',
    'subscribers.list',
    'finance.receipts',
    'vouchers.count',
    'vouchers.issue',
    'vouchers.multi',
    'vouchers.owner',
    'vouchers.batch_history',
    'vouchers.print',
    'vouchers.codes',
    'vouchers.qr',
    'antennas.view',
    'starlink.view',
  ],
  'مشرف شبكة': ['presence', 'routers', 'subscribers.count', 'subscribers.list', 'vouchers.count'],
  'مراقب إحصائيات فقط': ['presence', 'subscribers.count', 'vouchers.count'],
  'مسؤول مالي': ['finance.receipts'],
  'مسؤول الكروت والطباعة': [
    'vouchers.count',
    'vouchers.issue',
    'vouchers.multi',
    'vouchers.batch_history',
    'vouchers.print',
    'vouchers.codes',
    'vouchers.qr',
  ],
  'المسؤول الفني': ['presence', 'routers', 'antennas.view', 'starlink.view'],
  'مسؤول الانتينات': ['antennas.view'],
  'مسؤول ستارلينك': ['starlink.view'],
  'مسؤول المشتركين': ['subscribers.count', 'subscribers.list'],
  'صلاحيات مخصصة': [],
};
export const id = z.string().trim().min(1).max(191);
const ids = z
  .array(id)
  .max(1000)
  .refine((a) => a.length === new Set(a).size);
export const batchId = z.string().regex(/^(?:BATCH-[a-f0-9]{24}|APP-\d{10,20}-\d{1,10}(?:-\d{1,5})?)$/);
const batchList = z.array(batchId).min(1).max(100).refine(a => new Set(a).size === a.length);
const grant = z
  .object({ operation: z.enum(operations), routers: ids, networks: ids, all: z.boolean(), batches: batchList.optional() })
  .strict()
  .refine((g) => g.operation !== 'finance.history' || (!g.routers.length && (g.all || g.networks.length > 0)))
  .refine((g) => !g.batches || g.operation === 'vouchers.batch_history')
  .refine((g) => (g.all ? !g.routers.length && !g.networks.length : g.routers.length + g.networks.length > 0));
export const grants = z
  .array(grant)
  .max(operations.length)
  .refine((gs) => new Set(gs.map((g) => g.operation)).size === gs.length);
export const access = z
  .object({
    active: z.boolean(),
    web: z.boolean(),
    app: z.boolean(),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime().nullable(),
    grants,
  })
  .strict()
  .refine((v) => !v.endsAt || Date.parse(v.endsAt) > Date.parse(v.startsAt));
export function deny(): never {
  throw new Error('MANAGEMENT_DENIED');
}
export function enabled() {
  if (process.env.NETWORK_MANAGER_ENABLED !== 'true') deny();
}
export const fingerprint = (s: string) => createHash('sha256').update(s).digest('hex');
export async function audit(
  db: DB,
  actorId: string,
  action: string,
  organizationId: string | null,
  member: Pick<managementMembership, 'id' | 'version'> | null,
  resource: string | null = null,
  evidence: Prisma.InputJsonObject = {},
  eventId: string = randomUUID(),
) {
  return db.managementEvent.create({
    data: {
      id: eventId,
      actorId,
      action,
      organizationId,
      membershipId: member?.id,
      version: member?.version,
      resource,
      evidence,
    },
  });
}

export function active(m: managementMembership, channel: Channel, at: Date) {
  return m.active && m[channel] && m.startsAt <= at && (!m.endsAt || m.endsAt > at);
}

export async function inventory(db: DB, organizationId: string) {
  const networks = await db.radiusNetwork.findMany({
    where: { organizationId },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      members: {
        select: { router: { select: { id: true, name: true, isActive: true, authMode: true } } },
        orderBy: { routerId: 'asc' },
      },
    },
  });
  return networks.map((n) => ({ id: n.id, name: n.name, routers: n.members.map((r) => r.router) }));
}
type Inventory = Awaited<ReturnType<typeof inventory>>;
export function resolveGrants(raw: unknown, networks: Inventory, validating = false) {
  const rules = grants.parse(raw);
  const routers = networks.flatMap((n) => n.routers.map((r) => ({ ...r, networkId: n.id, network: n.name })));
  const knownRouters = new Set(routers.map((r) => r.id));
  const knownNetworks = new Set(networks.map((n) => n.id));
  const rights = new Map<Operation, string[]>();
  let history: {id:string;name:string}[] = [];
  for (const rule of rules) {
    if (
      validating &&
      (rule.routers.some((r) => !knownRouters.has(r)) || rule.networks.some((n) => !knownNetworks.has(n)))
    )
      deny();
    if (rule.operation === 'finance.history') {
      // Historical networks can be empty after a transfer. This grant must
      // never make a current router visible to a former operator.
      history = networks.filter(n=>rule.all || rule.networks.includes(n.id)).map(({id,name})=>({id,name}));
      continue;
    }
    const list = routers.filter(
      (r) => rule.all || rule.routers.includes(r.id) || rule.networks.includes(r.networkId),
    );
    if (list.length)
      rights.set(
        rule.operation,
        list.map((r) => r.id),
      );
  }
  const batchLimit = rules.find(g => g.operation === 'vouchers.batch_history')?.batches;
  return { rights, routers, batchLimit, history };
}

const include = {
  organization: { select: { active: true, name: true, version: true } },
  user: { select: { id: true, username: true, name: true, isActive: true, role: true, areaId: true } },
} as const;
export async function newSession(db: DB, userId: string, membershipId: string, channel: Channel, at = new Date()) {
  enabled();
  const m = await db.managementMembership.findUnique({ where: { id: membershipId }, include });
  if (
    !m ||
    m.userId !== userId ||
    !m.user.isActive ||
    m.user.role !== 'NETWORK_ADMIN' ||
    m.user.areaId ||
    !m.organization.active ||
    !active(m, channel, at)
  )
    deny();
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Math.min(+at + 8 * 3600000, m.endsAt?.getTime() ?? Infinity));
  await db.managementSession.create({
    data: {
      id: randomUUID(),
      digest: fingerprint(token),
      membershipId: m.id,
      version: m.version,
      orgVersion: m.organization.version,
      channel,
      expiresAt,
    },
  });
  await audit(db, userId, 'LOGIN', m.organizationId, m, null, { channel });
  return token;
}
export type Credential = { token: string; channel: Channel };
export async function authority(db: DB, credential: Credential, lock = false) {
  enabled();
  const { token, channel } = credential;
  if (!/^[a-f0-9]{64}$/.test(token) || !['app', 'web'].includes(channel)) deny();
  const digest = fingerprint(token);
  if (lock) {
    const [row] = await db.$queryRaw<{ id: string }[]>`SELECT s.id FROM management_sessions s
      JOIN management_memberships m ON s.membershipId=m.id
      JOIN management_organizations o ON m.organizationId=o.id
      JOIN admin_users u ON u.id=m.userId WHERE s.digest=${digest} FOR UPDATE`;
    if (!row) deny();
  }
  return liveAuthority(db, { digest }, channel);
}

async function liveAuthority(db: DB, where: Prisma.managementSessionWhereUniqueInput, channel: Channel) {
  const s = await db.managementSession.findUnique({ where, include: { membership: { include } } });
  const now = new Date();
  if (!s || s.channel !== channel || s.revokedAt || s.expiresAt <= now) deny();
  const m = s.membership;
  if (
    !m.user.isActive ||
    m.user.role !== 'NETWORK_ADMIN' ||
    m.user.areaId ||
    !m.organization.active ||
    s.version !== m.version ||
    s.orgVersion !== m.organization.version ||
    !active(m, channel, now)
  )
    deny();
  const networks = await inventory(db, m.organizationId);
  return { member: m, sessionId: s.id, channel, ...resolveGrants(m.grants, networks) };
}
export type Authority = Awaited<ReturnType<typeof authority>>;

// Worker only. A queued read carries a non-secret audit reference. Never
// persist a bearer credential or accept an event/session ID for API login.
export async function probeActor(db: DB, node: Pick<antennaNode,
  'id'|'routerId'|'revision'|'createdAt'|'fingerprint'|'requestedBy'|'request'>) {
  enabled();
  if (node.request!=='owner-probe' || !node.requestedBy) deny();
  const event=await db.managementEvent.findUnique({where:{id:node.requestedBy}});
  if(!event || event.action!=='ANTENNA_CHECK' || event.resource!==node.id ||
    Date.now()-event.createdAt.getTime()>=120_000) deny();
  const detail=z.object({session:id,channel:z.enum(['app','web']),routerId:id,revision:z.number().int()})
    .strict().safeParse(event.evidence);
  if(!detail.success || detail.data.revision!==node.revision || detail.data.routerId!==node.routerId) deny();
  const ctx=await liveAuthority(db,{id:detail.data.session},detail.data.channel);
  if(ctx.member.id!==event.membershipId || ctx.member.userId!==event.actorId ||
     ctx.member.organizationId!==event.organizationId || ctx.member.version!==event.version) deny();
  const binding=await db.managementResource.findUnique({where:{kind_resourceId:{kind:'antenna',resourceId:node.id}}});
  if(!binding || binding.organizationId!==event.organizationId || binding.routerId!==node.routerId ||
     binding.proof!==node.fingerprint+'@'+node.createdAt.toISOString()) deny();
  for(const op of ['antennas.view','antennas.monitor','antennas.testConnection'] as const)
    scoped(ctx,op,[node.routerId]);
  return ctx.member.userId;
}
// Restrictions follow all stock and print paths, including the final PDF transaction.
export function checkBatch(ctx: Authority, batchCode: string) {
  if (ctx.batchLimit && !ctx.batchLimit.includes(batchCode)) deny();
}
export function batchTargets(snapshot: unknown, primary: string | null, routers: Authority['routers']) {
  const sites = z.array(z.object({ id, networkId: id })).min(1).max(256).parse(snapshot);
  const targets = sites.map(site => site.id);
  if (!primary || !targets.includes(primary) || new Set(targets).size !== targets.length ||
      sites.some(site => !routers.some(r => r.id === site.id && r.networkId === site.networkId))) deny();
  return targets;
}
export function scoped(ctx: Authority, op: Operation, requested: string[] = []): OperatorScope {
  const allowed = ctx.rights.get(op);
  if (!allowed?.length || requested.some((id) => !allowed.includes(id))) deny();
  return {
    isDenied: false,
    isGlobal: false,
    userId: ctx.member.userId,
    username: ctx.member.user.username,
    role: 'NETWORK_ADMIN',
    allowedRouterIds: requested.length ? requested : allowed,
    allowedAreaId: null,
  };
}
export function describe(ctx: Authority) {
  const visible = new Set([...ctx.rights.values()].flat());
  // Never expose credentials, area, contact data or the full global directory.
  return {
    name: ctx.member.user.name,
    organization: ctx.member.organization.name,
    membership: ctx.member.id,
    version: ctx.member.version,
    orgVersion: ctx.member.organization.version,
    plansEnabled: process.env.TENANT_PLANS_ENABLED==='true',
    expires: ctx.member.endsAt,
    ...(ctx.history?.length ? {history:ctx.history} : {}),
    rights: Object.fromEntries(ctx.rights),
    routers: ctx.routers
      .filter((r) => visible.has(r.id))
      .map(({ id, name, networkId, network }) => ({ id, name, networkId, network })),
  };
}
