import {agentInventory} from '@/server/auth/agent-inventory';
import type { Prisma } from '@prisma/client';
import {distributionAccess, parentSelection, tree} from '@/server/auth/agent-distribution';
import {catalogue, previewScope} from '@/server/services/voucher-scope';
import {editionTerms, selectedArtwork} from './edition-terms';
import {destinationProof, pinned, plansEnabled, publication} from './plan-access';
import {fingerprint,type DB} from './authority';

// The global administrator must bind this commercial account independently
// of its current NAS assignment. A network move invalidates the old proof.
export const agencyProof=(createdAt:Date,assignedAt:Date)=>
  fingerprint(JSON.stringify([createdAt,assignedAt]));
export const agentChannel=()=>plansEnabled()&&process.env.TENANT_AGENT_SALES_ENABLED==='true';

export async function boundAgents(db:DB,organizationId:string,routers:string[],ids?:string[],historical=false){
  if(!routers.length||(!historical&&!agentChannel()))return [];
  const resources=await db.managementResource.findMany({
    where:{organizationId,kind:'agent',routerId:{in:routers},...(ids?{resourceId:{in:ids}}:{})},
  });
  if(!resources.length)return [];
  const bindings=new Map(resources.map(r=>[r.resourceId,r]));
  const rows=await db.agent.findMany({
    where:{id:{in:[...bindings.keys()]},routerId:{in:routers},isActive:true},
    select:{id:true,createdAt:true,name:true,routerId:true,
      router:{select:{membership:{select:{assignedAt:true,network:{select:{organizationId:true}}}}}}},
    orderBy:{id:'asc'},
  });
  return rows.flatMap(a=>{
    const grant=bindings.get(a.id),live=a.router?.membership;
    if(!a.routerId||!grant||grant.routerId!==a.routerId||live?.network.organizationId!==organizationId||
      agencyProof(a.createdAt,live.assignedAt)!==grant.proof)return [];
    return [{id:a.id,name:a.name,routerId:a.routerId}];
  });
}

type Account=Prisma.agentGetPayload<{select:typeof parentSelection & typeof tree}>;
// A previous quote is not a bearer capability. Check the commercial binding
// on every inventory read, sale and handoff, even after sales have closed.
export async function agentStockContext(db:DB,agent:Account){
  const {routerId,id}=agent;
  const where=agentInventory(id,routerId);
  const access=distributionAccess(agent);
  if(!routerId||!access.active)return {where:{...where,id:{in:[]}},org:null};
  const grant=await db.managementResource.findUnique({
    where:{kind_resourceId:{kind:'agent',resourceId:id}},
    select:{organizationId:true,routerId:true,organization:{select:{active:true}}},
  });
  let org:string|null=null;
  if(grant?.organization.active&&grant.routerId===routerId){
    const chain=[id,...(agent.parentAgent?[agent.parentAgent.id]:[]),
      ...(agent.parentAgent?.parentAgent?[agent.parentAgent.parentAgent.id]:[])];
    const bound=await boundAgents(db,grant.organizationId,[routerId],chain,true);
    if(chain.every(member=>bound.some(b=>b.id===member)))org=grant.organizationId;
  }
  where.OR=[{profile:{edition:null},NOT:{profileId:{startsWith:'plan-'}}}];
  if(org)where.OR.push({
    profile:{edition:{resource:{organizationId:org},destinations:{some:{routerId}}}},
    usageBinding:{snapshot:{ownerId:org,issuedBy:id,primaryRouter:routerId}},
  });
  return {where,org};
}

