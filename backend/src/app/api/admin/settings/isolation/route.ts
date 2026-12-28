import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { requirePermission } from '@/server/middleware/api-auth';
import { getCidrRange, IsolationInputError, saveIsolationSettings } from '@/server/services/isolation.service';

// GET - Get current isolation settings
export async function GET(_request: NextRequest) {
  try {
    // Verify admin authentication
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;
    const _session = authCheck.session;

    const company = await prisma.company.findFirst({
      select: {
        isolationEnabled: true,
        isolationIpPool: true,
        isolationServerIp: true,
        isolationRateLimit: true,
        isolationRedirectUrl: true,
        isolationAllowDns: true,
        isolationAllowPayment: true,
        isolationNotifyWhatsapp: true,
        isolationNotifyEmail: true,
        isolationWhatsappTemplateId: true,
        isolationEmailTemplateId: true,
        isolationHtmlTemplateId: true,
      }
    });

    if (!company) {
      return NextResponse.json({
        success: false,
        error: 'Company settings not found'
      }, { status: 404 });
    }

    let ipRangeInfo = null;
    try {
      if (company.isolationIpPool) {
        ipRangeInfo = getCidrRange(company.isolationIpPool);
      }
    } catch (error) {
      logError('Error parsing IP range:', error);
    }

    return NextResponse.json({
      success: true,
      settings: {
        ...company,
        ipRangeInfo
      }
    });

  } catch (error: unknown) {
    logError('Get isolation settings error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// PUT - Update isolation settings
export async function PUT(request: NextRequest) {
  try {
    // Verify admin authentication
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;
    const _session = authCheck.session;

    const {updated} = await saveIsolationSettings(await request.json(), true);
    const ipRangeInfo = updated.isolationIpPool ? getCidrRange(updated.isolationIpPool) : null;
    return NextResponse.json({
      success: true,
      message: 'Isolation settings updated successfully',
      ipRangeInfo
    });

  } catch (error: unknown) {
    if (error instanceof IsolationInputError) return NextResponse.json({success:false,error:error.message},{status:400});
    logError('Update isolation settings error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}