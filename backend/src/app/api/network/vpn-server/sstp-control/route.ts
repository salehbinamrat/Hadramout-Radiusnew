import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { logWarn } from '@/server/logger';

/**
 * Legacy SSTP control endpoint — permanently disabled in Phase 44.
 * Previously relied on legacy remote shell commands and TLS verification overrides
 * which bypassed TLS certificate validation. Use WireGuard (v7) or L2TP/IPsec (v6) from the Control Panel.
 */
export async function POST() {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'));
  if (!authCheck.authorized) return authCheck.response;

  logWarn('[SSTP Control] Blocked deprecated SSTP control request (Phase 44 security policy)');
  return NextResponse.json(
    {
      success: false,
      deprecated: true,
      message:
        'تم إيقاف التحكم القديم بـ SSTP لإزالة تجاوز التحقق من شهادات TLS وثغرات SSH. استخدم WireGuard لـ RouterOS v7 أو L2TP/IPsec لـ v6 من لوحة التحكم.',
    },
    { status: 410, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
