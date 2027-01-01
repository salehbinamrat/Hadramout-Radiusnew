import { z } from 'zod';
import { checkDish, checkTerminal } from './dish-check';
import { enabled as monitoring } from '@/server/antennas/runtime';
import { prisma } from '@/server/db/client';
import { authority, audit, deny, id, scoped, type Credential } from './authority';

const reference = { id, revision: z.number().int().positive(), confirm: z.literal(true) };
const removal = z.discriminatedUnion('kind', [
  z.object({ ...reference, kind: z.literal('antenna') }).strict(),
  z.object({ ...reference, kind: z.literal('terminal'), updatedAt: z.string().datetime() }).strict(),
]);

// No network or provider calls. Recheck the session, assignment and device
// generation under the same transaction that retires this specific link.
export async function removeDevice(credentials: Credential, data: unknown) {
  const request = removal.parse(data);
  const { kind, id: resourceId, revision } = request;
  const archive = kind === 'antenna' ? await import('@/server/antennas/service') : null;
  return prisma.$transaction(async tx => {
    const ctx = await authority(tx, credentials, true);
    const { organizationId, userId } = ctx.member;
    const key = { kind, resourceId };
    const binding = await tx.managementResource.findUnique({ where: { kind_resourceId: key } });
    if (!binding?.routerId || binding.organizationId !== organizationId || binding.resourceId !== resourceId) deny();
    const routerId = binding.routerId;
    const rights = kind === 'antenna' ? 'antennas' : 'starlink';
    scoped(ctx, `${rights}.view`, [routerId]);
    scoped(ctx, `${rights}.remove`, [routerId]);
    if (request.kind === 'antenna') {
      const row = await tx.antennaNode.findUnique({ where: { id: resourceId } });
      if (!row || row.id !== resourceId || row.state === 'ARCHIVED' || row.revision !== revision ||
          (row.routerId !== routerId && row.routerId !== 'airOS-local') ||
          binding.proof !== row.fingerprint + '@' + row.createdAt.toISOString() || row.request === 'backup') deny();
      const now = new Date();
      const change = await archive!.prepareArchive(tx, row, userId, now);
      const updated = await tx.antennaNode.updateMany({
        where: { id: resourceId, revision, OR: [{ lease: null }, { leaseUntil: { lt: now } }] },
        data: { ...change, revision: { increment: 1 }, lease: null, leaseUntil: null },
      });
      if (updated.count !== 1) deny();
    } else {
      const row = await tx.starlinkTerminal.findUnique({
        where: { id: resourceId }, select: { id:true, routerId:true, linkVersion:true, createdAt:true, updatedAt:true },
      });
      if (!row || row.id !== resourceId || row.routerId !== routerId || row.linkVersion !== revision ||
          request.updatedAt !== row.updatedAt.toISOString() ||
          binding.proof !== row.linkVersion + '@' + row.createdAt.toISOString()) deny();
      // Shared service profiles and their billing belong to a separate review.
      const updated = await tx.starlinkTerminal.updateMany({
        where: { id: resourceId, routerId, updatedAt: row.updatedAt, linkVersion: revision, profiles: { none: {} } },
        data: { routerId:null, areaId:null, wanPort:null, endpointKey:null,
          updatedAt: new Date(Math.max(Date.now(), +row.updatedAt + 1)), linkVersion: { increment: 1 } },
      });
      if (updated.count !== 1) deny();
    }
    await tx.managementResource.delete({ where: { kind_resourceId: key } });
    await audit(tx, userId, kind === 'antenna' ? 'ANTENNA_ARCHIVE' : 'TERMINAL_DETACH',
      organizationId, ctx.member, resourceId, { routerId, revision, kind });
    return { removed: true };
  }, { isolationLevel: 'Serializable' });
}

const label = z.string().trim().min(1).max(100).regex(/^[^\u0000-\u001f\u007f]+$/u);
const update = z.discriminatedUnion('kind',[
  checkDish,
  z.object({...reference,kind:z.literal('antenna'),name:label}).strict(),
  z.object({...reference,kind:z.literal('checkAntenna')}).strict(),
  z.object({...reference,kind:z.literal('registerAntenna'),offeredAt:z.string().datetime()}).strict(),
  z.object({...reference,kind:z.literal('terminal'),name:label,updatedAt:z.string().datetime()}).strict(),
  z.object({kind:z.literal('registerTerminal'),routerId:id,name:label,site:label,
    wanPort:z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),confirm:z.literal(true)}).strict(),
]);

