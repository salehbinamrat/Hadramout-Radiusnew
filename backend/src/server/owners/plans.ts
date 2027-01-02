import { editionLedger, ledgerPermissions, ledgerRequest } from './edition-ledger';
import {privateImportEnabled} from './import-editions';
import {storeEnabled} from './store-editions';
import {agentChannel,boundAgents} from './agent-editions';
import {shareTemplate,sharedTemplates,library,templateRequest,validateImport} from './template-library';
import {artworkMode, editionTerms, loginModes, quotaUnits, termsId} from './edition-terms';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { catalogue, previewScope } from '../services/voucher-scope';
import {
  id,
  deny,
  authority,
  scoped,
  audit,
  enabled,
  type Credential,
  type Operation,
  type DB,
} from './authority';
import { plansEnabled, publication, pinned, destinationProof } from './plan-access';
import { pdfGrid } from '@/lib/print-sheet';
import { parseCardDesign, designImageFromDataUrl } from '@/lib/voucher-design-file';

const integer = z.number().int().min(1).max(2147483647);
const money = z.number().int().min(0).max(2147483647);
const quota = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
const windowTime = z.string().datetime().nullable();
const limits = z
  .object({
    maxMbps: integer.max(10000),
    maxBytes: quota,
    maxDays: integer.max(3650),
    minPrice: money,
    maxPrice: money,
    maxFee: money,
    allowUnlimited: z.boolean(),
    direct: z.boolean(),
  })
  .strict()
  .refine((v) => v.minPrice <= v.maxPrice);
const draft = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^<>\p{Cc}\p{Cf}]+$/u),
    description: z.string().trim().max(256).default(''),
    category: z.string().trim().max(48).default(''),
    quota: quota.nullable(),
    minutes: integer.max(5256000).nullable(),
    days: integer.max(3650),
    up: integer.max(10000),
    down: integer.max(10000),
    price: money,
    fee: money.optional(),
    unit: quotaUnits.optional(),
    cost: money.nullable().optional(),
    mode: loginModes.optional(),
    allowImport:z.boolean().optional(),
    store:z.boolean().optional(),
    agentChannel:z.boolean().optional(),
    agentIds:z.array(id).max(128).optional(),
    prepareUnlinked: z.boolean().optional(),
    templateAction: z.enum(['KEEP_EXISTING','REPLACE_TEMPLATE','REMOVE_TEMPLATE']).optional(),
    confirmRemove: z.boolean().optional(),
    startsAt: windowTime.default(null),
    endsAt: windowTime.default(null),
    pointChanges:z.array(z.discriminatedUnion('action',[
      z.object({action:z.literal('replace'),routerId:id,templateId:id,templateVersion:z.string().datetime()}).strict(),
      z.object({action:z.literal('remove'),routerId:id,confirm:z.literal(true)}).strict(),
    ])).min(1).max(16).optional(),
    templateId: id.optional(),
    templateVersion: z.string().datetime().optional(),
    kind: z.enum(['routers', 'networks', 'owner']),
    ids: z.array(id).max(256),
  })
  .strict()
  .refine(
    (v) => (v.fee??0) <= v.price && (!v.startsAt || !v.endsAt || Date.parse(v.startsAt) < Date.parse(v.endsAt)),
  );
