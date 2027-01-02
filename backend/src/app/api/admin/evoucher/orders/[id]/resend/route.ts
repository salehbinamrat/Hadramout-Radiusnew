import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { sendVoucherOrderMessage } from '@/server/services/notifications/voucher-order-notify.service';
import { requirePermission } from '@/server/middleware/api-auth';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requirePermission('invoices.approve');
    if (!auth.authorized) return auth.response;
    const { id } = await params;

    const order = await prisma.voucherOrder.findUnique({
      where: { id },
      include: {
        profile: true,
        vouchers: true,
      },
    });

    if (!order || (/^plan-/i.test(order.profileId)&&auth.session.user.role!=='SUPER_ADMIN')) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }

    if (order.status !== 'PAID') {
      return NextResponse.json(
        { success: false, error: 'Only paid orders can resend vouchers' },
        { status: 400 }
      );
    }

    if (order.vouchers.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No vouchers found for this order' },
        { status: 400 }
      );
    }

    if(/^plan-/i.test(order.profileId)){
      const {storeReceipt}=await import('@/server/owners/store-editions');
      const proof=await storeReceipt(prisma,order,'delivery');
      if(!proof)return NextResponse.json({error:'يلزم التحقق من تفويض المتجر.'},{status:403});
      order.profile.name=proof.offer.view.name;
    }
    const sent = await sendVoucherOrderMessage('purchase', order, order.vouchers.map(v => v.code));
    const label = { sent: 'تم الإرسال', failed: 'فشل', skipped: 'لا توجد وسيلة تواصل' } as const;
    const summary = `WhatsApp ${label[sent.whatsapp]}, email ${label[sent.email]}`;

    if (sent.whatsapp !== 'sent' && sent.email !== 'sent') {
      return NextResponse.json(
        { success: false, error: `تعذر إرسال الكرت (${summary}). ${sent.errors.join('; ')}`.trim(), result: sent },
        { status: 502 }
      );
    }
    return NextResponse.json({ success: true, message: `تمت إعادة إرسال الكرت: ${summary}.`, result: sent });
  } catch (error: unknown) {
    logError('Resend voucher error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
