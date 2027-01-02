import { randomBytes, randomUUID } from 'node:crypto';
import {editionTerms,effectiveMode,selectedArtwork} from './edition-terms';
import { plansEnabled, privateProfile, destinationProof, pinned, publication, issuanceEdition } from './plan-access';
import { Prisma } from '@prisma/client';
import { stockAvailable } from '@/server/services/voucher-evidence';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { catalogue, previewScope, type Intent } from '@/server/services/voucher-scope';
import {
  authority,
  batchTargets,
  checkBatch,
  scoped,
  deny,
  fingerprint,
  id,
  audit,
  type Authority,
  type DB,
  type Credential,
} from './authority';

const intent = z.object({ kind: z.enum(['routers', 'networks', 'owner']), ids: z.array(id).max(256) }).strict();
export const previewRequest = z
  .object({ intent, pointId:id.optional(), profileId: id, total: z.number().int().min(1).max(25000) })
  .strict();
// Old clients supply only batchCode. New previews return both identifiers.
// Scope the server reference to the principal and operation. Do not include
// quantity or destinations here: changed input must collide and be rejected.
const key = z.string().regex(/^[a-f0-9]{32}$/).optional();
function batchFor(ctx: Authority, split: boolean, issueKey: string) {
  return 'BATCH-' + fingerprint(JSON.stringify([
    'manager-issue', ctx.member.organizationId, ctx.member.id, split, issueKey,
  ])).slice(0, 24);
}
export function issueReference(ctx: Authority, split: boolean) {
  const issueKey = randomBytes(16).toString('hex');
  return { issueKey, batchCode: batchFor(ctx, split, issueKey) };
}
export const issueRequest = previewRequest.extend({
  issueKey: key,
  stockOnly: z.boolean().optional(),
  part: z.number().int().min(1).max(13),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  batchCode: z.string().regex(/^BATCH-[a-f0-9]{24}$/),
});
export const printRequest = z
  .object({ batchCode: z.string().regex(/^(?:BATCH-[a-f0-9]{24}|APP-\d{10,20}-\d{1,10}(?:-\d{1,5})?)$/), reprint: z.boolean() })
  .strict();
// Project only the original request, never row IDs, codes, passwords or
// template data. Membership, the immutable scope and the request digest are
// verified again in verifyScope before each new or replayed part.
async function unfinished(ctx: Authority) {
  const rows = await prisma.$queryRaw<{batchCode:string;total:number;issued:number;payload:string}[]>`
    SELECT b.batch_code AS batchCode,b.total,b.issued,
      CAST(JSON_EXTRACT(b.parts,'$[0].resume') AS CHAR) AS payload
    FROM voucher_issue_batches b JOIN voucher_usage_scopes s ON s.batchCode=b.batch_code
    WHERE s.ownerId=${ctx.member.organizationId}
      AND b.total>2000 AND b.issued>0 AND b.issued<b.total AND MOD(b.issued,2000)=0
      AND EXISTS (SELECT 1 FROM management_events e WHERE e.actorId=${ctx.member.userId}
        AND e.organizationId=s.ownerId AND e.membershipId=${ctx.member.id} AND e.version=${ctx.member.version}
        AND e.action='ISSUE_PART' AND e.resource=b.batch_code)
      AND JSON_EXTRACT(b.parts,'$[0].resume') IS NOT NULL
    ORDER BY b.updated_at DESC,b.batch_code LIMIT 20`;
  const pending = [];
  for (const row of rows) {
    const payload = issueRequest.safeParse({...JSON.parse(row.payload), batchCode:row.batchCode,
      part:1+row.issued/2000,total:row.total,stockOnly:true});
    if (!payload.success || !payload.data.issueKey ||
        batchFor(ctx,false,payload.data.issueKey)!==row.batchCode) continue;
    const data = payload.data;
    try {
      checkBatch(ctx,row.batchCode);
      const q=await review(prisma,ctx,data.intent,data.profileId,data.total,data.pointId);
      if (q.digest===data.digest) pending.push({payload:data,issued:row.issued,label:q.summary});
    } catch (err) {
      // Stale or unauthorized requests must not expose former site labels.
      if (err instanceof Prisma.PrismaClientKnownRequestError) throw err;
    }
  }
  return pending;
}