// Only local inventory fields. Route selection, credentials, firmware and
// billing require their own verified workflows and cannot be supplied here.
export async function editDevice(credentials:Credential,data:unknown){
  const change=update.parse(data);
  if(change.kind==='checkTerminal') return checkTerminal(credentials,change);
  return prisma.$transaction(async tx=>{
    const ctx=await authority(tx,credentials,true);
    const {organizationId,userId}=ctx.member;
    const {kind}=change;
    if(kind==='registerAntenna'){
      // Never accept an address, route, host key or credentials from a delegate.
      // Only a pre-registered, explicitly offered node can enter the inventory.
      const key={kind:'antenna',resourceId:change.id};
      const offer=await tx.managementResource.findUnique({where:{kind_resourceId:key}});
      if(!offer?.routerId || offer.organizationId!==organizationId || offer.resourceId!==change.id ||
        offer.createdAt.toISOString()!==change.offeredAt) deny();
      const {routerId}=offer;
      scoped(ctx,'antennas.view',[routerId]);
      scoped(ctx,'antennas.create',[routerId]);
      const node=await tx.antennaNode.findUnique({where:{id:change.id},
        select:{id:true,revision:true,routerId:true,state:true,fingerprint:true,createdAt:true}});
      if(!node || node.id!==change.id || node.revision!==change.revision || node.routerId!==routerId ||
        node.state==='ARCHIVED') deny();
      const proof=node.fingerprint+'@'+node.createdAt.toISOString();
      if(offer.proof!=='offer:'+node.revision+':'+proof) deny();
      const result=await tx.managementResource.updateMany({where:{...key,organizationId,routerId,
        proof:offer.proof,createdAt:offer.createdAt},data:{proof,createdAt:new Date()}});
      if(result.count!==1) deny();
      await audit(tx,userId,'ANTENNA_REGISTER',organizationId,ctx.member,change.id,{routerId,revision:node.revision});
      return {registered:true};
    }
    if(kind==='checkAntenna'){
      if(!monitoring()) deny();
      const node=await tx.antennaNode.findUnique({where:{id:change.id},select:{
        id:true,routerId:true,revision:true,fingerprint:true,createdAt:true,latest:true}});
      if(!node || node.id!==change.id || node.revision!==change.revision) deny();
      const {routerId,revision}=node;
      const binding=await tx.managementResource.findUnique({where:{kind_resourceId:{kind:'antenna',resourceId:node.id}}});
      if(!binding || binding.routerId!==routerId || binding.organizationId!==organizationId ||
        binding.proof!==node.fingerprint+'@'+node.createdAt.toISOString()) deny();
      for(const op of ['antennas.view','antennas.monitor','antennas.testConnection'] as const)
        scoped(ctx,op,[routerId]);
      const checked=z.object({checkedAt:z.number()}).safeParse(node.latest);
      if(checked.success && Date.now()-checked.data.checkedAt<30_000) deny();
      const event=await audit(tx,userId,'ANTENNA_CHECK',organizationId,ctx.member,node.id,
        {routerId,revision,session:ctx.sessionId,channel:ctx.channel});
      const updated=await tx.antennaNode.updateMany({where:{
        id:node.id,revision,routerId,state:{notIn:['ARCHIVED','BLOCKED']},lease:null,request:null,
      },data:{request:'owner-probe',requestedBy:event.id,nextCheck:new Date()}});
      if(updated.count!==1) deny();
      return {queued:true};
    }
    const {name}=change;
    if(kind==='registerTerminal'){
      const {routerId,site,wanPort}=change;
      scoped(ctx,'starlink.view',[routerId]);
      scoped(ctx,'starlink.create',[routerId]);
      if(await tx.starlinkTerminal.findFirst({where:{routerId,wanPort},select:{id:true}})) deny();
      const dish=await tx.starlinkTerminal.create({data:{name,routerId,site,wanPort}});
      await tx.managementResource.create({data:{kind:'terminal',resourceId:dish.id,organizationId,routerId,
        proof:dish.linkVersion+'@'+dish.createdAt.toISOString()}});
      await audit(tx,userId,'TERMINAL_REGISTER',organizationId,ctx.member,dish.id,{routerId});
      return {registered:true,monitoring:false};
    }
    const {id:resourceId,revision}=change;
    const binding=await tx.managementResource.findUnique({where:{kind_resourceId:{kind,resourceId}}});
    if(!binding?.routerId || binding.organizationId!==organizationId) deny();
    const {routerId}=binding;
    const prefix=kind==='antenna'?'antennas':'starlink';
    scoped(ctx,`${prefix}.view`,[routerId]);
    scoped(ctx,`${prefix}.update`,[routerId]);
    if(change.kind==='antenna'){
      const n=await tx.antennaNode.findUnique({where:{id:resourceId},select:{fingerprint:true,createdAt:true}});
      if(!n || n.fingerprint+'@'+n.createdAt.toISOString()!==binding.proof) deny();
      const changed=await tx.antennaNode.updateMany({where:{id:resourceId,revision,state:{not:'ARCHIVED'},
        routerId:{in:[routerId,'airOS-local']},lease:null,request:null},data:{name,revision:{increment:1}}});
      if(changed.count!==1) deny();
    } else {
      const t=await tx.starlinkTerminal.findUnique({where:{id:resourceId},select:{createdAt:true}});
      if(!t || revision+'@'+t.createdAt.toISOString()!==binding.proof) deny();
      const changed=await tx.starlinkTerminal.updateMany({where:{id:resourceId,routerId,linkVersion:revision,
        updatedAt:new Date(change.updatedAt)},data:{name,updatedAt:new Date(Math.max(Date.now(),Date.parse(change.updatedAt)+1))}});
      if(changed.count!==1) deny();
    }
    await audit(tx,userId,'DEVICE_RENAME',organizationId,ctx.member,resourceId,{kind,routerId,revision});
    return {updated:true};
  },{isolationLevel:'Serializable'});
}
