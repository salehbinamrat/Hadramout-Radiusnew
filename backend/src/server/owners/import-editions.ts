import type {OperatorScope} from '../auth/tenant-scope';
import {catalogue} from '../services/voucher-scope';
import type {DB} from './authority';
import {editionTerms,selectedArtwork} from './edition-terms';
import {destinationProof,pinned,plansEnabled,publication} from './plan-access';

export const privateImportEnabled=()=>plansEnabled()&&process.env.TENANT_IMPORT_ENABLED==='true';

// This channel is restricted to the existing global stock importer. A price
// match, an enabled technical profile, or a chosen router is not a grant.
export async function importEditions(db:DB,scope:OperatorScope,routerId:string,profileId?:string){
  if(!privateImportEnabled()||scope.isDenied||!scope.isGlobal||scope.role!=='SUPER_ADMIN'||!routerId)return [];
  const root=await db.adminUser.findFirst({where:{id:scope.userId,isActive:true,role:'SUPER_ADMIN'},select:{id:true}});
  if(root?.id!==scope.userId)return [];
  const sites=await catalogue(db,{...scope,isGlobal:false,allowedRouterIds:[routerId]});
  const site=sites.find(s=>s.id===routerId&&s.linked);
  if(!site?.ownerId)return [];
  const org=site.ownerId;
  const rows=await db.planEdition.findMany({
    where:{profileId,status:'PUBLISHED',resource:{organizationId:org},destinations:{some:{routerId}}},
    include:{resource:true,destinations:destinationProof,profile:{select:{createdAt:true}}},
    orderBy:[{title:'asc'},{edition:'desc'}],
  });
  const terms=await editionTerms(db,org,rows.map(e=>e.profileId));
  return rows.flatMap(e=>{
    const t=terms.get(e.profileId);
    if(!t?.allowImport||!e.designId||!pinned(e.destinations,org)||publication(e)!=='PUBLISHED'||
        e.resource.proof!==e.profile.createdAt.toISOString()||(profileId&&profileId!==e.profileId))return [];
    const point=t.points.some(p=>p.routerId===routerId)?routerId:undefined;
    const designId=selectedArtwork(e.designId,t,point,[routerId]);
    return [{id:e.profileId,name:e.title,edition:e.edition,revision:e.revision,mode:t.mode,unit:t.unit,
      ownerId:org,owner:site.owner,designId}];
  });
}