export async function options(ctx: Authority) {
  const scope = scoped(ctx, 'vouchers.issue');
  const bindings = await prisma.managementResource.findMany({
    where: { kind: 'profile', organizationId: ctx.member.organizationId },
  });
  const profiles = await prisma.hotspotProfile.findMany({
    where: { id: { in: bindings.map((b) => b.resourceId) }, isActive: true },
    select: { id: true, name: true, createdAt: true },
  });
  const sites = await catalogue(prisma, scope);
  const org=ctx.member.organizationId;
  const visible=sites.filter(s=>s.ownerId===org);
  const editions=plansEnabled()?await prisma.planEdition.findMany({where:{resource:{organizationId:org},status:'PUBLISHED'},
    include:{destinations:destinationProof,profile:{select:{sellingPrice:true}}}}):[];
  const arts=await editionTerms(prisma,org,editions.map(v=>v.profileId));
  return {
    profiles: profiles
      .filter((p) => bindings.some((b) => b.resourceId === p.id && b.proof === p.createdAt.toISOString()))
      .map(({ id, name }) => ({ id, name,targets:bindings.find(b=>b.resourceId===id)?.routerId ? [bindings.find(b=>b.resourceId===id)!.routerId!] : undefined }))
      .filter(p=>!p.targets||visible.some(s=>p.targets!.includes(s.id)))
      .concat(editions.filter(v=>publication(v)==='PUBLISHED'&&pinned(v.destinations,org)).map(v=>({
        id:v.profileId,name:v.title+' · v'+v.edition+' · '+v.profile.sellingPrice+' ر.ي',
        points:arts.get(v.profileId)?.points.map(p=>p.routerId).filter(t=>visible.some(s=>s.id===t&&s.linked)),
        targets:v.destinations.map(d=>d.routerId).filter(t=>visible.some(s=>s.id===t&&s.linked)),
      })).filter(p=>p.targets.length>0)),
    sites: visible,
    unfinished: await unfinished(ctx),
  };
}

export async function review(db: DB, ctx: Authority, input: Intent, profileId: string, total: number, pointId?:string) {
  if (!Number.isSafeInteger(total) || total < 1 || total > 25000) deny();
  const scope = scoped(ctx, 'vouchers.issue');
  const org = ctx.member.organizationId;
  if (input.kind === 'system') deny();
  const intent = { kind: input.kind, ids: input.ids, ownerId: org };
  const q = await previewScope(db, scope, intent);
  const targets = q.snapshot.map((r) => r.id);
  if (!targets.length || q.ownerId !== org) deny();
  if (targets.length > 1) scoped(ctx, 'vouchers.multi', targets);
  if (input.kind === 'owner') scoped(ctx, 'vouchers.owner', targets);
  const binding = await db.managementResource.findFirst({
    where: { organizationId: org, kind: 'profile', resourceId: profileId },
  });
  if (!binding || (binding.routerId && (targets.length!==1||binding.routerId!==targets[0]))) deny();
  const edition=privateProfile(profileId)?await issuanceEdition(db,profileId,org,targets):null;
  const profile = edition?.profile ?? await db.hotspotProfile.findUniqueOrThrow({ where: { id: profileId, isActive: true } });
  if (profile.createdAt.toISOString() !== binding.proof) deny();
  const terms=edition?(await editionTerms(db,org,[profileId])).get(profileId):undefined;
  const designId=selectedArtwork(edition?.designId??null,terms,pointId,targets);
  const digest = fingerprint(
    JSON.stringify([
      q.digest,
      ctx.member.id,
      ctx.member.version,
      ctx.member.organization.version,
      profileId,
      profile.updatedAt,
      ...(edition?[edition.revision,designId]:[]), ...(pointId?[pointId]:[]),
      total,
    ]),
  );
  const design=designId?await db.voucherPrintDesign.findUniqueOrThrow({where:{id:designId},
    select:{name:true,visualConfig:true}}):null;
  const config=design?.visualConfig as {size:{width:number;height:number};a4?:Record<string,number>}|undefined;
  const mode=edition?effectiveMode(terms,config):'same';
  const grid=config&&(await import('@/lib/voucher-sheet')).sheetLayout(config.size.width,config.size.height,config.a4??{});
  if(design&&!grid?.valid)deny();
  const allowed=targets.every(r=>['vouchers.print','vouchers.codes','vouchers.qr'].every(k=>
    ctx.rights.get(k as import('./authority').Operation)?.includes(r)));
  const print=process.env.VOUCHER_PDF_ENABLED!=='false'&&total<=2000&&allowed&&design&&grid?.capacity?{template:design.name,capacity:grid.capacity,
    pages:Math.ceil(total/grid.capacity),last:1+(total-1)%grid.capacity}:null;
  const unavailable=process.env.VOUCHER_PDF_ENABLED==='false'?'تجهيز PDF متوقف مؤقتًا':total>2000?'تجاوز حد الطباعة المفوضة':!allowed?'راجع صلاحية الطباعة والأكواد وQR':
    !design?'لا يوجد تصميم مثبت للإصدار':undefined;
  return { ...q, digest,mode,print,unavailable, summary:edition?q.label+' · '+edition.title+' · v'+edition.edition+
    ' · '+profile.sellingPrice+' × '+total+' = '+profile.sellingPrice*total+' ر.ي'+
    (print?' · '+(pointId?'قالب نقطة البيع ':'قالب الإصدار ')+print.template+' · '+print.capacity+' كرتًا في الصفحة · '+print.pages+' صفحة · الأخيرة '+print.last:''):q.label };
}

