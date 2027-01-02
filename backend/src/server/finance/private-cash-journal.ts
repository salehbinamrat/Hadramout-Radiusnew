import {z} from 'zod';
import {prisma} from '@/server/db/client';
import {tree} from '@/server/auth/agent-distribution';
import {agentStockContext} from '../owners/agent-editions';
import {deny,enabled,fingerprint,type DB} from '../owners/authority';
import {editionTerms} from '../owners/edition-terms';
import {destinationProof,pinned} from '../owners/plan-access';
import {retryVoucherTransaction} from '../services/voucher-transaction';
import {shareKeys} from './agent-accrual';

const receipt = z.string().regex(/^cash-[a-f0-9-]{36}$/);
const base = {organizationId:z.string().min(1).max(191),receipt};
const mutation = {
  ...base, digest:z.string().regex(/^[a-f0-9]{64}$/),
  // Reference to the signed paper evidence, never its contents or any card code.
  document:z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9-]{5,39}$/),
  confirmed:z.literal(true),
};
const command=z.discriminatedUnion('operation',[
  z.object({...base,operation:z.literal('review')}).strict(),
  z.object({...mutation,operation:z.literal('settle')}).strict(),
  z.object({...mutation,operation:z.literal('refund'),reason:z.enum(['RETURN','ISSUE_ERROR'])}).strict(),
]);

