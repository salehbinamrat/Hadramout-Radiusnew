import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { gatewayInvoiceId } from '@/server/finance/gateway-invoice';

function result(type: 'agent_deposit' | 'invoice' | 'topup', state: string) {
  const status = state === 'PAID' ? 'settlement'
    : ['CANCELLED', 'FAILED', 'EXPIRED', 'OVERDUE'].includes(state) ? 'cancel' : 'pending';
  return NextResponse.json({ success: true, type, status }, { headers: { 'Cache-Control': 'no-store' } });
}

// Provider order references are public identifiers. Only the separate payment
// token endpoints can return receipt details. A webhook alone is not a receipt.
export async function GET(request: NextRequest) {
  try {
    const orderId = request.nextUrl.searchParams.get('orderId')?.trim();
    if (!orderId || orderId.length > 255) {
      return NextResponse.json({ error: 'رقم الطلب غير صالح' }, { status: 400 });
    }
    if (await rateLimit(request, RateLimitPresets.relaxed)) {
      return NextResponse.json({ error: 'يرجى الانتظار قبل المحاولة مجددًا' }, { status: 429 });
    }
    const deposit = await prisma.agentDeposit.findUnique({
      where: { id: orderId }, select: { status: true },
    });
    if (deposit) return result('agent_deposit', deposit.status);

    const invoiceId = await gatewayInvoiceId(prisma, orderId);
    const invoice = invoiceId ? await prisma.invoice.findUnique({
      where: { id: invoiceId }, select: { status: true, invoiceType: true },
    }) : null;
    if (invoice) return result(invoice.invoiceType === 'TOPUP' ? 'topup' : 'invoice', invoice.status);

    return NextResponse.json({ error: 'تعذّر العثور على الطلب' }, { status: 404 });
  } catch (error) {
    logError('Check order status error:', error);
    return NextResponse.json({ error: 'تعذّر التحقق من الطلب' }, { status: 500 });
  }
}