export async function issue(ctx: Authority, credentials: Credential, request: z.infer<typeof issueRequest>) {
  const { generateVouchers } = await import('@/server/services/hotspot.service');
  const { batchCode, part, profileId, total, digest, intent } = request;
  if (request.issueKey && batchFor(ctx, false, request.issueKey) !== batchCode) deny();
  const q = await review(prisma, ctx, intent, profileId, total,request.pointId);
  if (q.digest !== digest || !q.primaryRouter) deny();
  if (total > 2000 && request.stockOnly !== true) {
    // Older clients may finish an existing stock receipt. The transaction
    // still verifies actor, request fingerprint, grant and original quantity.
    if (request.stockOnly === false || !(await prisma.voucherIssueBatch.findFirst({
      where: {batchCode, total, issued: {gt: 0}}, select: {batchCode: true},
    }))) deny();
  }
  const result = await generateVouchers(
    {
      batchCode,
      part,
      profileId,
      managerKey: request.issueKey,
      quantity: Math.min(2000, total - (part - 1) * 2000),
      totalQuantity: total,
      pointId:request.pointId,
      scopeIntent: intent,
      scopeDigest: digest,
      routerId: q.primaryRouter,
      extraRouterIds: q.extra,
      codeLength: 12,
      voucherType: q.mode,
    },
    {
      user: {
        id: ctx.member.userId,
        name: ctx.member.user.name,
        username: ctx.member.user.username,
        role: 'NETWORK_ADMIN',
      },
      expires: ctx.member.endsAt?.toISOString() ?? new Date(Date.now() + 60000).toISOString(),
    },
    credentials,
  );
  return { ...result, label: q.label };
}

// One group is small enough for a single transaction. Validate every
// destination and quantity before writing any stock, even on a replay.
const splitInput = z
  .object({
    kind: z.enum(['routers', 'networks']),
    profileId: id,
    lines: z
      .array(z.object({ id, pointId:id.optional(),profileId:id.optional(), total: z.number().int().min(1).max(2000) }).strict())
      .min(2)
      .max(64),
  })
  .strict();
const confirmedSplit = splitInput.extend({
  issueKey: key,
  batchCode: issueRequest.shape.batchCode,
  digest: issueRequest.shape.digest,
});
async function planSplit(db: DB, ctx: Authority, request: z.infer<typeof splitInput>) {
  const { kind, profileId, lines } = request;
  const total = lines.reduce((sum, line) => sum + line.total, 0);
  if (total > 2000 || new Set(lines.map((row) => row.id)).size !== lines.length) deny();
  const destinationIds = lines.map((row) => row.id);
  const permitted = scoped(ctx, 'vouchers.issue');
  const sites = (await catalogue(db, permitted)).filter((s) => s.ownerId === ctx.member.organizationId);
  const chosen = sites.filter((s) => destinationIds.includes(kind === 'routers' ? s.id : (s.networkId ?? '')));
  if (chosen.length === 0) deny();
  scoped(
    ctx,
    'vouchers.independent',
    chosen.map((s) => s.id),
  );
  const plans = [];
  for (const line of lines) {
    const intent = { kind, ids: [line.id] };
    const q = await review(db, ctx, intent, line.profileId??profileId, line.total,line.pointId);
    if (!q.primaryRouter) deny();
    plans.push({
      intent,
      pointId:line.pointId,profileId:line.profileId??profileId,
      total: line.total,
      routerId: q.primaryRouter,
      extra: q.extra,
      label: q.summary,print:q.print,mode:q.mode,unavailable:q.unavailable,
      digest: q.digest,
    });
  }
  const digest = fingerprint(JSON.stringify(plans.map((q) => q.digest)));
  return { plans, total, digest };
}

