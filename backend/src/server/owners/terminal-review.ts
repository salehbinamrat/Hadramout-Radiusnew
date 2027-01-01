import { z } from 'zod';
import { audit, deny, fingerprint, id, type DB } from './authority';

// This is deliberately distinct from a manager's independent terminal removal.
// The root reviews all local profile links, including shared provider accounts.
export const detachRequest = z.object({
  action:z.literal('detachTerminal'), organizationId:id, terminalId:id,
  digest:z.string().regex(/^[0-9a-f]{64}$/), reason:z.string().trim().min(5).max(191), confirm:z.literal(true),
}).strict();

export const terminalReview = {
  id:true, name:true, routerId:true, createdAt:true, updatedAt:true, linkVersion:true,
  profiles:{select:{id:true,accountId:true,updatedAt:true,tenant:true}, orderBy:{id:'asc'}},
} as const;

export async function detachTerminal(db:DB, actor:string, x:z.infer<typeof detachRequest>) {
  const terminal=await db.starlinkTerminal.findUniqueOrThrow({where:{id:x.terminalId}, select:terminalReview});
  const key={kind_resourceId:{kind:'terminal',resourceId:x.terminalId}};
  const binding=await db.managementResource.findUniqueOrThrow({where:key});
  const routerId=terminal.routerId;
  if(!routerId || terminal.id!==x.terminalId || !terminal.profiles.length ||
      fingerprint(JSON.stringify(terminal))!==x.digest || binding.routerId!==routerId ||
      binding.organizationId!==x.organizationId ||
      binding.proof!==terminal.linkVersion+'@'+terminal.createdAt.toISOString() ||
      !(await db.radiusMember.findFirst({where:{routerId,network:{organizationId:x.organizationId}}}))) deny();

  const ids=terminal.profiles.map(p=>p.id);
  // Invalidate an in-flight task's version and lease before unlinking. Its
  // completion transaction requires the original RUNNING task and profile lease.
  // Never cancel an entire account, batch or other terminal's sync by accountId.
  const cancelled=await db.starlinkTask.updateMany({
    where:{profileId:{in:ids},state:{in:['RUNNING','PENDING']}},
    data:{state:'CANCELLED',version:new Date()},
  });
  const unlinked=await db.starlinkProfile.updateMany({
    where:{id:{in:ids},terminalId:terminal.id},
    data:{terminalId:null,syncLease:null},
  });
  if(unlinked.count!==ids.length) deny();
  const moved=await db.starlinkTerminal.updateMany({
    where:{id:terminal.id,routerId,updatedAt:terminal.updatedAt,linkVersion:terminal.linkVersion,profiles:{none:{}}},
    data:{routerId:null,areaId:null,wanPort:null,endpointKey:null,linkVersion:{increment:1},
      updatedAt:new Date(Math.max(Date.now(),+terminal.updatedAt+1))},
  });
  if(moved.count!==1) deny();
  await db.managementResource.delete({where:key});
  await audit(db,actor,'TERMINAL_REVIEWED_DETACH',x.organizationId,null,terminal.id,{
    routerId,profiles:ids,revision:terminal.linkVersion,cancelled:cancelled.count,reason:x.reason,
  });
  return {removed:true,cancelled:cancelled.count,unlinked:ids.length};
}
