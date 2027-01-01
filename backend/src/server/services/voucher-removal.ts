import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { parseRemoval } from './voucher-removal-input';
import type { OperatorScope } from '../auth/tenant-scope';
import { authority, deny, scoped, type Credential, type DB } from '../owners/authority';
import { stockScope } from '../owners/vouchers';
import { attributes, removeRows, unlinkedRows, voucherInputError } from './voucher-deletion';
import { codeDigest } from './voucher-issue';
import { resolveVoucherFilters } from './voucher-list-filters';

type Actor = { admin: OperatorScope } | { manager: Credential };
type Input = ReturnType<typeof parseRemoval>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const stale = () => voucherInputError('تغير النطاق أو انتهت المعاينة أو استُخدمت. حدّث القائمة وأعد المعاينة.', 'CONFLICT');
const distinct = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => !!v))].sort();

async function identify(tx: DB, actor: Actor, r: Input) {
  if ('manager' in actor) {
    if (r.scope !== 'selected' || !r.filters.batchCode || !/^BATCH-[a-f0-9]{24}$/.test(r.filters.batchCode)) deny();
    const ctx = await authority(tx, actor.manager, true);
    const stock = await stockScope(tx, ctx, r.filters.batchCode);
    if (await tx.hotspotVoucher.count({where:{...stock.where, id:{in:r.ids}}}) !== r.ids!.length) deny();
    return { ...stock, ctx, version: [ctx.sessionId,ctx.member.version,ctx.member.organization.version] };
  }
  const scope = actor.admin;
  const user = await tx.adminUser.findUnique({where:{id:scope.userId}, select:{role:true,isActive:true,username:true}});
  if (!scope.isGlobal || scope.isDenied || scope.role !== 'SUPER_ADMIN' || !user?.isActive || user.role !== 'SUPER_ADMIN')
    throw voucherInputError('هذه العملية للمدير العام فقط.', 'FORBIDDEN');
  return {scope:{...scope,username:user.username}, ctx:null, targets:[], version:[]};
}

