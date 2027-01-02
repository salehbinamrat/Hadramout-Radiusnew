import { logError } from '@/server/logger';
import { NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { removableOrderIds } from '@/server/services/evoucher-cleanup';
import { requirePermission } from '@/server/middleware/api-auth';

export async function GET() {
  try {
    const authCheck = await requirePermission('invoices.view');
    if (!authCheck.authorized) return authCheck.response;
    const scope = await resolveSessionOperatorScope(authCheck.session);

    if(scope.isDenied)return NextResponse.json({error:'تعذّر إثبات التفويض.'},{status:403});
    const orders = await prisma.voucherOrder.findMany({
      where:scope.isGlobal?{}:{profile:{edition:null}},
      include: {
        profile: {
          select: {
            name: true,edition:{select:{title:true}},
            speed: true,
            validityValue: true,
            validityUnit: true,
          },
        },
        vouchers: {
          select: {
            id: true,
            code: true,
            status: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    const eligible = scope.isGlobal && !scope.isDenied ? await removableOrderIds(prisma, orders) : new Set<string>();
    return NextResponse.json({
      success: true,
      orders: orders.map(order => ({
        id:order.id,orderNumber:order.orderNumber,profileId:order.profileId,customerName:order.customerName,
        customerPhone:order.customerPhone,customerEmail:order.customerEmail,profile:{...order.profile,
          name:order.profile.edition?.title??order.profile.name,edition:undefined},
        status:order.status,createdAt:order.createdAt,updatedAt:order.updatedAt,paidAt:order.paidAt,
        totalAmount:order.totalAmount,quantity:order.quantity,vouchers:scope.isGlobal?order.vouchers:order.vouchers.map(({id,status})=>({id,status})),
        canDelete: eligible.has(order.id),
      })),
    },{headers:{'Cache-Control':'private, no-store'}});
  } catch (error: unknown) {
    logError('Get orders error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