export async function split(ctx: Authority, credential: Credential, input: unknown, commit: boolean) {
  if (!commit) {
    const { plans, total, digest } = await planSplit(prisma, ctx, splitInput.parse(input));
    return { ...issueReference(ctx, true), total, digest, lines: plans.map(({ total, label, print, mode, unavailable }) => ({ total, label, print, mode, unavailable })) };
  }
  const request = confirmedSplit.parse(input);
  if (request.issueKey && batchFor(ctx, true, request.issueKey) !== request.batchCode) deny();
  const { generateVouchers } = await import('@/server/services/hotspot.service');
  return prisma.$transaction(
    async (tx) => {
      const live = await authority(tx, credential, true);
      const { plans, digest, total } = await planSplit(tx, live, request);
      if (request.digest !== digest || live.member.id !== ctx.member.id) deny();
      const batches = [];
      for (const [i, q] of plans.entries()) {
        const batchCode =
          i === 0 ? request.batchCode : 'BATCH-' + fingerprint(request.batchCode + '/' + i).slice(0, 24);
        const result = await generateVouchers(
          {
            batchCode,
            part: 1,
            pointId:q.pointId,profileId: q.profileId,
            quantity: q.total,
            totalQuantity: q.total,
            scopeIntent: q.intent,
            scopeDigest: q.digest,
            routerId: q.routerId,
            extraRouterIds: q.extra,
            codeLength: 12,
            voucherType: q.mode,
          },
          {
            user: { id: live.member.userId, username: live.member.user.username, role: 'NETWORK_ADMIN' },
            expires: live.member.endsAt?.toISOString() ?? new Date(Date.now() + 60000).toISOString(),
          },
          credential,
          { tx, digest },
        );
        batches.push({ batchCode, label: q.label, total: q.total, replayed: result.replayed });
      }
      await audit(
        tx,
        live.member.userId,
        'INDEPENDENT_BATCHES',
        live.member.organizationId,
        live.member,
        request.batchCode,
        { total, count: batches.length },
      );
      return { batches, total };
    },
    { isolationLevel: 'Serializable', timeout: 90000 },
  );
}