async function classify(tx: DB, r: Input, access: Awaited<ReturnType<typeof identify>>) {
  const selection = resolveVoucherFilters({...r.filters, operatorScope:access.scope});
  if (!selection) deny();
  const subset = r.ids ? Prisma.sql`AND v.id IN (${Prisma.join(r.ids)})` : Prisma.empty;
  // Bounded, indexed probes retain only existence, never the usage or password history.
  const evidence = await tx.$queryRaw<Array<{
    id:string; proof:number; ppp:number; attempted:number; authLog:number; openSession:number; admitting:number;
  }>>`SELECT v.id,
    (EXISTS (SELECT 1 FROM voucher_protection pr WHERE pr.voucher_id=v.id)
     OR EXISTS (SELECT 1 FROM voucher_transfer_rights tr WHERE tr.voucherId=v.id)) AS proof,
    EXISTS (SELECT 1 FROM pppoe_users u WHERE u.username=v.code) AS ppp,
    EXISTS (SELECT 1 FROM radius_attempts t WHERE t.voucher_id=v.id) AS attempted,
    EXISTS (SELECT 1 FROM radpostauth l WHERE l.username=v.code) AS authLog,
    EXISTS (SELECT 1 FROM radacct ac WHERE ac.username=v.code AND ac.acctstoptime IS NULL) AS openSession,
    EXISTS (SELECT 1 FROM radius_attempts t WHERE t.voucher_id=v.id AND t.outcome IN ('PENDING','ACCEPT')
      AND t.stopped_at IS NULL AND t.created_at>UTC_TIMESTAMP(3) - INTERVAL 5 MINUTE) AS admitting
    ${selection.rows} ${subset} ORDER BY v.id LIMIT 2001`;
  if (evidence.length > 2000) throw voucherInputError('تجاوز النطاق 2000 كرت. ضيّق الفلاتر أو استخدم الصفحات.');
  if (!evidence.length) throw voucherInputError('لا توجد كروت مطابقة في المخزون.', 'CONFLICT');
  const ids = evidence.map(v => v.id);
  if (r.ids) {
    const requested=new Set(r.ids);
    if (requested.size!==ids.length || ids.some(id=>!requested.has(id))) throw stale();
  }
  const rows = await tx.hotspotVoucher.findMany({ where:{id:{in:ids},retiredAt:null}, orderBy:{id:'asc'},
    select:{...attributes, pauseRevision:true, pauseLeaseUntil:true, agentPrintCount:true, fundingSource:true, settlementPoint:true,
      expiresAt:true, disconnectState:true} });
  if (rows.length !== ids.length) throw stale();
  const batches = distinct(rows.map(v=>v.batchCode));
  const batchInfo = await tx.voucherIssueBatch.findMany({where:{batchCode:{in:batches}},orderBy:{batchCode:'asc'},
    select:{batchCode:true,issued:true,total:true,printCount:true,lastPdfAt:true,updatedAt:true}});
  const byBatch = new Map(batchInfo.map(b=>[b.batchCode,b]));
  if (access.ctx && (batchInfo.length !== 1 || batchInfo[0].issued !== batchInfo[0].total)) deny();
  const byId = new Map(evidence.map(e=>[e.id,e]));
  const transferred = new Set<string>();
  for (let i=0;i<ids.length;i+=200) {
    const prefixes=ids.slice(i,i+200).map(id=>'transfer-'+hash(id)+'-');
    const events=await tx.activityLog.findMany({where:{action:'VOUCHER_STOCK_TRANSFER',
      OR:prefixes.map(startsWith=>({id:{startsWith}}))},select:{id:true}});
    for(const event of events)transferred.add(event.id.slice(0,74));
  }
  if (access.ctx && transferred.size) deny();
  const eligible = new Set((await unlinkedRows(tx, rows.filter(v => {
    const e = byId.get(v.id)!;
    const b = byBatch.get(v.batchCode ?? '');
    return !transferred.has("transfer-"+hash(v.id)+"-") && !v.agentId && !v.agentPrintCount && !v.fundingSource && !v.settlementPoint && !v.pauseRevision &&
      !e.proof && !e.ppp && !e.authLog && !e.attempted && !e.openSession && !b?.printCount && !b?.lastPdfAt;
  }))).map(v=>v.id));
  const hard = rows.filter(v=>eligible.has(v.id));
  const keep = rows.filter(v=>!eligible.has(v.id));
  const active = keep.filter(v=>v.status==='ACTIVE' || byId.get(v.id)!.openSession || byId.get(v.id)!.admitting);
  const blocked = rows.filter(v=>{
    const b = byBatch.get(v.batchCode ?? '');
    return (b && b.issued !== b.total) || (v.pauseLeaseUntil && v.pauseLeaseUntil > new Date());
  });
  const rights = ['vouchers.view', ...(hard.length ? ['vouchers.delete'] : []),
    ...(keep.length ? ['vouchers.retire'] : []), ...(active.length ? ['vouchers.pause','vouchers.disconnect'] : [])] as const;
  if (access.ctx) {
    if (hard.length) scoped(access.ctx,'vouchers.delete',access.targets);
    if (keep.length) scoped(access.ctx,'vouchers.retire',access.targets);
    if (active.length) {
      scoped(access.ctx,'vouchers.pause',access.targets);
      scoped(access.ctx,'vouchers.disconnect',access.targets);
    }
  }
  // Bind the allocation as well as the union of destinations. Moving one grant
  // between two selected cards can leave that union unchanged.
  const grants = await tx.$queryRaw<Array<{routerId:string; count:bigint; revision:string}>>`
    SELECT router_id AS routerId, COUNT(*) AS count,
      CAST(BIT_XOR(CAST(CONV(LEFT(SHA2(JSON_ARRAY(voucher_id,owner_id),256),16),16,10) AS UNSIGNED)) AS CHAR) AS revision
    FROM voucher_radius_grants WHERE voucher_id IN (${Prisma.join(ids)})
    GROUP BY router_id ORDER BY router_id`;
  const routerIds = distinct([...rows.map(v=>v.routerId),...grants.map(g=>g.routerId),...access.targets]);
  if (access.ctx && routerIds.some(t=>!access.targets.includes(t))) deny();
  const routers = await tx.router.findMany({where:{id:{in:routerIds}},select:{id:true,name:true},orderBy:{id:'asc'}});
  const members = await tx.radiusMember.findMany({where:{routerId:{in:routerIds}},select:{routerId:true,networkId:true,network:{select:{name:true}}},orderBy:{routerId:'asc'}});
  const summary = { target:ids.length, hard:hard.length, retired:keep.length, active:active.length, blocked:blocked.length,
    routers:routers.map(x=>x.name), networks:distinct(members.map(x=>x.network.name)), profiles:distinct(rows.map(v=>v.profile.name)),
    batches, global:rows.some(v=>!v.routerId) };
  const snapshot = hash(JSON.stringify([access.scope.userId,access.version,access.targets,r.scope,r.filters,r.ids,
    rows,evidence,batchInfo,grants,hard.map(v=>v.id),routers,members,summary],(_,v)=>typeof v==='bigint'?String(v):v));
  return {ids, hard, keep, active, byId, summary, snapshot, metadata: {rights, scope:r.scope, filters:Object.keys(r.filters),
    routerIds, networks:distinct(members.map(m=>m.networkId)), target:ids.length, hard:hard.length, retired:keep.length,
    pending:active.length, blocked:blocked.length, snapshot}};
}

