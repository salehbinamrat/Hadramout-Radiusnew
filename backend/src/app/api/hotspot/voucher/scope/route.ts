import { randomUUID } from 'node:crypto';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { prisma } from '@/server/db/client';
import { ok, badRequest } from '@/lib/api-response';
import { catalogue, previewScope, invalidScope } from '@/server/services/voucher-scope';

export async function GET(){
  const auth=await requirePermission('vouchers.generate');
  if(!auth.authorized)return auth.response;
  const actor=await resolveSessionOperatorScope(auth.session);
  if(actor.isDenied)return badRequest('لا توجد صلاحية.');
  const system=actor.isGlobal && actor.role==='SUPER_ADMIN';
  const owners=system?await prisma.adminUser.findMany({
    where:{isActive:true,role:{notIn:['VIEWER','COLLECTOR','NETWORK_ADMIN']}},
    select:{id:true,name:true,username:true},orderBy:{name:'asc'},
  }):[];
  return ok({routers:await catalogue(prisma,actor),system,owners,role:actor.role});
}
export async function POST(req:Request){
  const auth=await requirePermission('vouchers.generate');
  if(!auth.authorized)return auth.response;
  const actor=await resolveSessionOperatorScope(auth.session);
  const body=await req.json().catch(()=>null);
  try{
    if(body?.action==='assign'){
      // Create-only. A device with existing membership cannot change owners
      // through this route, even if an operator submits a second name.
      if(actor.isDenied||!actor.isGlobal||actor.role!=='SUPER_ADMIN'||body.confirm!==true||
        typeof body.ownerId!=='string'||typeof body.name!=='string'||!body.name.trim()||body.name.length>100||
        !Array.isArray(body.ids)||!body.ids.length||body.ids.length>256||
        body.ids.some((id:unknown)=>typeof id!=='string')||new Set(body.ids).size!==body.ids.length)invalidScope();
      return ok(await prisma.$transaction(async tx=>{
        const owner=await tx.adminUser.findFirst({where:{id:body.ownerId,role:{notIn:['VIEWER','COLLECTOR','NETWORK_ADMIN']},isActive:true},select:{id:true}});
        const devices=await catalogue(tx,actor);
        if(!owner||!body.ids.every((id:string)=>devices.some(r=>r.id===id&&!r.networkId)))invalidScope();
        // Membership changes the identity underlying an unassigned snapshot.
        // Never invalidate an outstanding sale from this create-only operation.
        if(await tx.voucherUsageScope.findFirst({where:{
          primaryRouter:{in:body.ids},ownerId:null,bindings:{some:{}}
        },select:{batchCode:true}}))invalidScope();
        return tx.radiusNetwork.create({data:{id:randomUUID(),name:body.name.trim(),createdBy:actor.userId,
          ownerId:owner.id,members:{create:body.ids.map((routerId:string)=>({routerId,assignedBy:actor.userId}))}},
          select:{id:true,name:true}});
      },{isolationLevel:'Serializable'}));
    }
    return ok(await previewScope(prisma,actor,body));
  }catch{
    return badRequest('تعذّرت مراجعة النطاق. تأكد من الملكية والصلاحيات واختيار كل الوجهات.');
  }
}
