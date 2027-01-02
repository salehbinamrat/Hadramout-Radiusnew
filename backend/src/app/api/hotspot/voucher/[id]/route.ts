import { NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope'
import { intersectRouterScope } from '@/server/auth/tenant-scope'
import { prisma } from '@/server/db/client'
import { POST as sendVouchers } from '../send-whatsapp/route'
import { ArchiveReviewRequired } from '@/server/services/radius/radacct-retention'
import { readVoucherBalance } from '@/server/services/radius/voucher-balance'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  const auth = await requirePermission('vouchers.view')
  if (!auth.authorized) return auth.response
  const grant = await requirePermission('vouchers.balance.view')
  if (!grant.authorized) return grant.response
  if (auth.userId !== grant.userId) return NextResponse.json({ error: 'تغيّر الحساب' }, { status: 403, headers })
  try {
    const operatorScope = await resolveSessionOperatorScope(auth.session)
    if (operatorScope.isDenied || !intersectRouterScope(operatorScope).allowed)
      return NextResponse.json({ error: 'لا تملك صلاحية عرض الكروت.' }, { status: 403, headers })
    const { id } = await params
    if (!id || id.length > 191 || !/^[a-zA-Z0-9_-]+$/.test(id))
      return NextResponse.json({ error: 'معرّف الكرت غير صالح.' }, { status: 400, headers })
    const balance = await readVoucherBalance(prisma, operatorScope, id)
    if (!balance)
      return NextResponse.json({ error: 'تعذّر العثور على الكرت ضمن شبكاتك.' }, { status: 404, headers })
    return NextResponse.json({ balance }, { headers })
  } catch (err) {
    if (err instanceof ArchiveReviewRequired)
      return NextResponse.json({error:'بيانات المحاسبة المؤرشفة غير مكتملة أو متعارضة. يلزم مراجعتها.'}, {status:409, headers})
    return NextResponse.json({ error: 'تعذّر التحقق من رصيد الكرت.' }, { status: 503, headers })
  }
}

export async function DELETE() {
  const auth = await requirePermission('vouchers.delete');
  if (!auth.authorized) return auth.response;
  return NextResponse.json({error:'يلزم إجراء معاينة وتأكيد عبر خدمة إزالة الكروت.'}, {status:409});
}

// Older clients post a list here. Apply the same validation and network scope.
export async function POST(request: Request) {
  return sendVouchers(request)
}