async function applyRemoval(tx: DB, actorId: string, plan: Awaited<ReturnType<typeof classify>>) {
  const {hard,keep,active,byId,ids} = plan;
  const now = new Date();
  if (hard.length) {
    await tx.voucherCodeHistory.createMany({data:hard.map(v=>({digest:codeDigest(v.code)})),skipDuplicates:true});
    await removeRows(tx,{retiredAt:null},hard);
  }
  if (keep.length) {
    const kept = keep.map(v=>v.id);
    // Keep first login, status, sale and accounting origin intact. pausedAt is
    // the existing central admission interlock, including on older engines.
    const updated = await tx.$executeRaw`UPDATE hotspot_vouchers SET retired_at=${now}, updatedAt=${now},
      pausedAt=COALESCE(pausedAt,${now}), pauseRevision=pauseRevision+1
      WHERE retired_at IS NULL AND id IN (${Prisma.join(kept)})`;
    if (updated !== kept.length) throw stale();
    await tx.voucherRetirement.createMany({data:kept.map(voucherId=>({voucherId, actorId, retiredAt:now}))});
    const codes = keep.filter(v=>!byId.get(v.id)!.ppp).map(v=>v.code);
    if (codes.length) {
      await tx.radcheck.updateMany({where:{username:{in:codes},attribute:'Auth-Type',nas_identifier:null,value:'Accept'},data:{value:'Reject'}});
      const existing = await tx.radcheck.findMany({where:{username:{in:codes},attribute:'Auth-Type'},select:{username:true}});
      const checks = new Set(existing.map(x=>x.username.toLowerCase()));
      const missing = codes.filter(c=>!checks.has(c.toLowerCase()));
      if (missing.length) await tx.radcheck.createMany({data:missing.map(username=>({username,attribute:'Auth-Type',op:':=',value:'Reject'}))});
    }
    if (active.length) await tx.hotspotVoucher.updateMany({where:{id:{in:active.map(v=>v.id)}},
      data:{disconnectState:'pending',retirementRetryAt:now}});
  }
  if (await tx.hotspotVoucher.count({where:{id:{in:ids},retiredAt:null}})) throw stale();
}

export async function voucherRemoval(db: PrismaClient, actor: Actor, input: unknown) {
  const r = parseRemoval(input);
  const token = r.token ?? randomBytes(32).toString('hex');
  const tokenHash = hash(token);
  let operator = 'admin' in actor ? actor.admin : undefined;
  try {
    return await db.$transaction(async tx=>{
      const access = await identify(tx,actor,r);
      operator = access.scope;
      const {userId,username,role:userRole} = operator;
      const confirm = r.action === 'confirm';
      const plan = await classify(tx,r,access);
      const {summary,snapshot,metadata} = plan;
      if (confirm) {
        if (summary.blocked) throw stale();
        const used = await tx.voucherRemovalPreview.deleteMany({where:{tokenHash,actorId:userId,snapshot,expiresAt:{gt:new Date()}}});
        if (used.count !== 1) throw stale();
        await applyRemoval(tx,userId,plan);
      } else {
        await tx.$executeRaw`DELETE FROM voucher_removal_previews WHERE expires_at <= UTC_TIMESTAMP(3) LIMIT 200`;
        if (!summary.blocked) await tx.voucherRemovalPreview.create({data:{tokenHash,actorId:userId,snapshot,expiresAt:new Date(Date.now()+300000)}});
      }
      await tx.activityLog.create({data:{userId,username,userRole,module:'voucher',
        action:confirm?'VOUCHER_REMOVED':'VOUCHER_REMOVAL_PREVIEW',
        description:confirm?'إزالة كروت من المخزون':'معاينة إزالة الكروت',metadata:JSON.stringify(metadata)}});
      return {...summary, ...(confirm ? {remaining:0,pending:summary.active} : summary.blocked ? {} : {token})};
    },{isolationLevel:'Serializable',timeout:30000});
  } catch (error) {
    if (operator) await db.activityLog.create({data:{userId:operator.userId,username:operator.username,userRole:operator.role,
      module:'voucher',action:'VOUCHER_REMOVAL_FAILED',description:'تعذر تنفيذ إزالة الكروت',
      metadata:JSON.stringify({scope:r.scope,action:r.action,reason:error instanceof Error && 'code' in error ? error.code : 'DENIED_OR_FAILED'})}}).catch(()=>null);
    throw error;
  }
}