// Single seller, prepaid wallet, fully documented cash receipt. The seller has
// already retained the commission in cash. Acknowledging it is not a payout.
export async function privateCashJournal(actor:string,request:unknown) {
  const c=command.parse(request);
  const org=c.organizationId, id=c.receipt.slice(5);
  const refundId='return-'+id;
  const settledId='retained-'+id;
  return retryVoucherTransaction(()=>prisma.$transaction(async tx=>{
    enabled();
    if(process.env.TENANT_CASH_REVIEW_ENABLED!=='true')deny();
    const admin=await tx.adminUser.findFirst({where:{id:actor,role:'SUPER_ADMIN',isActive:true},select:{id:true}});
    const owner=await tx.managementOrganization.findFirst({where:{id:org,active:true},select:{id:true}});
    if(admin?.id!==actor||owner?.id!==org)deny();
    const sale=await tx.activityLog.findUnique({where:{id:c.receipt}});
    if(sale?.id!==c.receipt||sale.action!=='AGENT_CASH_SALE'||!sale.userId)deny();
    const agentId=sale.userId;
    await tx.$queryRaw`SELECT id FROM agents WHERE id=${agentId} FOR UPDATE`;
    const agent=await tx.agent.findUniqueOrThrow({where:{id:agentId},include:tree});
    const access=await agentStockContext(tx,agent);
    if(access.org!==org||agent.id!==agentId)deny();
    const v=await tx.hotspotVoucher.findFirst({where:{AND:[access.where,{id}]},
      include:{usageBinding:{include:{snapshot:true}},profile:{include:{edition:{include:{destinations:destinationProof,resource:true}}}}}});
    const ed=v?.profile.edition, usage=v?.usageBinding?.snapshot;
    if(!v||v.id!==id||!ed||!v.batchCode?.startsWith('AGENT-')||!v.routerId||v.agentId!==agentId||
       usage?.ownerId!==org||usage.batchCode!==v.batchCode||usage.primaryRouter!==v.routerId||usage.issuedBy!==agentId||
       ed.resource.organizationId!==org||ed.resource.proof!==v.profile.createdAt.toISOString()||
       !pinned(ed.destinations,org)||!ed.destinations.some(d=>d.routerId===v.routerId)||
       !v.soldAt||v.orderId||v.fundingSource!=='WALLET'||v.settlementPoint!=='ISSUE'||!v.settledAt)deny();
    const terms=(await editionTerms(tx,org,[v.profileId])).get(v.profileId);
    if(!terms?.agentIds.includes(agentId))deny();
    const price=v.snapshotSellingPrice,fee=v.snapshotResellerFee,net=v.snapshotCostPrice;
    if(price==null||fee==null||net==null||fee<=0||net<=0||net+fee!==price)deny();
    const info=JSON.parse(sale.metadata??'{}');
    const issued=await tx.activityLog.findUniqueOrThrow({where:{id:'agent_issue_'+v.batchCode.slice(6)}});
    const evidence=JSON.parse(issued.metadata??'{}');
    if(issued.action!=='AGENT_GENERATE_VOUCHER'||issued.userId!==agentId||evidence.organizationId!==org||
       evidence.planEdition!==ed.edition||evidence.batchCode!==v.batchCode||evidence.quote?.profileId!==v.profileId||
       evidence.quote.routerId!==v.routerId||evidence.quote.credit||evidence.quote.costPrice!==net||
       !Array.isArray(evidence.voucherIds)||!evidence.voucherIds.includes(id)||info.batchCode!==v.batchCode||
       info.routerId!==v.routerId||info.price!==price||info.fee!==fee||info.voucherIds?.[0]!==id)deny();
    const shares=await tx.agentSale.findMany({where:{id:{in:shareKeys(id)}}});
    const share=shares[0];
    if(shares.length!==1||share.id!=='sale_'+id||share.agentId!==agentId||share.voucherCode!==v.code||share.amount!==fee)deny();
    const original=await tx.transaction.findMany({where:{reference:c.receipt}});
    if(original.length!==2||!original.some(t=>t.id===c.receipt+'-INCOME'&&t.amount===price&&t.type==='INCOME')||
        !original.some(t=>t.id===c.receipt+'-EXPENSE'&&t.amount===fee&&t.type==='EXPENSE'))deny();
    const settled=await tx.managementEvent.findUnique({where:{id:settledId}});
    const reversed=await tx.managementEvent.findUnique({where:{id:refundId}});
    const same=(row:typeof settled,action:string)=>!row||
      (row.organizationId===org&&row.resource===id&&row.action===action);
    if(!same(settled,'AGENT_OFFSET')||!same(reversed,'AGENT_REFUND'))deny();
    if(settled?share.paymentStatus!=='PAID'||share.paidAmount!==fee||share.paymentMethod!=='CASH_OFFSET':
      share.paymentStatus!=='UNPAID'||share.paidAmount!==0)deny();
    if(reversed){
      const offsets=await tx.transaction.findMany({where:{reference:refundId}});
      if(!settled||!v.cancelledAt||offsets.length!==2||
        !offsets.some(t=>t.id===refundId+'-EXPENSE'&&t.type==='EXPENSE'&&t.amount===price)||
        !offsets.some(t=>t.id===refundId+'-INCOME'&&t.type==='INCOME'&&t.amount===fee))deny();
    }else if(v.cancelledAt)deny();
    const digest=fingerprint(JSON.stringify([actor,org,id,v.batchCode,v.profileId,v.updatedAt,price,net,fee,terms.cost,!!settled,!!reversed]));
    const details={receipt:c.receipt,batch:v.batchCode,agent:agent.name,agentId,routerId:v.routerId,profileId:v.profileId,
      plan:ed.title,edition:ed.edition,price,fee,net,cost:terms.cost};
    const canReturn=!!settled&&!reversed&&v.status==='SOLD'&&!v.firstLoginAt&&!v.lastUsedBy&&!!v.pausedAt&&
      !v.pauseFreeze&&v.disconnectState==='idle'&&!v.pauseLeaseUntil;
    if(c.operation==='review'){
      return {...details,digest,settled:!!settled,refunded:!!reversed,canReturn,
        ledgerNet:reversed?0:net,unitMargin:terms.cost===null||reversed?null:net-terms.cost};
    }
    const isReturn=c.operation==='refund';
    const eventId=isReturn?refundId:settledId;
    const signature=fingerprint(JSON.stringify([actor,c]));
    const prior=isReturn?reversed:settled;
    if(prior){
      if(prior.actorId!==actor||(prior.evidence as {signature:string}).signature!==signature)deny();
      return {eventId,replayed:true};
    }
    if(c.digest!==digest)deny();
    const now=new Date();
    const documentKey=fingerprint(JSON.stringify([org,c.operation,c.document]));
    // A supporting document cannot authorize another voucher. Both event keys
    // roll back together with all balance, commission and ledger mutations.
    await tx.managementEvent.create({data:{id:'document:'+documentKey,resource:id,actorId:actor,organizationId:org,
      action:'AGENT_DOCUMENT',evidence:{eventId}}});
    if(!isReturn){
      const claim=await tx.agentSale.updateMany({where:{id:share.id,paidAmount:0,paymentStatus:'UNPAID'},
        data:{paymentStatus:'PAID',paidAmount:fee,paymentDate:now,paymentMethod:'CASH_OFFSET'}});
      if(claim.count!==1)deny();
    }else{
      if(!canReturn||agent.balance>2147483647-net)deny();
      await unusedAndBlocked(tx,id,v.code,v.pauseCheckId);
      const claimed=await tx.hotspotVoucher.updateMany({where:{id,updatedAt:v.updatedAt,pausedAt:v.pausedAt,
        cancelledAt:null,firstLoginAt:null,retiredAt:null,pauseRevision:v.pauseRevision},
        data:{cancelledAt:now,pauseRevision:{increment:1}}});
      if(claimed.count!==1)deny();
      const returned=await tx.agent.updateMany({where:{id:agentId,routerId:v.routerId,balance:agent.balance},
        data:{balance:{increment:net}}});
      if(returned.count!==1)deny();
      // Preserve both original entries and the paid share. The two new
      // entries are dated at return, independently of the old sales period.
      for(const [type,categoryId,name,amount] of [
        ['EXPENSE','cat-expense-voucher-refund','مردودات بيع الكروت النقدية',price],
        ['INCOME','cat-income-fee-return','استعادة عمولات الكروت المرتجعة',fee],
      ] as const){
        const category=await tx.transactionCategory.upsert({where:{id:categoryId},create:{id:categoryId,name,type},update:{}});
        if(!category.isActive||category.name!==name||category.type!==type)deny();
        await tx.transaction.create({data:{id:eventId+'-'+type,reference:eventId,categoryId,type,amount,
          description:name,date:now,createdBy:actor}});
      }
    }
    await tx.managementEvent.create({data:{id:eventId,organizationId:org,actorId:actor,resource:id,
      action:isReturn?'AGENT_REFUND':'AGENT_OFFSET',evidence:{...details,documentKey,signature,
        reason:c.operation==='refund'?c.reason:'CASH_OFFSET',walletCredit:isReturn?net:0}}});
    return {eventId,replayed:false};
  },{isolationLevel:'Serializable',timeout:10000}));
}

async function unusedAndBlocked(tx:DB,id:string,code:string,checkId:number|null){
  const checks=await tx.radcheck.findMany({where:{username:code,attribute:'Auth-Type'},take:2});
  if(checks.length!==1||checks[0].id!==checkId||checks[0].value!=='Reject'||checks[0].op!==':='||
    checks[0].nas_identifier!==null||checks[0].username!==code||
    await tx.radacct.count({where:{username:code}})||await tx.radacctArchive.count({where:{username:code}})||
    await tx.radacctUsageArchive.count({where:{username:code}})||
    await tx.radiusAttempt.count({where:{voucherId:id,outcome:{in:['PENDING','ACCEPT']}}}))deny();
}