// Paginate only after checking every destination of the immutable snapshot.
// A history-only grant discloses no voucher credentials and cannot create a PDF.
// One grouped read per history page. Never infer completeness from the
// issuance counter after hard deletion or retirement.
async function batchStock(db:DB, codes:string[]) {
  if (!codes.length) return new Map<string,{remaining:number;eligible:number;printed:number}>();
  const counts=await db.$queryRaw<{batchCode:string;remaining:bigint;eligible:bigint;printed:bigint}[]>`
    SELECT v.batchCode,COUNT(IF(v.retired_at IS NULL,1,NULL)) AS remaining,
      COUNT(IF(${stockAvailable} AND v.agentId IS NULL AND s.primaryRouter=v.routerId
        AND NOT EXISTS(SELECT 1 FROM voucher_radius_grants g WHERE g.voucher_id=v.id
          AND NOT JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',g.router_id))),1,NULL)) AS eligible,
      COUNT(IF(EXISTS(SELECT 1 FROM voucher_protection pr WHERE pr.voucher_id=v.id AND pr.kind='OUTPUT'),1,NULL)) AS printed
    FROM hotspot_vouchers v LEFT JOIN voucher_usage_bindings vb ON vb.voucherId=v.id AND vb.batchCode=v.batchCode
    LEFT JOIN voucher_usage_scopes s ON s.batchCode=vb.batchCode
    WHERE v.batchCode IN (${Prisma.join(codes)}) GROUP BY v.batchCode`;
  return new Map(counts.map(c=>[c.batchCode,{remaining:Number(c.remaining),eligible:Number(c.eligible),printed:Number(c.printed)}]));
}
function batchReady(batch:{total:number;issued:number},eligible:number) {
  return batch.total>0 && batch.total<=2000 && batch.issued===batch.total && eligible===batch.total;
}
export async function batchHistory(ctx: Authority, data: unknown) {
  const { page } = z
    .object({ page: z.number().int().min(1).max(100000) })
    .strict()
    .parse(data);
  const allowed = JSON.stringify(scoped(ctx, 'vouchers.batch_history').allowedRouterIds);
  const limit = JSON.stringify(ctx.batchLimit ?? []);
  const rows = await prisma.$queryRaw<
    Array<{
      batchCode: string;
      label: string;
      total: number;
      issued: number;
      printCount: number;
      createdAt: Date;
      targets: string;
    }>
  >`
    SELECT s.batchCode, s.label, b.total, b.issued, b.printCount, b.created_at AS createdAt,
      CAST(JSON_EXTRACT(s.snapshot,'$[*].id') AS CHAR) AS targets
    FROM voucher_usage_scopes s JOIN voucher_issue_batches b ON b.batch_code=s.batchCode
    WHERE s.ownerId=${ctx.member.organizationId} AND s.kind IN ('owner','networks','routers')
      AND BINARY s.batchCode REGEXP '^(BATCH-[a-f0-9]{24}|APP-[0-9]{10,20}-[0-9]{1,10}(-[0-9]{1,5})?)$'
      AND NOT EXISTS (SELECT 1 FROM hotspot_vouchers v
        WHERE v.batchCode=s.batchCode AND v.agentId IS NOT NULL)
      AND (JSON_LENGTH(${limit})=0 OR JSON_CONTAINS(${limit},JSON_QUOTE(s.batchCode)))
      AND JSON_TYPE(s.snapshot)='ARRAY' AND JSON_LENGTH(s.snapshot)>0
      AND JSON_LENGTH(JSON_EXTRACT(s.snapshot,'$[*].id'))=JSON_LENGTH(s.snapshot)
      AND JSON_CONTAINS(${allowed},JSON_EXTRACT(s.snapshot,'$[*].id'))
      AND JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',s.primaryRouter))
    ORDER BY b.created_at DESC, b.batch_code DESC LIMIT 21 OFFSET ${(page - 1) * 20}`;
  const counts = await batchStock(prisma,rows.slice(0,20).map(b=>b.batchCode));
  const summaries = rows.slice(0, 20).map(({ targets, ...batch }) => {
    checkBatch(ctx, batch.batchCode);
    const ids = z.array(id).min(1).parse(JSON.parse(targets));
    scoped(ctx, 'vouchers.batch_history', ids);
    const reprint = batch.printCount > 0;
    const permitted = ids.every(
      (r) =>
        ctx.rights.get('vouchers.print')?.includes(r) &&
        ctx.rights.get('vouchers.codes')?.includes(r) &&
        ctx.rights.get('vouchers.qr')?.includes(r) &&
        (!reprint || ctx.rights.get('vouchers.reprint')?.includes(r)),
    );
    const {remaining,eligible,printed}=counts.get(batch.batchCode) ?? {remaining:0,eligible:0,printed:0};
    const complete=batchReady(batch,eligible);
    const reason=batch.issued!==batch.total?'لم يكتمل الإصدار':remaining!==batch.total?'سُحبت كروت من الدفعة':
      eligible!==batch.total?'توجد كروت غير مؤهلة للطباعة':batch.total>2000?'تجاوزت الدفعة حد الطباعة المفوضة':null;
    return {...batch,remaining,removed:Math.max(0,batch.issued-remaining),printed,reason:!permitted?'لا توجد صلاحية الطباعة المطلوبة':reason,reprint,printable:permitted && complete};
  });
  const { batchPdfReasons } = await import('@/server/services/voucher-batch-readiness');
  const reasons = await batchPdfReasons(prisma, summaries.filter(b=>b.printable).map(b=>b.batchCode));
  const batches = summaries.map(b => {
    const reason = b.reason ?? reasons.get(b.batchCode) ?? null;
    return { ...b, reason, printable: b.printable && !reason };
  });
  return { page, batches, more: rows.length > 20 };
}

