import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { buildOperatorScope, type OperatorScope } from '@/server/auth/tenant-scope';
import { subscriberRouterEvidence } from './radius/access-policy';

type DB=Prisma.TransactionClient;
export type Intent={kind:'routers'|'networks'|'owner'|'system'; ids:string[]; ownerId?:string; confirmSystem?:boolean};
export function invalidScope():never {
  throw Object.assign(new Error('النطاق غير متاح أو تغيّر. راجع المالك والشبكات والمعاينة.'),{code:'VALIDATION'});
}
export async function catalogue(db:DB, actor:OperatorScope) {
  if(actor.isDenied) invalidScope();
  const rows=await db.router.findMany({
    where:{isActive:true,authMode:'radius',...(!actor.isGlobal?{id:{in:actor.allowedRouterIds??[]}}:{})},
    orderBy:{id:'asc'},
    select:{connection:{select:{service:true}},id:true,name:true,nasname:true,ipAddress:true,authMode:true,isActive:true,
      membership:{select:{network:{select:{id:true,name:true,ownerId:true,organization:{select:{id:true,name:true,active:true}}}}}}},
  });
  const owners=[...new Set(rows.flatMap(r=>r.membership?[r.membership.network.ownerId]:[]))];
  const names=new Map((await db.adminUser.findMany({where:{id:{in:owners}},select:{id:true,name:true}})).map(o=>[o.id,o.name]));
  const uncertain=rows.flatMap(r=>{
    const w=r.membership?.network;
    return w?.organization && w.ownerId!==w.organization.id?[w.id]:[];
  });
  const proofs=new Set(uncertain.length?(await db.$queryRaw<{id:string}[]>`
    SELECT n.id FROM radius_networks n JOIN radius_adoptions a ON a.networkId=n.id
    AND a.organizationId=n.organizationId AND a.legacyOwner=n.ownerId
    WHERE n.id IN (${Prisma.join(uncertain)})`).map(r=>r.id):[]);
  const sources=await subscriberRouterEvidence(db,rows);
  const observations=await db.sessionObservation.findMany({where:{routerId:{in:rows.map(r=>r.id)},
    readAt:{lte:new Date()},kind:{in:['epoch','acct-insert','acct-update','acct-stop']}},
    select:{routerId:true,kind:true,readAt:true}});
  const epochs=new Map(observations.filter(r=>r.kind==='epoch').map(r=>[r.routerId,+r.readAt]));
  const seen=new Set(observations.filter(r=>r.kind!=='epoch'&&+r.readAt>(epochs.get(r.routerId)??0)).map(r=>r.routerId));
  return rows.flatMap(r=>{
    const network=r.membership?.network;
    const organization=network?.organization;
    if(organization){
      if(!organization.active||network!.ownerId!==organization.id&&!proofs.has(network!.id))return [];
      names.set(organization.id,organization.name);
    }
    const owner=organization?.id??network?.ownerId;
    if(r.connection?.service==='ppp'||!sources.get(r.id)?.addresses.includes(r.nasname)||network&&(!owner||!names.has(owner))) return [];
    return [{id:r.id, name:r.name,networkId:network?.id??null,network:network?.name??null,
      ownerId:owner??null,owner:owner?names.get(owner)!:null,linked:seen.has(r.id)}];
  });
}
export async function previewScope(db:DB,actor:OperatorScope,input:Intent, draftOnly=false) {
  if(!input||actor.isDenied||!['routers','networks','owner','system'].includes(input.kind)||
    !Array.isArray(input.ids)||input.ids.length>256||input.ids.some(id=>typeof id!=='string'||!id||id.length>191)||
    new Set(input.ids).size!==input.ids.length)invalidScope();
  const {kind,ids}=input;
  const global=kind==='system';
  if(global&&(!actor.isGlobal||actor.role!=='SUPER_ADMIN'||ids.length||input.ownerId))invalidScope();
  if(kind==='owner'&&(!input.ownerId||ids.length))invalidScope();
  const all=global?[]:await catalogue(db,actor);
  const requested=all.filter(r=>kind==='owner'?r.ownerId===input.ownerId:
    kind==='networks'?!!r.networkId&&ids.includes(r.networkId):ids.includes(r.id));
  // An owner-wide batch is a snapshot, including only already linked destinations.
  // Explicit partial selections must never be silently contracted.
  const excluded=requested.filter(r=>!r.linked);
  if(!draftOnly&&excluded.length&&kind!=='owner')invalidScope();
  const selected=requested.filter(r=>r.linked || (draftOnly&&kind!=='owner'));
  const primary=selected.find(r=>kind==='routers'&&r.id===ids[0])??selected[0];
  const ownerId=primary?.ownerId??null;
  if(!global&&(!primary||selected.length>256||
    (input.ownerId!==undefined&&input.ownerId!==ownerId)||
    (kind==='routers'&&selected.length!==ids.length)||
    (kind==='networks'&&new Set(selected.map(r=>r.networkId)).size!==ids.length)||
    (selected.length>1&&(!ownerId||['VIEWER','COLLECTOR'].includes(actor.role)))||
    selected.some(r=>r.ownerId!==ownerId)))invalidScope();
  const networks=[...new Set(selected.map(r=>r.networkId).filter((v):v is string=>!!v))];
  if(kind==='networks'){
    // A partial grant cannot be described as a whole network.
    const total=await db.radiusMember.count({where:{networkId:{in:networks},router:{isActive:true,authMode:'radius'}}});
    if(total!==selected.length)invalidScope();
  }
  const label=global?'جميع شبكات النظام الحالية والمستقبلية':
    kind==='networks'?'يعمل في '+networks.map(id=>selected.find(r=>r.networkId===id)!.network).join('، '):
    selected.length===1?'خاص براوتر '+primary.name+' فقط':
    (kind==='owner'?'راوترات '+primary.owner+' المعتمدة لهذه الدفعة · ':'يعمل على ')+selected.map(r=>r.name).join('، ');
  const snapshot=selected.map(({id,name,networkId,network})=>({id,name,networkId,network}));
  const primaryRouter=primary?.id??null;
  const digest=createHash('sha256').update(JSON.stringify([actor.userId,actor.role,kind,ownerId,primaryRouter,label,snapshot,excluded.map(r=>r.id)])).digest('hex');
  return {kind,ownerId,issuedBy:actor.userId,primaryRouter,label,snapshot,digest,
    pending:excluded.map(r=>r.name),extra:selected.filter(r=>r!==primary).map(r=>r.id),networks};
}
// The preview also contains UI-only eligibility, print and pricing details.
// Persist only the reviewed scope, irrespective of the issuing channel.
function scopeRecord({kind,ownerId,issuedBy,primaryRouter,label,snapshot,digest}: Awaited<ReturnType<typeof previewScope>>) {
  return {kind,ownerId,issuedBy,primaryRouter,label,snapshot,digest};
}
export type RequestedScope={pointId?:string;scopeIntent?:Intent;scopeDigest?:string;routerId?:string;extraRouterIds?:string[];allRadius?:boolean;agentId?:string};
export async function verifyScope(db:DB,userId:string,body:RequestedScope&{profileId?:string;totalQuantity?:number;batchCode?:string;part?:number},delegation?:import('../owners/authority').Credential, phase:'review'|'commit'='commit') {
  if(delegation){
    const {authority,deny,audit}=await import('../owners/authority');
    const ctx=await authority(db,delegation,phase==='commit');
    if(ctx.member.userId!==userId||!body.scopeIntent||!body.totalQuantity||!body.profileId||body.allRadius||body.agentId)return deny();
    const {review}=await import('../owners/issuance');
    const q=await review(db,ctx,body.scopeIntent,body.profileId,body.totalQuantity,body.pointId);
    const {extra}=q;
    if(q.digest!==body.scopeDigest||q.primaryRouter!==body.routerId||JSON.stringify(extra)!==JSON.stringify(body.extraRouterIds))return deny();
    if(phase==='commit')await audit(db,userId,'ISSUE_PART',ctx.member.organizationId,ctx.member,body.batchCode,{part:body.part??1});
    return scopeRecord(q);
  }
  const user=await db.adminUser.findUnique({where:{id:userId},select:{id:true,username:true,isActive:true,role:true,areaId:true,collectorRouterIds:true}});
  if(!user?.isActive||!body.scopeIntent)invalidScope();
  if(user.role!=='SUPER_ADMIN'){
    const assign=await db.userPermission.findMany({where:{userId},select:{permission:{select:{key:true,isActive:true}}}});
    const permitted=assign.length ? assign.some(row=>row.permission.key==='vouchers.generate'&&row.permission.isActive):
      await db.rolePermission.count({where:{role:user.role,permission:{key:'vouchers.generate',isActive:true}}});
    if(!permitted)invalidScope();
  }
  const check=await previewScope(db,buildOperatorScope(user),body.scopeIntent);
  const {extra}=check;
  if(check.digest!==body.scopeDigest||check.primaryRouter!==(body.routerId||null)||
    extra.length!==(body.extraRouterIds??[]).length||extra.some(id=>!body.extraRouterIds?.includes(id))||
    (body.allRadius===true)!==(check.kind==='system')||
    check.kind==='system'&&!body.scopeIntent.confirmSystem||
    body.agentId&&(extra.length||check.kind!=='routers'))invalidScope();
  return scopeRecord(check);
}
