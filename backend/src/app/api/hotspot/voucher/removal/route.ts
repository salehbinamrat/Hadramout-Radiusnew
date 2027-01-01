import { logError } from '@/server/logger';
import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { prisma } from '@/server/db/client';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { voucherRemoval } from '@/server/services/voucher-removal';

export async function POST(request: Request) {
  const auth = await requirePermission('vouchers.delete');
  if (!auth.authorized) return auth.response;
  const operatorScope = await resolveSessionOperatorScope(auth.session);
  if (!operatorScope.isGlobal || operatorScope.role !== 'SUPER_ADMIN' || operatorScope.isDenied) return NextResponse.json({ error: 'لا تملك صلاحية حذف الكروت.' }, { status: 403 });
  const requestBody = await request.json().catch(() => null);
  const lease = workloadGuard.acquire('voucher_bulk', operatorScope.userId);
  if (!lease.acquired) return NextResponse.json({ error: lease.messageAr }, {
    status: 429, headers: { 'Retry-After': String(lease.retryAfterSeconds ?? 5) },
  });
  try {
    if(requestBody?.action==='queue' || requestBody?.action==='retryDisconnect') {
      const {retirementDashboard}=await import('@/server/services/retirement-queue');
      const queue=await retirementDashboard(operatorScope,requestBody.action==='queue'?undefined:requestBody.task??null);
      return NextResponse.json(queue,{headers:{'Cache-Control':'private, no-store'}});
    }
    const result = await voucherRemoval(prisma, {admin:operatorScope}, requestBody);
    return NextResponse.json({ success: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const err = error as { code?: string; message?: string };
    if (err.code === 'VALIDATION') return NextResponse.json({ error: err.message }, { status: 400 });
    if (err.code === 'FORBIDDEN') return NextResponse.json({ error: err.message }, { status: 403 });
    if (err.code === 'CONFLICT' || err.code === 'P2034') {
      return NextResponse.json({ error: 'تغيّر النطاق أو تعذّر تأكيد الكروت. راجع القائمة ثم أعد المعاينة.' }, { status: 409 });
    }
    logError('Voucher removal failed', err.code);
    return NextResponse.json({ error: 'تعذّر إكمال إزالة الكروت. راجع القائمة قبل إعادة المحاولة.' }, { status: 500 });
  } finally {
    lease.release?.();
  }
}
