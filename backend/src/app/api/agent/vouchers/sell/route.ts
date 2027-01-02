import {agentRequestToken} from '@/server/auth/agent-portal';
import {fingerprint} from '@/server/owners/authority';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { requireAgentAuth } from '@/server/middleware/agent-auth';
import { registerCashSale, SaleConflict } from '@/server/finance/agent-cash-sale';

const nonce=z.string().regex(/^[0-9a-f]{64}$/);
const delivery=z.object({voucherId:z.string().uuid(),nonce,action:z.enum(['prepare','close'])}).strict();
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const schema = z.object({
  voucherId: z.string().uuid(),
  expectedPrice: z.number().int().positive(),
  nonce:nonce.optional(),
  idempotencyKey: z.string().max(64),
}).strict();

export async function POST(request: Request) {
  const identity=await requireAgentAuth(request);
  if(!identity.authorized)return identity.response;
  const input=await request.json().catch(()=>null);
  const requestPdf=delivery.safeParse(input);
  const auth = await requireAgentAuth(request, requestPdf.success?'print':'sell');
  if (!auth.authorized) return auth.response;
  const token=agentRequestToken(request);
  const sessionId=token?fingerprint(token.token):'';
  if(requestPdf.success){
    if(!sessionId)return NextResponse.json({error:'انتهت الجلسة.'},{status:401,headers});
    const {agentId,sessionVersion}=auth;
    const live=async()=>{
      const current=await requireAgentAuth(request);
      return current.authorized&&current.agentId===agentId&&current.sessionVersion===sessionVersion;
    };
    const blocked=()=>NextResponse.json({error:'انتهت مهلة التسليم أو تغير التفويض أو حالة الكرت.'},{status:403,headers});
    const {workloadGuard}=await import('@/server/runtime/workload-guard');
    const slot=workloadGuard.acquire('voucher_print',agentId);
    if(!slot.acquired)return NextResponse.json({error:slot.messageAr},{status:429,headers});
    try{
      const {deliverCashPdf}=await import('@/server/finance/cash-delivery');
      const {voucherId,nonce,action}=requestPdf.data;
      const bytes=await deliverCashPdf(agentId,voucherId,{nonce,sessionVersion,sessionId},action==='close',live);
      if(!bytes)return NextResponse.json({closed:true},{headers});
      return new Response(new Uint8Array(bytes),{headers:{...headers,
        'Content-Type':'application/pdf','Content-Disposition':'inline; filename="delivery.pdf"',
        'X-Cash-Receipt':'cash-'+voucherId}});
    }catch(error){
      const {HandoffDenied}=await import('@/server/finance/cash-delivery');
      if(error instanceof HandoffDenied)return blocked();
      return NextResponse.json({error:'تعذر تجهيز الملف. أعد المحاولة من الإيصال نفسه.'},{status:409,headers});
    }finally{slot.release?.();}
  }
  const body = schema.safeParse(input);
  if (!body.success || (body.data.nonce && !sessionId) || body.data.idempotencyKey !== 'cash-' + body.data.voucherId) {
    return NextResponse.json({error:'بيانات البيع غير صالحة.'},{status:422});
  }
  try {
    const result = await registerCashSale(prisma, auth.agentId, body.data.voucherId, body.data.expectedPrice,
      body.data.nonce?{nonce:body.data.nonce,sessionVersion:auth.sessionVersion,sessionId}:undefined);
    return NextResponse.json(result, {headers:{'Cache-Control':'private, no-store'}});
  } catch (error) {
    if (error instanceof SaleConflict) return NextResponse.json({error:error.message},{status:error.status});
    return NextResponse.json({error:'تعذر تأكيد البيع. حدّث السجل أو أعد نفس الطلب.'},{status:503});
  }
}
