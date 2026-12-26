import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { sendVoucherOrderMessage } from '@/server/services/notifications/voucher-order-notify.service';
import { createVoucherOrder, VoucherOrderError } from '@/server/services/evoucher-order';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { logError, logWarn } from '@/server/logger';

const evoucherPurchaseSchema = z.object({
  profileId: z.string().trim().min(1).max(191),
  customerName: z.string().trim().min(1).max(160),
  notificationMethod: z.enum(['whatsapp', 'email', 'both']).default('both'),
  quantity: z.coerce.number().int().min(1).max(100).default(1),
  customerPhone: z.string().trim().max(32).optional(),
  customerEmail: z.string().trim().max(191).optional(),
  requestKey: z.string().trim().max(191).optional(),
  expectedSellingPrice: z.coerce.number().nonnegative().optional(),
});

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.strict);
  if (limited) {
    return NextResponse.json(
      { error: 'طلبات كثيرة جدًا. يرجى المحاولة بعد قليل.' },
      { status: 429 },
    );
  }

  const parsed = await parseBody(request, evoucherPurchaseSchema);
  if (parsed.error) return parsed.error;

  try {
    const {
      profileId,
      customerName,
      notificationMethod,
      quantity,
      requestKey,
      expectedSellingPrice,
    } = parsed.data;

    // Keep only the contacts for the channels the buyer chose: the voucher
    // codes later go to every contact stored on the order.
    const wantsWa = notificationMethod === 'whatsapp' || notificationMethod === 'both';
    const wantsEmail = notificationMethod === 'email' || notificationMethod === 'both';
    const customerPhone = wantsWa ? String(parsed.data.customerPhone ?? '').trim() : '';
    const customerEmail = wantsEmail ? String(parsed.data.customerEmail ?? '').trim() : '';

    if (wantsWa && !/^\+?\d[\d\s-]{7,16}$/.test(customerPhone)) {
      return NextResponse.json({ error: 'رقم الواتساب غير صالح' }, { status: 400 });
    }
    if (wantsEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return NextResponse.json({ error: 'عنوان البريد الإلكتروني غير صالح' }, { status: 400 });
    }

    const company = await prisma.company.findFirst({ select: { baseUrl: true } });
    const baseUrl = company?.baseUrl || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    const { order, replayed } = await createVoucherOrder(prisma, {
      profileId,
      quantity,
      customerName,
      customerPhone,
      customerEmail: customerEmail || null,
      requestKey,
      expectedSellingPrice,
    }, baseUrl);

    if (!replayed) {
      try {
        await sendVoucherOrderMessage('payment-link', order);
      } catch {
        logWarn('Voucher order created, notification unavailable.');
      }
    }

    return NextResponse.json({
      success: true,
      replayed,
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        paymentToken: order.paymentToken,
        paymentLink: order.paymentLink,
        totalAmount: order.totalAmount,
        profile: order.profile,
      },
      message: 'الطلب جاهز للدفع.',
    }, { status: replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error: unknown) {
    if (error instanceof VoucherOrderError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    logError('Voucher purchase failed', { code: (error as { code?: string })?.code });
    return NextResponse.json({ error: 'تعذر إنشاء الطلب' }, { status: 500 });
  }
}