const version = { profileId: id, revision: integer };
const request = z.discriminatedUnion('op', [
  ledgerRequest,
  templateRequest,
  z.object({op:z.literal('share_template'),templateId:id,version:z.string().datetime(),allow:z.boolean()}).strict(),
  z
    .object({
      op: z.literal('list'),
      historyId:id.optional(),exportPage:z.boolean().optional(),
      page: integer.max(10000).default(1),
      templatePage:integer.max(10000).default(1),
      templateSearch:z.string().trim().max(80).default(''),
      routerId: id.optional(),
      status:z.enum(['PUBLISHED','UNPUBLISHED','SCHEDULED','DRAFT','PENDING_APPROVAL','ARCHIVED','REJECTED']).optional(),
      search: z.string().trim().max(80).default(''),
    })
    .strict(),
  z.object({ op: z.literal('policy'), rules: limits, revision: money }).strict(),
  z.object({ op: z.literal('create'), input: draft }).strict(),
  z.object({ op: z.enum(['edit', 'clone']), ...version, input: draft }).strict(),
  z
    .object({
      op: z.enum(['publish', 'unpublish', 'archive', 'delete', 'request_approval', 'reject']),
      ...version,
      reason: id,
    })
    .strict(),
]);
const current = {
  destinations: destinationProof,
  profile: true,
  resource: true,
  design: { select: { name: true, visualConfig: true } },
} as const;
type Edition = Prisma.planEditionGetPayload<{ include: typeof current }>;
function within(plan: Edition, rule: unknown) {
  const p = plan.profile,
    parsed = limits.safeParse(rule);
  if (!parsed.success) return false;
  const r = parsed.data;
  return (
    r.direct &&
    p.sellingPrice >= r.minPrice &&
    p.sellingPrice <= r.maxPrice &&
    p.resellerFee <= r.maxFee &&
    p.validityValue <= r.maxDays &&
    (p.usageQuota == null ? r.allowUnlimited : p.usageQuota <= BigInt(r.maxBytes)) &&
    p.speed.split('/').every((s) => Number(s.replace(/M$/, '')) <= r.maxMbps)
  );
}
async function freezeDesign(db: DB, input: z.infer<typeof draft>, targets: string[], org: string) {
  if (!input.templateId) deny();
  const t = await db.voucherTemplate.findUnique({ where: { id: input.templateId } });
  if (
    !t?.isActive ||
    !t.backgroundImage ||
    !t.routerId ||
    !targets.includes(t.routerId) ||
    t.updatedAt.toISOString() !== input.templateVersion ||
    !(await db.radiusMember.findFirst({
      where: { routerId: t.routerId, network: { organizationId: org } },
    }))
  )
    deny();
  const { size, fit, items, mode, a4 } = t.visualConfig as Record<string, unknown>;
  const d = parseCardDesign({
    version: 1,
    name: 'PDF',
    size,
    fit,
    items,
    mode,
    background: designImageFromDataUrl(t.backgroundImage),
  });
  const grid=pdfGrid(d.size.width,d.size.height,(a4??{}) as Record<string,number>,false);
  if (
    !d.items.some((x) => x.field === 'username') ||
    !grid
  )
    deny();
  const visualConfig = t.visualConfig as Prisma.InputJsonObject,
    backgroundImage = t.backgroundImage;
  const designId = createHash('sha256')
    .update(JSON.stringify([t.name, visualConfig]))
    .update(backgroundImage)
    .digest('hex');
  await db.voucherPrintDesign.upsert({
    where: { id: designId },
    create: { id: designId, name: t.name, visualConfig, backgroundImage },
    update: {},
  });
  return {designId, artRouter:t.routerId,mode:artworkMode(visualConfig),name:t.name,capacity:grid.cols*grid.rows};
}

