import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';

export async function GET(_request: NextRequest) {
  try {
    // This route is the public store. No trusted tenant is bound to it.
    const assigned=await prisma.managementResource.findMany({where:{kind:'profile'},select:{resourceId:true}});
    const profiles = await prisma.hotspotProfile.findMany({
      where: {
        isActive: true,edition:null,id:{notIn:assigned.map(p=>p.resourceId)},
        eVoucherAccess: true, // Only profiles with e-voucher access
      },
      select: {
        id: true,
        name: true,
        sellingPrice: true,
        speed: true,
        validityValue: true,
        validityUnit: true,
        eVoucherAccess: true,
      },
      orderBy: {
        sellingPrice: 'asc',
      },
    });

    const {storeEditions}=await import('@/server/owners/store-editions');
    const offers=await storeEditions(prisma);
    return NextResponse.json({ profiles:[...profiles,...offers.map(x=>x.view)] },{headers:{'Cache-Control':'private, no-store'}});
  } catch (error) {
    logError('Get e-voucher profiles error:', error);
    return NextResponse.json(
      { error: 'Failed to load profiles' },
      { status: 500 }
    );
  }
}
