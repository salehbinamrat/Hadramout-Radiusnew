import type {hotspotProfile, voucherOrder} from '@prisma/client';
import {catalogue,previewScope} from '../services/voucher-scope';
import {fingerprint,type DB} from './authority';
import {editionTerms} from './edition-terms';
import {destinationProof,pinned,plansEnabled,publication} from './plan-access';

// One server-side storefront per installation. Never take the owner from
// a route, host header, query parameter or buyer-provided organization.
export function storeOwner(){
  const id=process.env.TENANT_STORE_ORGANIZATION_ID?.trim();
  return id&&id.length<=191?id:null;
}
export const storeEnabled=(org:string)=>plansEnabled()&&storeOwner()===org&&
  process.env.TENANT_STORE_ENABLED==='true';
const actor=(ids:string[])=>({userId:'store',username:'store',role:'STORE',isGlobal:false,
  isDenied:false,allowedAreaId:null,allowedRouterIds:ids});

export async function storeEditions(db:DB,profileId?:string,accepted=false){
  const org=storeOwner();
  if(!org||(!accepted&&!storeEnabled(org))||(accepted&&!profileId))return [];
  const editions=await db.planEdition.findMany({
    where:{profileId,resource:{organizationId:org,organization:{active:true}},
      ...(!accepted&&{status:'PUBLISHED'})},
    include:{resource:true,profile:true,destinations:destinationProof},
  });
  if(!editions.length)return [];
  const terms=await editionTerms(db,org,editions.map(e=>e.profileId));
  const ids=[...new Set(editions.flatMap(e=>e.destinations.map(d=>d.routerId)))];
  const sites=await catalogue(db,actor(ids));
  const actual=new Set(sites.filter(r=>r.linked&&r.ownerId===org).map(r=>r.id));
  return editions.flatMap(e=>{
    const t=terms.get(e.profileId);
    if(!t?.store||!e.designId||t.mode==='different'||e.profile.resellerFee!==0||
        e.profile.sellingPrice<=0||e.resource.proof!==e.profile.createdAt.toISOString()||
        (profileId!==undefined&&e.profileId!==profileId)||
        (!accepted&&publication(e)!=='PUBLISHED')||!pinned(e.destinations,org)||
        !e.destinations.every(d=>actual.has(d.routerId)))return [];
    const routers=e.destinations.map(d=>d.routerId).sort();
    const p=e.profile;
    const view={id:p.id,name:e.title,sellingPrice:p.sellingPrice,speed:p.speed,validityValue:p.validityValue,
      validityUnit:p.validityUnit,usageQuota:p.usageQuota?.toString()??null,unit:t.unit,mode:t.mode,
      usageDuration:p.usageDuration,edition:e.edition,eVoucherAccess:true,
      destinations:sites.filter(s=>routers.includes(s.id)).map(s=>s.name)};
    return [{org,routers,view,designId:e.designId}];
  });
}

type Order=Pick<voucherOrder,'id'|'orderNumber'|'profileId'|'quantity'|'totalAmount'|'snapshotSellingPrice'>;
export async function storeReceipt(db:DB,order:Order,phase:'create'|'payment'|'settlement'|'delivery'){
  // New payment attempts need an open offer. An already authorized payment
  // keeps the purchased terms after an offer closes, never new destinations.
  const accepted=phase==='settlement'||phase==='delivery';
  const offer=(await storeEditions(db,order.profileId,accepted))[0];
  if(!offer||offer.view.sellingPrice!==order.snapshotSellingPrice||
      offer.view.sellingPrice*order.quantity!==order.totalAmount) return null;
  const scope=await previewScope(db,actor(offer.routers),{kind:'routers',ids:offer.routers,ownerId:offer.org});
  const {id,orderNumber,profileId,quantity,totalAmount}=order;
  const digest=fingerprint(JSON.stringify([id,orderNumber,profileId,quantity,totalAmount,offer.view.edition,
    offer.designId,offer.view.mode,scope.digest]));
  const receipt='store:'+id;
  if(phase==='create'){
    await db.managementEvent.create({data:{id:receipt,actorId:'store',organizationId:offer.org,
      action:'STORE_ORDER',resource:id,evidence:{digest,profileId,edition:offer.view.edition,
        designId:offer.designId,routers:offer.routers,scope:scope.digest}}});
  }else{
    const proof=await db.managementEvent.findUnique({where:{id:receipt}});
    if(proof?.organizationId!==offer.org||proof.resource!==id||proof.action!=='STORE_ORDER'||
        (proof.evidence as {digest?:string}|null)?.digest!==digest)return null;
  }
  return {offer,scope,digest};
}

export async function recordStoreStock(db:DB,order:Order,profile:hotspotProfile,
  rights:NonNullable<Awaited<ReturnType<typeof storeReceipt>>>,rowIds:string[]){
  const {offer,scope,digest}=rights;
  const {kind,ownerId,primaryRouter,label,snapshot,issuedBy,extra}=scope;
  const batchCode=order.orderNumber;
  if(!primaryRouter||rowIds.length!==order.quantity||profile.id!==order.profileId)throw Error('STORE_SCOPE');
  const {voucherProfileSnapshot}=await import('../services/hotspot.service');
  await db.voucherIssueBatch.create({data:{
    batchCode,fingerprint:digest,total:order.quantity,issued:order.quantity,printDesignId:offer.designId,
    parts:[{number:1,count:rowIds.length,rowIds,issuedAt:new Date().toISOString()}],
    profileSnapshot:JSON.stringify({...JSON.parse(voucherProfileSnapshot(profile)),ownerId,channel:'store',
      orderId:order.id,profileId:profile.id,edition:offer.view.edition,mode:offer.view.mode,
      designId:offer.designId,name:offer.view.name,unit:offer.view.unit}),
  }});
  await db.voucherUsageScope.create({data:{batchCode,kind,ownerId,primaryRouter,label,snapshot,digest:scope.digest,issuedBy}});
  await db.voucherUsageBinding.createMany({data:rowIds.map(voucherId=>({voucherId,batchCode}))});
  if(extra.length)await db.voucherRadiusGrant.createMany({data:rowIds.flatMap(voucherId=>
    extra.map(routerId=>({voucherId,ownerId:primaryRouter,routerId})))});
}