export async function managePlans(
  actor: { root: string; organizationId: string } | { credential: Credential },
  payload: unknown,
) {
  enabled();
  if (!plansEnabled()) deny();
  const x = request.parse(payload);
  const imported=x.op==='template'?await validateImport(x):undefined;
  return prisma.$transaction(
    async (db) => {
      const ctx = 'credential' in actor ? await authority(db, actor.credential, true) : null;
      const org = 'organizationId' in actor ? id.parse(actor.organizationId) : ctx!.member.organizationId;
      const who = 'root' in actor ? actor.root : ctx!.member.userId;
      if (!ctx && !(await db.adminUser.findFirst({ where: { id: who, isActive: true, role: 'SUPER_ADMIN' } })))
        deny();
      const organization = await db.managementOrganization.findFirst({ where: { id: org, active: true } });
      if (!organization || organization.id !== org) deny();
      const can = (operation: Operation, targets: string[]) =>
        !ctx || targets.every((t) => ctx.rights.get(operation)?.includes(t));
      function requireRight(operation: Operation, targets: string[]) {
        if (!targets.length || !can(operation, targets)) deny();
      }
      const scope = ctx
        ? scoped(ctx, 'plans.view')
        : ({
            isGlobal: true,
            isDenied: false,
            userId: who,
            role: 'SUPER_ADMIN',
            allowedRouterIds: null,
            allowedAreaId: null,
            username: who,
          } as const);
      const sites = (await catalogue(db, scope)).filter((s) => s.ownerId === org);
      const ids = sites.map((s) => s.id);
      const policy = await db.planPolicy.findUnique({ where: { organizationId: org } });
      if (x.op === 'policy') {
        if (ctx || (policy?.revision ?? 0) !== x.revision) deny();
        await db.planPolicy.upsert({
          where: { organizationId: org },
          create: { organizationId: org, rules: x.rules },
          update: { rules: x.rules, revision: { increment: 1 } },
        });
        await audit(db, who, 'PLAN_POLICY', org, null, org, { revision: x.revision + 1, rules: x.rules });
        return { ok: true };
      }
      if(x.op==='share_template'){
        if(ctx)deny();
        await shareTemplate(db,org,x.templateId,x.version,x.allow);
        await audit(db,who,x.allow?'ART_SHARE':'ART_UNSHARE',org,null,x.templateId,{version:x.version});
        return {ok:true};
      }
      if(x.op==='template')return library(db,org,x,ids,requireRight,imported,async(resource,before,after)=>{
        await audit(db,who,'ART_'+x.task.toUpperCase(),org,ctx?.member??null,resource,{router:x.routerId,before,after,source:x.templateId??null});
      });
      if (x.op === 'ledger') {
        const row=await db.planEdition.findFirst({
          where:{profileId:x.profileId,resource:{organizationId:org}},
          include:{destinations:destinationProof,resource:true,profile:{select:{createdAt:true}}},
        });
        if(!row||row.profileId!==x.profileId||row.resource.proof!==row.profile.createdAt.toISOString()||
          !pinned(row.destinations,org))deny();
        const targets=row.destinations.map(d=>d.routerId);
        for(const permission of ledgerPermissions)requireRight(permission,targets);
        return editionLedger(db,org,targets,x);
      }
      if (x.op === 'list') {
        const focus=x.historyId?await db.planEdition.findFirst({where:{profileId:x.historyId,resource:{organizationId:org}},
          include:{destinations:destinationProof}}):null;
        if(x.historyId){
          if(!focus||focus.profileId!==x.historyId||!pinned(focus.destinations,org))deny();
          const linked=focus.destinations.map(t=>t.routerId);
          requireRight('plans.view',linked);
          requireRight('plans.view_history',linked);
        }
        const readable=ids.filter(t=>(!focus||can('plans.view_history',[t]))&&(!x.exportPage||can('plans.export',[t])));
        if(x.exportPage&&!readable.length)deny();
        const now=new Date();
        const state: Prisma.planEditionWhereInput=x.status==='SCHEDULED'
          ? {status:'PUBLISHED',startsAt:{gt:now}}
          :x.status==='PUBLISHED'?{status:'PUBLISHED',AND:[{OR:[{startsAt:null},{startsAt:{lte:now}}]},{OR:[{endsAt:null},{endsAt:{gt:now}}]}]}
          :x.status==='UNPUBLISHED'?{OR:[{status:x.status},{status:'PUBLISHED',endsAt:{lte:now}}]}
          :{status:x.status};
        if(x.routerId&&!ids.includes(x.routerId))deny();
        const found = await db.planEdition.findMany({
          where: {
            resource: { organizationId: org },
            family:focus?.family, ...state, title: { contains: x.search },
            destinations: { some: {routerId:x.routerId}, every: { routerId: { in: readable } } },
          },
          include: current,
          orderBy: [{ createdAt: 'desc' }, { profileId: 'desc' }],
          take: 41,
          skip: (x.page - 1) * 40,
        });
        const visible = found.slice(0, 40).filter((v) => pinned(v.destinations, org));
        if(x.exportPage)await audit(db,who,'PLAN_EXPORT',org,ctx?.member??null,null,{page:x.page,profiles:visible.map(v=>v.profileId)});
        const stored=await editionTerms(db,org,visible.map(p=>p.profileId));
        const stats = await db.hotspotVoucher.groupBy({
          by: ['profileId', 'status'],
          where: {
            profileId: {
              in: visible
                .filter((v) =>
                  can(
                    'plans.view_statistics',
                    v.destinations.map((d) => d.routerId),
                  ),
                )
                .map((v) => v.profileId),
            },
          },
          _count: true,
        });
        const templates = await db.voucherTemplate.findMany({
          where: {
            isActive: true, name:{contains:x.templateSearch},
            visualConfig: { not: Prisma.DbNull },
            routerId: { in: ids.filter((t) => can('templates.view', [t])) },
          },
          select: { id: true, name: true, routerId: true, updatedAt: true },
          take: 301, skip:(x.templatePage-1)*300,
          orderBy: { id: 'asc' },
        });
        const globalArt=ids.some(t=>can('templates.view',[t])&&can('templates.create',[t])&&can('templates.clone',[t]))
          ?await sharedTemplates(db,org,!ctx,x.templatePage,x.templateSearch):{shared:[],more:false};
        const authorized=ids.filter(t=>can('plans.manage_agents',[t])&&can('plans.manage_channels',[t]));
        const agents=await boundAgents(db,org,authorized);
        return {
          ...(privateImportEnabled()&&ids.some(t=>can('plans.manage_channels',[t]))?{importEnabled:true}:{}),
          ...(storeEnabled(org)&&ids.some(t=>can('plans.manage_channels',[t]))?{storeEnabled:true}:{}),
          ...(agentChannel()&&authorized.length?{agents}:{}),
          sites,
          shared:globalArt.shared,templates:templates.slice(0,300), templateMore:templates.length>300||globalArt.more,
          more: found.length > 40,
          ...(!ctx ? { policy } : {}),
          plans: visible.map((v) => {
            const p = v.profile,
              targets = v.destinations.map((t) => t.routerId);
            const extra=stored.get(v.profileId);
            const counters = stats.filter((s) => s.profileId === v.profileId);
            const data = v.design?.visualConfig as
              | { size: { width: number; height: number }; a4?: Record<string, number> }
              | undefined;
            const grid = data && pdfGrid(data.size.width, data.size.height, data.a4 ?? {}, false);
            const actions: string[] = [];
            const offer = (op: Operation, enabled = true) => {
              if (enabled && can(op, targets)) actions.push(op.slice(6));
            };
            offer('plans.clone', can('plans.create', targets));
            if (v.status !== 'ARCHIVED') {
              offer('plans.edit');
              offer(
                'plans.publish',
                ['DRAFT', 'PENDING_APPROVAL', 'UNPUBLISHED'].includes(v.status) &&
                  (!ctx || within(v, policy?.rules)) &&
                  (!v.endsAt || v.endsAt > new Date()) &&
                  targets.every((t) => sites.some((s) => s.id === t && s.linked)),
              );
              offer('plans.unpublish', v.status === 'PUBLISHED');
              offer('plans.request_approval', ['DRAFT', 'REJECTED'].includes(v.status));
              if (!ctx && v.status === 'PENDING_APPROVAL') actions.push('reject');
              offer('plans.archive');
              offer('plans.delete', v.status === 'DRAFT' && v.edition === 1);
            }
            return {
              mayReconcile:!!extra&&ledgerPermissions.every(permission=>can(permission,targets)),
              actions,mayHistory:can('plans.view_history',targets),
              profileId: v.profileId,
              title: v.title,
              description: v.description,
              category: v.category,
              edition: v.edition,
              revision: v.revision,
              targets,
              status: publication(v,now), mode:extra?.mode??'same',unit:extra?.unit??null,
              state: v.status,
              startsAt: v.startsAt,
              endsAt: v.endsAt,
              price: p.sellingPrice,
              quota: p.usageQuota?.toString() ?? null,
              minutes: p.usageDuration,
              days: p.validityValue,
              speed: p.speed,
              ...(agentChannel()&&targets.every(t=>authorized.includes(t))
                ? {agentIds:extra?.agentIds??[]}:{}),
              ...(can('plans.manage_channels',targets)?{store:!!extra?.store,allowImport:!!extra?.allowImport}:{}),
              hasDesign:!!v.designId,
              ...(extra?.points.length && can('templates.view',targets)
                ? {points:extra.points.map(({routerId,name,capacity})=>({routerId,name,capacity}))}:{}),
              template: can('templates.view',targets)?v.design?.name:undefined,
              mayPreview: !!grid && can('templates.view', targets) && can('templates.preview_pdf', targets),
              capacity: grid ? grid.rows * grid.cols : null,
              ...(can('plans.manage_commission', targets) ? { fee: p.resellerFee } : {}),
              ...(can('plans.view_cost', targets) ? { cost: extra?.cost??null } : {}),
              ...(can('plans.view_profit',targets) && can('plans.view_cost',targets) && can('plans.manage_commission',targets)
                ? {unitMargin:extra?.cost==null?null:p.sellingPrice-p.resellerFee-extra.cost}:{}),
              ...(can('plans.view_statistics', targets)
                ? {
                    cards: counters.reduce((a, b) => a + b._count, 0),
                    counts: counters.map((s) => ({ status: s.status, count: s._count })),
                  }
                : {}),
            };
          }),
        };
      }
      const prior =
        'profileId' in x
          ? await db.planEdition.findUnique({ where: { profileId: x.profileId }, include: current })
          : null;
      if (
        'profileId' in x &&
        (!prior ||
          prior.profileId !== x.profileId ||
          prior.revision !== x.revision ||
          prior.resource.organizationId !== org ||
          !pinned(prior.destinations, org))
      )
        deny();
      const previous = prior?.destinations.map((d) => d.routerId) ?? [];
      if (prior) {
        requireRight('plans.view', previous);
        if (x.op === 'reject') {
          if (ctx) deny();
        } else if (x.op !== 'create') requireRight(`plans.${x.op}`, previous);
      }
      if ('input' in x) {
        const old=prior?(await editionTerms(db,org,[prior.profileId])).get(prior.profileId):undefined;
        const b={...x.input,fee:x.input.fee??prior?.profile.resellerFee??0};
        const q = await previewScope(db, scope, { kind: b.kind, ids: b.ids, ownerId: org },b.prepareUnlinked===true);
        const targets = q.snapshot.map((r) => r.id);
        if (q.ownerId !== org || !targets.length) deny();
        if (b.kind === 'owner' && ctx) {
          const all = await db.radiusMember.findMany({
            where: { network: { organizationId: org }, router: { isActive: true, authMode: 'radius' } },
          });
          requireRight(
            'plans.assign_all_owned',
            all.map((m) => m.routerId),
          );
          requireRight(
            'plans.view',
            all.map((m) => m.routerId),
          );
        }
        requireRight(
          b.kind === 'owner'
            ? 'plans.assign_all_owned'
            : b.kind === 'networks'
              ? 'plans.assign_networks'
              : 'plans.assign_routers',
          targets,
        );
        requireRight(x.op === 'edit' ? 'plans.edit' : 'plans.create', targets);
        requireRight('plans.manage_pricing', targets);
        requireRight('plans.manage_limits', targets);
        // Check supplied fields before comparing with hidden values. Equality
        // must not authorize a write or disclose the previous cost/commission.
        // Also prevent copying hidden values to a more readable destination.
        const moved = prior && (targets.length !== previous.length || targets.some(t => !previous.includes(t)));
        if (b.cost !== undefined || moved) {
          requireRight('plans.view_cost', targets);
          if (prior) requireRight('plans.view_cost', previous);
        }
        if (moved || (prior ? x.input.fee !== undefined || x.op === 'clone' : b.fee !== 0)) {
          requireRight('plans.manage_commission', targets);
          if (prior) requireRight('plans.manage_commission', previous);
        }
        const cost = b.cost === undefined ? old?.cost ?? null : b.cost;
        if (b.fee > b.price) deny();
        if (b.startsAt || b.endsAt) requireRight('plans.manage_schedules', targets);
        if (x.op === 'edit') {
          if (prior?.startsAt || prior?.endsAt) requireRight('plans.manage_schedules', previous);
        }
        const action=b.templateAction??(b.templateId?'REPLACE_TEMPLATE':'KEEP_EXISTING');
        if((action==='REPLACE_TEMPLATE')!==!!b.templateId||(!b.templateId&&b.templateVersion))deny();
        const keep=action==='KEEP_EXISTING';
        if(action==='REMOVE_TEMPLATE'&&(!prior?.designId||!b.confirmRemove))deny();
        if(!keep||prior?.designId&&x.op==='clone'){
          requireRight('plans.manage_templates',targets);
          if(prior)requireRight('plans.manage_templates',previous);
          if(action!=='REMOVE_TEMPLATE'){
            requireRight('templates.view',targets);
            requireRight('templates.assign',targets);
          }
        }
        if(keep && prior?.designId) {
          // Old designs without a provable source router may be retained only
          // on the exact original scope. Never silently broaden their use.
          if(old?.artRouter?!targets.includes(old.artRouter):targets.length!==previous.length)deny();
          if(targets.some(t=>!previous.includes(t)))deny();
          if(x.op==='clone')requireRight('templates.view',previous);
        }
        const selected=action==='REPLACE_TEMPLATE'?await freezeDesign(db,b,targets,org):null;
        const designId=selected?.designId??(keep?prior?.designId??null:null);
        const artRouter=selected?.artRouter??(keep?old?.artRouter??null:null);
        const designMode=selected?.mode??(designId?artworkMode(prior!.design?.visualConfig):null);
        const mode=b.mode??designMode??old?.mode??'same';
        if(designMode&&mode!==designMode)deny();
        const points=new Map((action==='REMOVE_TEMPLATE'?[]:old?.points??[]).map(p=>[p.routerId,p]));
        if(b.pointChanges){
          if(!designId||new Set(b.pointChanges.map(p=>p.routerId)).size!==b.pointChanges.length)deny();
          for(const permission of ['plans.manage_templates','templates.view','templates.assign'] as const){
            requireRight(permission,targets);
            if(prior)requireRight(permission,previous);
          }
          for(const change of b.pointChanges){
            if(change.action==='remove'){
              if(!points.delete(change.routerId))deny();
            }else{
              const point=await freezeDesign(db,{...b,...change},targets,org);
              if(point.artRouter!==change.routerId||point.mode!==mode)deny();
              points.set(change.routerId,{routerId:change.routerId,designId:point.designId,
                name:point.name,capacity:point.capacity});
            }
          }
        }
        if(points.size>16||Array.from(points.keys()).some(t=>!targets.includes(t)))deny();
        // A change to the default login mode cannot invalidate a retained override.
        if(old?.points.length&&points.size&&old.mode!==mode&&old.points.some(p=>
          points.get(p.routerId)?.designId===p.designId))deny();
        // A new commercial identity never inherits a distribution grant.
        // A successor cannot silently drop, expand or reprice an authorized channel.
        const allowImport=b.allowImport??(x.op==='edit'&&!!old?.allowImport);
        if(b.allowImport!==undefined||allowImport){
          requireRight('plans.manage_channels',targets);
          if(prior)requireRight('plans.manage_channels',previous);
          if(allowImport&&(!designId||!privateImportEnabled()))deny();
        }
        const store=b.store??(x.op==='edit'&&!!old?.store);
        if(b.store!==undefined||store){
          requireRight('plans.manage_channels',targets);
          if(prior)requireRight('plans.manage_channels',previous);
          if(store&&(!designId||!storeEnabled(org)||b.fee!==0||b.price<=0||mode==='different'))deny();
        }
        const activeAgents=x.op==='edit'?old?.agentIds??[]:[];
        const agentIds=b.agentIds??activeAgents;
        if(b.agentChannel!==undefined||b.agentIds!==undefined||activeAgents.length){
          if((b.agentChannel!==undefined)!==(b.agentIds!==undefined)||
            (b.agentChannel!==undefined&&b.agentChannel!==!!agentIds.length)||
            new Set(agentIds).size!==agentIds.length)deny();
          for(const permission of ['plans.manage_channels','plans.manage_agents'] as const){
            requireRight(permission,targets);
            if(prior)requireRight(permission,previous);
          }
          if(agentIds.length){
            if(!designId||!agentChannel())deny();
            const bound=await boundAgents(db,org,targets,agentIds);
            if(!agentIds.every(id=>bound.some(a=>a.id===id)))deny();
          }
        }
        const unit=b.quota==null?null:b.unit??(prior?.profile.usageQuota?.toString()===b.quota?old?.unit??null:null);
        const family = x.op === 'edit' ? prior!.family : randomUUID();
        const latest = await db.planEdition.findFirst({ where: { family }, orderBy: { edition: 'desc' } });
        if (latest && (latest.profileId !== prior?.profileId || latest.status === 'ARCHIVED')) deny();
        const edition = (latest?.edition ?? 0) + 1;
        const profileId = 'plan-' + randomUUID();
        // Disabled for legacy catalogues, automatic store sales, import and local NAS sync.
        const p = await db.hotspotProfile.create({
          data: {
            id: profileId,
            name: 'P' + profileId.slice(5).replaceAll('-', ''),
            speed: b.up + 'M/' + b.down + 'M',
            sharedUsers: 1,
            validityUnit: 'DAYS',
            validityValue: b.days,
            usageQuota: b.quota ? BigInt(b.quota) : null,
            usageDuration: b.minutes,
            usageDurationUnit: 'MINUTES',
            costPrice: b.price - b.fee,
            resellerFee: b.fee,
            sellingPrice: b.price,
            isActive: false,
            agentAccess: false,
            eVoucherAccess: false,
          },
        });
        await db.managementResource.create({
          data: {
            resourceId: profileId,
            organizationId: org,
            kind: 'profile',
            proof: p.createdAt.toISOString(),
          },
        });
        const members = await db.radiusMember.findMany({
          where: { routerId: { in: targets }, network: { organizationId: org } },
        });
        if (members.length !== targets.length) deny();
        await db.planEdition.create({
          data: {
            profileId,
            title: b.title,
            description: b.description,
            category: b.category,
            designId,
            family,
            edition,
            createdBy: who,
            status: 'DRAFT',
            startsAt: b.startsAt ? new Date(b.startsAt) : null,
            endsAt: b.endsAt ? new Date(b.endsAt) : null,
            destinations: {
              createMany: {
                data: members.map(({ routerId, networkId, assignedAt }) => ({
                  routerId,
                  networkId,
                  assignedAt,
                })),
              },
            },
          },
        });
        await audit(db, who, 'PLAN_DRAFT', org, ctx?.member ?? null, profileId, {
          family,
          edition,
          targets,
          previous: prior?.profileId ?? null, artRouter, mode, unit, cost, allowImport, store, agentIds,templateAction:action, points:Array.from(points.values()),
        },termsId(profileId));
        return { profileId, edition, revision: 1, targets };
      }
      if (!prior) deny();
      const { profileId, revision } = prior;
      const action = x.op;
      if (action === 'delete') {
        if (prior.status !== 'DRAFT' || (await db.planEdition.count({ where: { family: prior.family } })) !== 1)
          deny();
        await db.planEdition.delete({ where: { profileId, revision } });
        await db.hotspotProfile.delete({ where: { id: profileId } });
        await db.managementResource.delete({
          where: { kind_resourceId: { kind: 'profile', resourceId: profileId } },
        });
      } else {
        const states = {
          publish: 'PUBLISHED',
          unpublish: 'UNPUBLISHED',
          archive: 'ARCHIVED',
          request_approval: 'PENDING_APPROVAL',
          reject: 'REJECTED',
        } as const;
        if (
          prior.status === 'ARCHIVED' ||
          (action === 'reject' && prior.status !== 'PENDING_APPROVAL') ||
          (action === 'request_approval' && !['DRAFT', 'REJECTED'].includes(prior.status)) ||
          (action === 'unpublish' && prior.status !== 'PUBLISHED')
        )
          deny();
        if (action === 'publish') {
          if (
            !['DRAFT', 'PENDING_APPROVAL', 'UNPUBLISHED'].includes(prior.status) ||
            (ctx && !within(prior, policy?.rules)) ||
            (prior.endsAt && prior.endsAt <= new Date()) ||
            previous.some((t) => !sites.some((s) => s.id === t && s.linked))
          )
            deny();
          const siblings = await db.planEdition.findMany({
            where: { family: prior.family, profileId: { not: profileId }, status: 'PUBLISHED' },
            include: current,
          });
          const now = new Date();
          const cutover = prior.startsAt && prior.startsAt > now ? prior.startsAt : null;
          if (cutover) requireRight('plans.manage_schedules', previous);
          for (const s of siblings) {
            const other = s.destinations.map((d) => d.routerId);
            if (s.edition > prior.edition || !pinned(s.destinations, org) || s.resource.organizationId !== org)
              deny();
            // Sale windows are half-open. Do not cancel an active offer while
            // approving a future successor, nor edit the immutable AAA terms.
            if (s.endsAt && s.endsAt <= (cutover ?? now)) continue;
            requireRight('plans.unpublish', other);
            if (cutover) {
              requireRight('plans.manage_schedules', other);
              if (s.startsAt && s.startsAt >= cutover) deny();
            }
            await audit(db, who, 'PLAN_SUPERSEDED', org, ctx?.member ?? null, s.profileId, {
              successor: profileId,
              previousEnd: s.endsAt?.toISOString() ?? null,
              saleEnd: (cutover ?? now).toISOString(),
              reason: x.reason,
            });
            await db.planEdition.update({
              where: { profileId: s.profileId, revision: s.revision },
              data: {
                ...(cutover ? { endsAt: cutover } : { status: 'UNPUBLISHED' }),
                revision: { increment: 1 },
              },
            });
          }
        }
        await db.planEdition.update({
          where: { profileId, revision },
          data: { status: states[action], revision: { increment: 1 } },
        });
      }
      await audit(db, who, 'PLAN_' + action.toUpperCase(), org, ctx?.member ?? null, profileId, {
        revision,
        from: prior.status,
        reason: x.reason,
      });
      return { ok: true };
    },
    { isolationLevel: 'Serializable', timeout: 20000 },
  );
}
