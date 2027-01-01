import { Prisma } from '@prisma/client';
import { subscriberRouterEvidence } from '../services/radius/access-policy';
import { z } from 'zod';
import { audit, deny, fingerprint, grants, id, type DB } from './authority';

export const transferRequest = z.object({
  action: z.literal('transfer'),
  organizationId: id,
  sourceNetworkId: id,
  targetNetworkId: id,
  routerIds: z.array(id).min(1).max(256).refine(ids => new Set(ids).size === ids.length),
  reason: z.string().trim().min(5).max(191),
  approval: z.object({ previewId: z.string().uuid(), confirm: z.literal(true) }).strict().optional(),
}).strict();

// Only the already-authorized directory transaction may call this. No calls
// to devices or authentication workers while holding the database locks.
export async function transferRouters(db: DB, actor: string, x: z.infer<typeof transferRequest>) {
  const ids = [...x.routerIds].sort();
  const from = x.organizationId;
  const nets = await db.radiusNetwork.findMany({
    where: { id: {in: [x.sourceNetworkId,x.targetNetworkId]} },
    include: { organization:true },
  });
  const source = nets.find(n => n.id === x.sourceNetworkId);
  const target = nets.find(n => n.id === x.targetNetworkId);
  if (!source || !target || source.organizationId !== from || !target.organizationId ||
      target.organizationId === from || nets.some(n => !n.organization?.active)) deny();
  for (const n of nets) {
    if (n.ownerId === n.organizationId) continue;
    const proof = await db.$queryRaw<{networkId:string}[]>`SELECT networkId FROM radius_adoptions
      WHERE networkId=${n.id} AND legacyOwner=${n.ownerId} AND organizationId=${n.organizationId}`;
    if (proof.length !== 1 || proof[0].networkId !== n.id) deny();
  }
  const to = target.organizationId;
  const parties = [from,to].sort();
  const selected = {in:ids};
  const members = await db.radiusMember.findMany({
    where:{routerId:selected,networkId:source.id},
    select:{routerId:true,assignedAt:true,router:{select:{
      id:true,name:true,isActive:true,authMode:true,nasname:true,ipAddress:true,connection:{select:{service:true}}
    }}}, orderBy:{routerId:'asc'},
  });
  if (members.length !== ids.length || members.some(m => !ids.includes(m.routerId) ||
      !m.router.isActive || m.router.authMode !== 'radius' || m.router.connection?.service === 'ppp')) deny();
  const sources = await subscriberRouterEvidence(db,members.map(m=>m.router));
  if (members.some(m=>!sources.get(m.routerId)?.addresses.includes(m.router.nasname))) deny();
  // Devices, service accounts and distributors need their own custody
  // review. Never make them follow a router by address or employee name.
  const bound = { routerId:selected };
  // Router-bound artwork has no independent commercial owner. Require a
  // reviewed reassignment before letting a new organization see the NAS.
  if (await db.voucherTemplate.count({where:bound})) deny();
  if (await db.managementResource.count({where:{...bound,kind:{in:['antenna','terminal']}}}) ||
      await db.antennaNode.count({where:{...bound,state:{not:'ARCHIVED'}}}) ||
      await db.starlinkTerminal.count({where:bound}) || await db.agent.count({where:bound})) deny();

  const staff = await db.managementMembership.findMany({
    where:{organizationId:{in:parties}}, orderBy:{id:'asc'},
    select:{id:true,version:true,organizationId:true,grants:true},
  });
  const customers = await db.pppoeUser.findMany({
    where:bound, orderBy:{id:'asc'}, select:{id:true,routerId:true},
  });
  // Freeze the exact previously usable pairs. Compare the set again after
  // switching, including denied-to-allowed changes caused by old snapshots.
  const pairs = () => db.$queryRaw<{routerId:string;voucherId:string;batchCode:string;digest:string}[]>`
    SELECT a.routerId,a.voucherId,b.batchCode,s.digest FROM voucher_nas_access a
    JOIN voucher_usage_bindings b ON b.voucherId=a.voucherId
    JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode
    WHERE a.routerId IN (${Prisma.join(ids)}) AND s.kind IN ('routers','networks','owner')
    ORDER BY a.routerId,a.voucherId`;
  const existing = await pairs();
  // A partially generated batch must be finished or reviewed before moving.
  if (existing.length) {
    const batches = [...new Set(existing.map(p => p.batchCode))];
    for (let pos=0;pos<batches.length;pos+=500) {
      const rows = await db.voucherIssueBatch.findMany({where:{batchCode:{in:batches.slice(pos,pos+500)}},
        select:{issued:true,total:true}});
      if (rows.some(b => b.issued !== b.total)) deny();
    }
  }
  const plans=await db.planDestination.findMany({where:{routerId:{in:ids}},
    select:{routerId:true,profileId:true,plan:{select:{revision:true}}},orderBy:[{routerId:'asc'},{profileId:'asc'}]});
  const affected = { affectedPlans:new Set(plans.map(row=>row.profileId)).size, from, to, source:source.id, target:target.id, routers:ids,
    subscribers:customers.length, rights:existing.length, reason:x.reason };
  const digest = fingerprint(JSON.stringify([actor, affected, source, target, members, customers, staff, existing, plans]));
  if (!x.approval) {
    const event = await audit(db,actor,'TRANSFER_PREVIEW',from,null,source.id,{digest});
    return {previewId:event.id, ...affected, sourceName:source.name, targetName:target.name,
      recipient:target.organization!.name, accounts:staff.length};
  }
  const preview = await db.managementEvent.findUniqueOrThrow({where:{id:x.approval.previewId}});
  const age = Date.now() - +preview.createdAt;
  if (age < 0 || age > 300000 || preview.actorId !== actor || preview.organizationId !== from ||
      preview.action !== 'TRANSFER_PREVIEW' || preview.resource !== source.id ||
      (preview.evidence as {digest?:string})?.digest !== digest) deny();
  const event = await audit(db,actor,'ROUTER_TRANSFER_OUT',from,null,source.id,
    {...affected,previewId:preview.id,digest});
  await audit(db,actor,'ROUTER_TRANSFER_IN',to,null,target.id,{...affected,transferId:event.id});
  for (let pos=0;pos<existing.length;pos+=500) {
    const rows = existing.slice(pos,pos+500).map(p =>
      Prisma.sql`(${p.voucherId},${p.routerId},${p.batchCode},${p.digest},${target.id},${to},${event.id})`);
    await db.$executeRaw`INSERT INTO voucher_transfer_rights
      (voucherId,routerId,batchCode,scopeDigest,networkId,organizationId,eventId) VALUES ${Prisma.join(rows)}
      ON DUPLICATE KEY UPDATE networkId=VALUES(networkId),organizationId=VALUES(organizationId),
        batchCode=VALUES(batchCode),scopeDigest=VALUES(scopeDigest),eventId=VALUES(eventId)`;
  }
  const moved = await db.radiusMember.updateMany({where:{...bound,networkId:source.id},
    data:{networkId:target.id,assignedBy:actor,assignedAt:new Date()}});
  if (moved.count !== ids.length || JSON.stringify(await pairs()) !== JSON.stringify(existing)) deny();
  // Remove explicit router assignments on both sides so a later return never
  // revives a stale fixed rule. A dynamic network grant was separately confirmed.
  for (const member of staff) {
    const before = grants.parse(member.grants);
    if (!before.some(rule => rule.routers.some(r => ids.includes(r)))) continue;
    const after = before.map(rule=>({...rule,routers:rule.routers.filter(r=>!ids.includes(r))}))
      .filter(rule=>rule.all || rule.routers.length || rule.networks.length);
    const updated = await db.managementMembership.update({where:{id:member.id,version:member.version},
      data:{grants:after,version:{increment:1}}});
    await audit(db,actor,'TRANSFER_PRUNE',member.organizationId,updated,event.id,{before,after});
  }
  await db.managementOrganization.updateMany({where:{id:{in:parties}},data:{version:{increment:1}}});
  const revoked = await db.managementSession.updateMany({
    where:{membership:{organizationId:{in:parties}},revokedAt:null},data:{revokedAt:new Date()}});
  await audit(db,actor,'TRANSFER_REVOKE',from,null,event.id,{sessions:revoked.count});
  return {transferId:event.id,moved:moved.count,revoked:revoked.count};
}
