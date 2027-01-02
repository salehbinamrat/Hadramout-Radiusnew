import { distributionAccess, tree } from '@/server/auth/agent-distribution';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { agentStockContext } from '@/server/owners/agent-editions';
import { prisma } from '@/server/db/client';
import { requireAgentAuth } from '@/server/middleware/agent-auth';
import { availableVouchers } from '@/server/services/voucher-availability';
import { agentVoucherQuoteSchema } from '@/features/agents/schemas';

const receipt = z.object({
  organizationId:z.string().optional(),
  agentId: z.string(),
  batchCode: z.string(),
  quote: agentVoucherQuoteSchema,
  voucherIds: z.array(z.string().uuid()).min(1).max(500),
});
const headers = { 'Cache-Control': 'private, no-store' };

// Read-only recovery. Never resubmit a charge to discover its outcome.
export async function GET(request: Request) {
  const auth = await requireAgentAuth(request, 'stock');
  if (!auth.authorized) return auth.response;
  const { agentId } = auth;
  const query = new URL(request.url).searchParams;
  const batch = query.get('batchCode');
  const page = Number(query.get('page') ?? '1');
  if (!Number.isInteger(page) || page < 1 || page > 100000 ||
      (batch !== null && (!batch.startsWith('AGENT-') || !z.string().uuid().safeParse(batch.slice(6)).success))) {
    return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400, headers });
  }
  try {
    const logs = await prisma.activityLog.findMany({
      where: {
        userId: agentId, userRole: 'AGENT', action: 'AGENT_GENERATE_VOUCHER',
        ...(batch ? { id: 'agent_issue_' + batch.slice(6) } : {}),
      },
      select: { id: true, username: true, createdAt: true, metadata: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: batch ? 1 : 21, skip: batch ? 0 : (page - 1) * 20,
    });
    if(!logs.length)return batch
      ? NextResponse.json({error:'الدفعة غير متاحة'},{status:404,headers})
      : NextResponse.json({batches:[],page,hasMore:false},{headers});
    const agent = await prisma.agent.findUniqueOrThrow({where:{id:agentId},include:tree});
    const policy = distributionAccess(agent);
    const {org,where}=await agentStockContext(prisma,agent);
    const batches = [];
    for (const log of logs.slice(0, 20)) {
      const data = receipt.parse(JSON.parse(log.metadata ?? 'null'));
      const { quote, batchCode, voucherIds } = data;
      if (data.agentId !== agentId || quote.agentId !== agentId || batchCode !== 'AGENT-' + quote.id ||
          log.id !== 'agent_issue_' + quote.id || voucherIds.length !== quote.quantity) {
        throw new Error('Invalid receipt');
      }
      if (!policy.active || agent.routerId!==quote.routerId ||
          (policy.profileIds && !policy.profileIds.includes(quote.profileId)) ||
          (/^plan-/i.test(quote.profileId)&&(!org||org!==data.organizationId))) {
        if(!batch) continue;
        return NextResponse.json({error:'راجع صلاحيات الباقة.'},{status:403,headers});
      }
      const summary = {
        batchCode, createdAt: log.createdAt, creatorName: log.username,
        quantity: quote.quantity, profileName: quote.profileName, totalCost: quote.totalCost,
        payment: quote.credit ? 'CREDIT' : 'PREPAID',
        totalCommission: (quote.allocation?.own ?? quote.resellerFee) * quote.quantity,
      };
      if (!batch) {
        batches.push(summary);
        continue;
      }
      const rows = await prisma.hotspotVoucher.findMany({
        where: {
          ...where, batchCode, profileId: quote.profileId,
          id: { in: voucherIds }, status: 'WAITING',
        },
        orderBy: { id: 'asc' },
      });
      const ready = await availableVouchers(prisma, rows);
      return NextResponse.json({
        ...summary, vouchers: ready.map(({ id, code }) => ({ id, code })),
      }, { headers });
    }
    if (batch) return NextResponse.json({ error: 'الدفعة غير متاحة' }, { status: 404, headers });
    return NextResponse.json({ batches, page, hasMore: logs.length > 20 }, { headers });
  } catch {
    return NextResponse.json({ error: 'تعذر التحقق من سجل الإصدار' }, { status: 503, headers });
  }
}

// Separate from GET recovery. A PDF preparation never enters the issue/debit path.
export async function POST(request: Request) {
  const auth=await requireAgentAuth(request,'print');
  if(!auth.authorized)return auth.response;
  const input=z.object({batchCode:z.string().regex(/^AGENT-[0-9a-f-]{36}$/),reprint:z.boolean()})
    .strict().safeParse(await request.json().catch(()=>null));
  if(!input.success)return NextResponse.json({error:'تحقق من مرجع الدفعة.'},{status:400,headers});
  const {batchCode,reprint}=input.data;
  const {agentId,sessionVersion}=auth;
  const {workloadGuard}=await import('@/server/runtime/workload-guard');
  const slot=workloadGuard.acquire('voucher_print',agentId);
  if(!slot.acquired)return NextResponse.json({error:slot.messageAr},{status:429,headers});
  const refused=()=>NextResponse.json({error:'الدفعة غير متاحة لهذا الحساب أو تغيّر تفويض الطباعة.'},{status:403,headers});
  try{
    const {agentBatchAccess}=await import('@/server/owners/agent-editions');
    const proof=await agentBatchAccess(prisma,agentId,sessionVersion,batchCode);
    if(!proof)return refused();
    const {createBatchPdf}=await import('@/server/services/voucher-batch-pdf');
    const bytes=await createBatchPdf(proof.scope,{
      batchCode,profileId:proof.profileId,totalQuantity:proof.total,reprint,
    },async tx=>{
      const latest=await agentBatchAccess(tx,agentId,sessionVersion,batchCode);
      if(!latest||latest.stamp!==proof.stamp)throw Object.assign(new Error(),{code:'FORBIDDEN'});
    },proof.contact);
    const live=await requireAgentAuth(request,'print');
    if(!live.authorized||live.agentId!==agentId||live.sessionVersion!==sessionVersion)return refused();
    const delivery=await agentBatchAccess(prisma,agentId,sessionVersion,batchCode);
    if(!delivery||delivery.stamp!==proof.stamp)return refused();
    return new Response(new Uint8Array(bytes),{headers:{...headers,
      'Content-Type':'application/pdf','X-Content-Type-Options':'nosniff',
      'Content-Disposition':'inline; filename="'+batchCode+'.pdf"'}});
  }catch(error){
    if((error as {code?:string})?.code==='FORBIDDEN')return refused();
    return NextResponse.json({error:'تعذر تجهيز ملف الدفعة. راجع المخزون وأعد تجهيز نفس الدفعة.'},
      {status:409,headers});
  }finally{slot.release?.();}
}