export async function agentEditions(db:DB,agent:Account,profileId?:string){
  const {routerId}=agent;
  const policy=distributionAccess(agent);
  if(!agentChannel()||!routerId||!policy.canIssue||!policy.canSell)return [];
  const {org}=await agentStockContext(db,agent);
  if(!org)return [];
  const actor={userId:agent.id,username:agent.name,role:'AGENT',allowedAreaId:null,
    isDenied:false,isGlobal:false,allowedRouterIds:[routerId]};
  const sites=await catalogue(db,actor);
  if(!sites.some(r=>r.id===routerId&&r.linked&&r.ownerId===org))return [];
  const scope=await previewScope(db,actor,{kind:'routers',ids:[routerId],ownerId:org});
  const editions=await db.planEdition.findMany({
    where:{profileId,status:'PUBLISHED',resource:{organizationId:org},destinations:{some:{routerId}}},
    include:{destinations:destinationProof,resource:true,profile:true},
  });
  const terms=await editionTerms(db,org,editions.map(e=>e.profileId));
  const now=new Date();
  return editions.flatMap(e=>{
    const t=terms.get(e.profileId);
    if(!t||!e.designId||!t.agentIds.includes(agent.id)||
      (profileId!==undefined&&e.profileId!==profileId)||
      (policy.profileIds&&!policy.profileIds.includes(e.profileId))||
      !pinned(e.destinations,org)||publication(e,now)!=='PUBLISHED'||
      e.resource.proof!==e.profile.createdAt.toISOString())return [];
    const point=t.points.some(p=>p.routerId===routerId)?routerId:undefined;
    const designId=selectedArtwork(e.designId,t,point,[routerId])!;
    return [{org,scope,mode:t.mode,unit:t.unit,designId,edition:e.edition,revision:e.revision,
      title:e.title,profile:e.profile}];
  });
}

// Historical output does not depend on whether new sales are enabled.
// Recheck the original issuer, live hierarchy, binding and unchanged artwork.
export async function agentBatchAccess(db:DB,agentId:string,sessionVersion:number,batchCode:string){
  const agent=await db.agent.findUnique({where:{id:agentId},include:tree});
  if(!agent?.routerId||agent.id!==agentId||agent.sessionVersion!==sessionVersion)return null;
  const rights=distributionAccess(agent);
  if(!rights.canPrint)return null;
  const routerId=agent.routerId;
  const batch=await db.voucherIssueBatch.findUnique({where:{batchCode}});
  if(!batch?.printDesignId||batch.issued!==batch.total||batch.total>500||batch.batchCode!==batchCode)return null;
  const s=JSON.parse(batch.profileSnapshot);
  if(s.channel!=='agent'||s.agentId!==agentId||s.pointId!==routerId||s.transferred||
    typeof s.ownerId!=='string'||typeof s.profileId!=='string'||s.designId!==batch.printDesignId||
    (rights.profileIds&&!rights.profileIds.includes(s.profileId)))return null;
  const row=await db.planEdition.findUnique({where:{profileId:s.profileId},
    include:{destinations:destinationProof,resource:{include:{organization:true}}}});
  if(!row?.resource.organization.active||row.resource.organizationId!==s.ownerId||row.edition!==s.edition||
    !pinned(row.destinations,s.ownerId)||!row.destinations.some(d=>d.routerId===routerId))return null;
  const chain=[agentId,...(agent.parentAgent?[agent.parentAgent.id]:[]),
    ...(agent.parentAgent?.parentAgent?[agent.parentAgent.parentAgent.id]:[])];
  const bound=await boundAgents(db,s.ownerId,[routerId],chain,true);
  if(!chain.every(id=>bound.some(b=>b.id===id)))return null;
  const terms=(await editionTerms(db,s.ownerId,[s.profileId])).get(s.profileId);
  if(!terms?.agentIds.includes(agentId)||
    (terms.points.find(p=>p.routerId===routerId)?.designId??row.designId)!==batch.printDesignId)return null;
  const count=await db.hotspotVoucher.count({where:{agentId,routerId,profileId:s.profileId,batchCode,
    router:{isActive:true,authMode:'radius'},usageBinding:{batchCode,snapshot:{ownerId:s.ownerId,issuedBy:agentId,primaryRouter:routerId}}}});
  if(count!==batch.issued)return null;
  // A historical design cannot restore a withdrawn contact grant. Bind this
  // decision to the current session without persisting the contact in a receipt.
  const contact=agent.printContact?[agent.name,agent.phone].join(' · '):'';
  return {contact,scope:{userId:agent.id,username:agent.name,role:'AGENT',isDenied:false,isGlobal:false,
    allowedAreaId:null,allowedRouterIds:[routerId]},profileId:row.profileId,total:batch.total,
    stamp:fingerprint(JSON.stringify([batch.fingerprint,batch.printDesignId,agentId,routerId,chain,sessionVersion,contact]))};
}