async function mayPrint(db: DB, ctx: Authority, batchCode: string, reprint: boolean, deliveryCount?: number) {
  checkBatch(ctx, batchCode);
  const saved = await db.voucherUsageScope.findFirst({ where: { batchCode, ownerId: ctx.member.organizationId } });
  if (!saved?.primaryRouter || !['owner','routers','networks'].includes(saved.kind)) deny();
  const targets = batchTargets(saved.snapshot, saved.primaryRouter, ctx.routers);
  if (ctx.batchLimit) scoped(ctx, 'vouchers.batch_history', targets);
  const scope = scoped(ctx, 'vouchers.print', targets);
  scoped(ctx, 'vouchers.codes', targets);
  scoped(ctx, 'vouchers.qr', targets);
  const batch = await db.voucherIssueBatch.findUniqueOrThrow({ where: { batchCode } });
  if (deliveryCount !== undefined && batch.printCount !== deliveryCount) deny();
  if ((deliveryCount === undefined && batch.printCount > 0) || reprint) scoped(ctx, 'vouchers.reprint', targets);
  const first = await db.hotspotVoucher.findFirstOrThrow({ where: { batchCode, routerId: saved.primaryRouter } });
  const profile = await db.hotspotProfile.findUniqueOrThrow({
    where: { id: first.profileId },
    select: { createdAt: true },
  });
  if (
    !(await db.managementResource.findFirst({
      where: {
        kind: 'profile',
        resourceId: first.profileId,
        organizationId: ctx.member.organizationId,
        proof: profile.createdAt.toISOString(),
      },
    }))
  )
    deny();
  const matching = await db.hotspotVoucher.count({
    where: {
      batchCode,
      profileId: first.profileId,
      routerId: saved.primaryRouter,
      agentId: null,
      retiredAt: null, usageBinding: { batchCode },
    },
  });
  if (matching !== batch.total || !batchReady(batch,(await batchStock(db,[batchCode])).get(batchCode)?.eligible ?? 0)) deny();
  return { scope, profileId: first.profileId, totalQuantity: batch.total, printCount: batch.printCount };
}
export async function pdf(ctx: Authority, credentials: Credential, request: z.infer<typeof printRequest>, deliveryId = randomUUID()) {
  const { createBatchPdf } = await import('@/server/services/voucher-batch-pdf');
  const { batchCode, reprint } = request;
  const { scope, profileId, totalQuantity } = await mayPrint(prisma, ctx, batchCode, reprint);
  return createBatchPdf(scope, { batchCode, profileId, totalQuantity, reprint }, async (tx) => {
    const latest = await authority(tx, credentials, true);
    const {printCount} = await mayPrint(tx, latest, batchCode, reprint);
    if (latest.sessionId !== ctx.sessionId) deny();
    await audit(
      tx,
      latest.member.userId,
      reprint || printCount ? 'PDF_REPRINT' : 'PDF',
      latest.member.organizationId,
      latest.member,
      batchCode,
      { session:latest.sessionId, printCount:printCount+1 },
      deliveryId,
    );
  });
}

// This authorizes access to an already delivered document only. Never use
// this proof for regeneration, initial issue, or access from another session.
const fileAccess = z.object({ batchCode: printRequest.shape.batchCode, deliveryId: z.string().uuid(),
  purpose:z.enum(['open','download']) }).strict();

export async function verifyFileAccess(credentials:Credential, input:unknown) {
  const {batchCode,deliveryId,purpose} = fileAccess.parse(input);
  return prisma.$transaction(async tx => {
    const ctx = await authority(tx,credentials,true);
    const member = ctx.member;
    const receipt = await tx.managementEvent.findUnique({where:{id:deliveryId}});
    if(!receipt || receipt.id!==deliveryId || receipt.actorId!==member.userId ||
      receipt.organizationId!==member.organizationId || receipt.membershipId!==member.id ||
      receipt.version!==member.version || receipt.resource!==batchCode ||
      !['PDF','PDF_REPRINT'].includes(receipt.action)) deny();
    const proof=receipt.evidence as {session?:string;printCount?:number};
    if(proof?.session!==ctx.sessionId || !Number.isSafeInteger(proof.printCount) || !proof.printCount) deny();
    await mayPrint(tx,ctx,batchCode,receipt.action==='PDF_REPRINT',proof.printCount);
    await audit(tx,member.userId,purpose==='open'?'PDF_OPEN_REQUEST':'PDF_DOWNLOAD_REQUEST',
      member.organizationId,member,batchCode,{deliveryId});
    return { allowed:true };
  },{isolationLevel:'Serializable'});
}
