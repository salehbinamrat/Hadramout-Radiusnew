import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { createBatchPdf } from '@/server/services/voucher-batch-pdf';

export const maxDuration = 300;

export async function POST(request: Request) {
  const auth = await requirePermission('vouchers.view');
  if (!auth.authorized) return auth.response;
  const print=await requirePermission('vouchers.print');
  if(!print.authorized)return print.response;
  const scope = await resolveSessionOperatorScope(auth.session);
  if (scope.isDenied) return Response.json({ error: 'لا تملك صلاحية الطباعة.' }, { status: 403 });
  const slot = workloadGuard.acquire('voucher_print', auth.userId);
  if (!slot.acquired) return Response.json({ error: slot.messageAr }, { status: 429 });
  try {
    const body = await request.json().catch(() => null);
    if(body?.action==='layout'){
      const {profileId,routerId,templateId,quantity,voucherType}=body;
      if(typeof profileId!=='string'||typeof voucherType!=='string'||routerId!==null&&typeof routerId!=='string'||
        !scope.isGlobal&&(!routerId||!scope.allowedRouterIds?.includes(routerId)))return Response.json({error:'نطاق غير مصرح به'},{status:403});
      const {prisma}=await import('@/server/db/client');
      const profile=await prisma.hotspotProfile.findFirst({where:{id:profileId,isActive:true,edition:null}});
      if(!profile)return Response.json({error:'الباقة غير متاحة'},{status:409});
      const {issueLayout}=await import('@/server/services/voucher-issue-layout');
      const {summary}=await issueLayout(prisma,profile,routerId,templateId??null,quantity,voucherType);
      return Response.json({...summary,profile:profile.name,price:profile.sellingPrice},{headers:{'Cache-Control':'private, no-store'}});
    }
    const pdf = await createBatchPdf(scope, body);
    return new Response(new Uint8Array(pdf), { headers: {
      'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline; filename="' + body.batchCode + '.pdf"',
    } });
  } catch (error) {
    const e = error as { code?: string; message?: string };
    const status = e.code === 'CONFLICT' ? 409 : e.code === 'FORBIDDEN' ? 403 : e.code === 'VALIDATION' ? 400 : 500;
    return Response.json({ error: status === 500 ? 'تعذّر تحويل القالب إلى PDF. استخدم الطباعة المجزأة أو اختر صورة أخرى.' : e.message }, { status });
  } finally {
    slot.release?.();
  }
}
