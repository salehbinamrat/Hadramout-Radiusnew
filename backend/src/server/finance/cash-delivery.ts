import { Prisma } from '@prisma/client';
import { distributionAccess, tree } from '@/server/auth/agent-distribution';
import { prisma } from '@/server/db/client';
import { fingerprint, type DB } from '@/server/owners/authority';
import { agentBatchAccess, agentChannel } from '@/server/owners/agent-editions';
import { hasUsage } from '@/server/services/voucher-evidence';
import { outputEvidence } from '@/server/services/voucher-output';
import { retryVoucherTransaction } from '@/server/services/voucher-transaction';

// A terminal cash receipt cannot be upgraded to a delivery receipt. The
// requesting app keeps the random challenge in memory only until handoff.
export type CashHandoff = { nonce: string; sessionVersion: number; sessionId:string };
export const handoffEnabled = () => agentChannel() &&
  process.env.TENANT_CASH_DELIVERY_ENABLED === 'true' && process.env.VOUCHER_PDF_ENABLED !== 'false';
export const handoffDigest = (agentId:string, id:string, h:CashHandoff) =>
  fingerprint(JSON.stringify(['cash-pdf',agentId,id,h.sessionVersion,h.sessionId,h.nonce]));

export class HandoffDenied extends Error {}
function deny(): never { throw new HandoffDenied(); }

export async function firstDelivery(db:DB,agentId:string,sessionVersion:number,batchCode:string) {
  if (!handoffEnabled()) deny();
  const proof=await agentBatchAccess(db,agentId,sessionVersion,batchCode);
  if (!proof || proof.total!==1) deny();
  const agent=await db.agent.findUniqueOrThrow({where:{id:agentId},include:tree});
  if (!distributionAccess(agent).canSell) deny();
  return proof;
}

async function read(db:DB, agentId:string,id:string, h:CashHandoff) {
  const receipt=await db.activityLog.findUnique({where:{id:'cash-'+id}});
  if (!receipt || receipt.userId!==agentId || receipt.action!=='AGENT_CASH_SALE') deny();
  const age=Date.now()-receipt.createdAt.getTime();
  const info=JSON.parse(receipt.metadata??'{}');
  if (age<0 || age>=300000 || info.handoff!==handoffDigest(agentId,id,h) ||
      info.voucherIds?.[0]!==id || typeof info.batchCode!=='string' ||
      await db.activityLog.findUnique({where:{id:'handoff-'+id}})) deny();
  const batchCode:string=info.batchCode;
  const proof=await firstDelivery(db,agentId,h.sessionVersion,batchCode);
  const batch=await db.voucherIssueBatch.findUniqueOrThrow({where:{batchCode}});
  const v=await db.hotspotVoucher.findUniqueOrThrow({where:{id},include:{usageBinding:{include:{snapshot:true}}}});
  if (v.id!==id || v.agentId!==agentId || v.batchCode!==batchCode || v.profileId!==proof.profileId ||
      v.routerId!==info.routerId || v.snapshotSellingPrice!==info.price || v.status!=='SOLD' ||
      v.soldAt?.getTime()!==receipt.createdAt.getTime() || v.cancelledAt || v.retiredAt || v.pausedAt ||
      v.firstLoginAt || v.lastUsedBy || v.orderId || v.agentPrintCount || !batch.printDesignId ||
      (v.expiresAt && v.expiresAt<=new Date()) ||
      await db.radiusAttempt.findFirst({where:{voucherId:id,outcome:{in:['ACCEPT','PENDING']}}})) deny();
  const [row]=await db.$queryRaw<{id:string}[]>(Prisma.sql`
    SELECT v.id FROM hotspot_vouchers v WHERE v.id=${id} AND NOT ${hasUsage}
    AND NOT EXISTS (SELECT 1 FROM radcheck WHERE username=v.code AND attribute='Auth-Type' AND value='Reject')`);
  if (row?.id!==id) deny();
  const delivery=await db.activityLog.findUnique({where:{id:'prepared-'+id}});
  if (batch.printCount!==(delivery?1:0) ||
      (delivery && (delivery.action!=='AGENT_FIRST_PDF'||delivery.userId!==agentId))) deny();
  const stamp=fingerprint(JSON.stringify([proof.stamp,receipt.id,v.updatedAt,v.usageBinding?.snapshot.label,batch.profileSnapshot]));
  return {v,proof,batchCode,stamp,designId:batch.printDesignId,prepared:!!delivery};
}

export async function deliverCashPdf(agentId:string,id:string,h:CashHandoff,close:boolean,live:()=>Promise<boolean>) {
  const current=await read(prisma,agentId,id,h);
  const {batchCode,v,designId,proof}=current;
  const prepare=async()=>{
    const {renderCardPdf}=await import('@/server/services/voucher-batch-pdf');
    const template=await prisma.voucherPrintDesign.findUniqueOrThrow({where:{id:designId}});
    const {fields,serial,pointName,position}=(await outputEvidence([v]))(v);
    if(!fields||position!==1||!pointName)deny();
    const {bytes}=await renderCardPdf([{voucher:v,template,serial,common:{
      ...fields,network:pointName,agentContact:proof.contact,usageScope:v.usageBinding?.snapshot.label,
    }}],'a4');
    return bytes;
  };
  // No PDF generation or external I/O under the sale or delivery lock.
  const bytes=close?null:await prepare();
  if (!await live()) deny();
  await retryVoucherTransaction(()=>prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM agents WHERE id = ${agentId} FOR UPDATE`;
    const previous=await read(tx,agentId,id,h);
    if(previous.stamp!==current.stamp)deny();
    // Closing is permitted even after a failed preparation.
    if(!close&&previous.prepared)return;
    if(!close){
      const claimed=await tx.voucherIssueBatch.updateMany({
        where:{batchCode,printDesignId:designId,total:1,issued:1,printCount:0},
        data:{printCount:1,lastPdfAt:new Date()},
      });
      if(claimed.count!==1)deny();
    }
    await tx.activityLog.create({data:{
      id:(close?'handoff-':'prepared-')+id,userId:agentId,userRole:'AGENT',username:proof.scope.username,
      module:'voucher',action:close?'AGENT_HANDOFF_CLOSED':'AGENT_FIRST_PDF',
      description:close?'إغلاق نافذة تسليم الإيصال':'تجهيز ملف التسليم الأول',
      metadata:JSON.stringify({receipt:'cash-'+id,batchCode,designId,totalQuantity:1}),
    }});
  },{isolationLevel:'Serializable'}));
  if (!close && (!await live() || (await read(prisma,agentId,id,h)).stamp!==current.stamp))deny();
  return bytes;
}
