import {z} from 'zod';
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
    const assignments=e.destinations.map(d=>({id:d.routerId,networkId:d.networkId,assignedAt:d.assignedAt.toISOString()}))
      .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    return [{org,routers,view,designId:e.designId,assignments,profileBorn:e.resource.proof}];
  });
}

type Order=Pick<voucherOrder,'id'|'orderNumber'|'profileId'|'quantity'|'totalAmount'|'snapshotSellingPrice'>;
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const legacy=z.object({
  digest:hash,profileId:z.string(),edition:z.number().int(),designId:z.string(),
  routers:z.array(z.string()).min(1).max(256),scope:hash,
}).strict();
const current=legacy.extend({
  version:z.literal(2),currency:z.literal('YER'),
  display:z.object({title:z.string(),label:z.string(),snapshot:z.array(z.object({
    id:z.string(),name:z.string(),networkId:z.string(),network:z.string(),
  }).strict()).min(1).max(256)}).strict(),displayProof:hash,
}).strict();
const evidence=z.union([current,legacy]);

// Store the historic presentation separately. Never use a mutable display
// name, catalogue ordering or publication interval as a payment condition.
const displayProof=(digest:string,scope:string,display:{
  title:string;label:string;snapshot:{id:string;name:string;networkId:string|null;network:string|null}[];
})=>fingerprint(JSON.stringify([digest,scope,display.title,display.label,
  display.snapshot.map(s=>[s.id,s.name,s.networkId,s.network])]));

export async function storeReceipt(db:DB,order:Order,phase:'create'|'payment'|'settlement'|'delivery'){
  const accepted=phase==='settlement'||phase==='delivery';
  const offer=(await storeEditions(db,order.profileId,accepted))[0];
  if(!offer||offer.view.sellingPrice!==order.snapshotSellingPrice||!Number.isSafeInteger(order.totalAmount)||
      !Number.isSafeInteger(order.quantity)||order.quantity<1||offer.view.sellingPrice*order.quantity!==order.totalAmount) return null;
  const scope=await previewScope(db,actor(offer.routers),{kind:'routers',ids:offer.routers,ownerId:offer.org});
  const {id,orderNumber,profileId,quantity,totalAmount}=order;
  const {view,designId,org,routers,assignments,profileBorn}=offer;
  const {edition,mode,sellingPrice,speed,usageQuota,unit,usageDuration,validityValue,validityUnit}=view;
  const destinations=new Map(assignments.map(d=>[d.id,d.networkId]));
  if(scope.snapshot.some(s=>!s.networkId||!s.network||destinations.get(s.id)!==s.networkId))return null;
  const digest=fingerprint(JSON.stringify(['STORE_ORDER',2,org,id,orderNumber,profileId,profileBorn,edition,
    designId,mode,'YER',sellingPrice,quantity,totalAmount,speed,usageQuota,unit,usageDuration,
    validityValue,validityUnit,scope.primaryRouter,assignments.map(d=>[d.id,d.networkId,d.assignedAt])]));
  const receipt='store:'+id;
  if(phase==='create'){
    const display={title:view.name,label:scope.label,snapshot:scope.snapshot};
    await db.managementEvent.create({data:{id:receipt,actorId:'store',organizationId:org,
      action:'STORE_ORDER',resource:id,evidence:{version:2,currency:'YER',digest,profileId,edition,designId,
        routers,scope:scope.digest,display,displayProof:displayProof(digest,scope.digest,display)}}});
    return {offer,scope,digest};
  }
  const proof=await db.managementEvent.findUnique({where:{id:receipt}});
  if(proof?.actorId!=='store'||proof.organizationId!==org||proof.resource!==id||proof.action!=='STORE_ORDER')return null;
  const saved=evidence.safeParse(proof.evidence).data;
  if(!saved||saved.profileId!==profileId||saved.edition!==edition||saved.designId!==designId||
      JSON.stringify(saved.routers)!==JSON.stringify(routers))return null;
  if('version' in saved){
    const {display}=saved;
    if(saved.digest!==digest||saved.displayProof!==displayProof(digest,saved.scope,display)||
      display.snapshot.length!==routers.length||
      display.snapshot.some((s,i)=>s.id!==scope.snapshot[i].id||s.networkId!==scope.snapshot[i].networkId))return null;
    return {offer:{...offer,view:{...view,name:display.title,destinations:display.snapshot.map(s=>s.name)}},
      scope:{...scope,label:display.label,snapshot:display.snapshot,digest:saved.scope},digest};
  }
  // V1 persisted only the scope hash and ordered router IDs. Verify its exact
  // original digest. If presentation changed, require assignments predating
  // that receipt in the same pinned edition. Never invent historic labels.
  const old=fingerprint(JSON.stringify([id,orderNumber,profileId,quantity,totalAmount,edition,designId,mode,saved.scope]));
  if(old!==saved.digest)return null;
  if(scope.digest===saved.scope)return {offer,scope,digest:old};
  if(!Number.isFinite(+proof.createdAt)||+new Date(profileBorn)>+proof.createdAt||
      assignments.some(d=>+new Date(d.assignedAt)>+proof.createdAt))return null;
  return {offer:{...offer,view:{...view,destinations:[]}},
    scope:{...scope,label:'إيصال سابق · أسماء الوجهات وقت الشراء غير موثقة',
      snapshot:scope.snapshot.map(s=>({...s,name:'غير موثق',network:null})),digest:saved.scope},digest:old};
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
