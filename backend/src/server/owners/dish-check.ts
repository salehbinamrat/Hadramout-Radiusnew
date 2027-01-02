import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { readStarlinkDiagnostics, starlinkReadiness } from '@/lib/network/starlink-diagnostics';
import { current, accept, bindingKey, requireLinked } from '../services/starlink-links';
import { acquireCronLock, releaseCronLock } from '../services/cron-lock.service';
import { authority, audit, deny, id, scoped, type Credential, type DB } from './authority';

const pending = new Set<string>();
export const checkDish = z.object({
  kind:z.literal('checkTerminal'), id, revision:z.number().int().positive(),
  updatedAt:z.string().datetime(), confirm:z.literal(true),
}).strict();

// The manager can request a read of a fully bound dish only. No endpoint,
// customer account, credentials or provider operation is accepted or returned.
export async function checkTerminal(credentials:Credential, request:z.infer<typeof checkDish>,
  read:typeof readStarlinkDiagnostics=readStarlinkDiagnostics) {
  const verify=async (db:DB)=>{
    const ctx=await authority(db,credentials,true);
    const {organizationId}=ctx.member;
    const binding=await db.managementResource.findUnique({
      where:{kind_resourceId:{kind:'terminal',resourceId:request.id}},
    });
    if(!binding?.routerId || binding.organizationId!==organizationId || binding.resourceId!==request.id) deny();
    const ids=[binding.routerId];
    scoped(ctx,'starlink.view',ids);
    scoped(ctx,'starlink.monitor',ids);
    const scope=scoped(ctx,'starlink.testConnection',ids);
    const terminal=await current(scope,request.id,new Date(request.updatedAt),db);
    if(binding.routerId!==terminal.routerId || terminal.linkVersion!==request.revision ||
       binding.proof!==terminal.linkVersion+'@'+terminal.createdAt.toISOString()) deny();
    requireLinked(terminal);
    const config=starlinkReadiness();
    if(['conflict','invalid','too-large'].includes(config.configuration.state)) deny();
    const destination=config.binding(terminal.endpointKey);
    if(!destination.host || !destination.expected) deny();
    return {ctx,scope,terminal,destination};
  };
  const start=await prisma.$transaction(async tx=>{
    const verified=await verify(tx);
    const {ctx,terminal}=verified;
    await audit(tx,ctx.member.userId,'DISH_CHECK_REQUEST',ctx.member.organizationId,ctx.member,
      terminal.id,{routerId:terminal.routerId,revision:terminal.linkVersion});
    return verified;
  },{isolationLevel:'Serializable'});
  const {terminal,scope,destination}=start;
  const key=bindingKey(terminal,destination);
  // Serialize reads for this bound terminal across worker processes.
  const lease='dish-read:'+key.slice(0,48);
  if(pending.has(lease) || pending.size >= 4) return {diagnostic:'busy'};
  pending.add(lease);
  let owner:string|null=null;
  try {
    owner=await acquireCronLock(lease,30_000);
    if(!owner) return {diagnostic:'busy'};
    const live=await prisma.$transaction(verify,{isolationLevel:'Serializable'});
    if(bindingKey(live.terminal,live.destination)!==key || live.scope.userId!==scope.userId) deny();
    const result=await read(destination.host!,destination.expected);
    const diagnostics=result.state==='diagnostics-verified' && result.diagnostics.id===destination.expected
      ? result.diagnostics : undefined;
    const diagnostic=diagnostics?'verified':'unconfirmed';
    await accept(scope,terminal,destination,diagnostics,async tx=>{
      const after=await verify(tx);
      if(after.scope.userId!==scope.userId || bindingKey(after.terminal,after.destination)!==key) deny();
      const held=await tx.cronLock.findUnique({where:{jobKey:lease}});
      if(!held || held.ownerToken!==owner || held.expiresAt<=new Date()) deny();
      await audit(tx,scope.userId,'DISH_CHECK_RESULT',after.ctx.member.organizationId,after.ctx.member,
        terminal.id,{diagnostic,revision:terminal.linkVersion});
    });
    return {diagnostic};
  } finally {
    pending.delete(lease);
    if(owner) await releaseCronLock(lease,owner);
  }
}
