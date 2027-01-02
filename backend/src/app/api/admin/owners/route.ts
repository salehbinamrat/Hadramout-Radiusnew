import { checkAuth } from '@/server/middleware/api-auth';
import { administer, directory } from '@/server/owners/directory';
import { NextResponse } from 'next/server';

async function serve(request?: Request) {
  const auth = await checkAuth();
  if (!auth.authorized) return auth.response;
  if (auth.session.user.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
  try {
    if (request && !request.headers.get('content-type')?.startsWith('application/json')) throw Error();
    const input = request ? await request.json() : null;
    if (input?.action === 'cashJournal') {
      const {privateCashJournal}=await import('@/server/finance/private-cash-journal');
      const result=await privateCashJournal(auth.userId,input.data);
      return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
    }
    if(input?.action==='plans'&&input.data?.op==='preview_pdf')
      return await (await import('@/server/owners/plan-preview')).previewEdition({root:auth.userId,organizationId:input.organizationId},input.data);
    const result = input?.action === 'plans'
      ? await (await import('@/server/owners/plans')).managePlans({root:auth.userId,organizationId:input.organizationId},input.data)
      : request ? await administer(auth.userId, input) : await directory(auth.userId);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json(
      { error: 'تعذر تنفيذ الطلب. راجع النطاق والإصدار والتفويض وتفعيل الخدمة.' },
      { status: 409 },
    );
  }
}
export function GET() {
  return serve();
}
export function POST(req: Request) {
  return serve(req);
}
