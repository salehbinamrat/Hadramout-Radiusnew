import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { logWarn } from '@/server/logger';

/**
 * Legacy PPTP control endpoint — permanently disabled in Phase 44.
 * PPTP (MS-CHAPv2/MPPE) is cryptographically broken and previously used legacy remote shell commands.
 * Use WireGuard (RouterOS v7) or L2TP/IPsec (RouterOS v6) via the Control Panel.
 */
export async function POST() {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'));
  if (!authCheck.authorized) return authCheck.response;

  logWarn('[PPTP Control] Blocked deprecated PPTP control request (Phase 44 security policy)');
  return NextResponse.json(
    {
      success: false,
      deprecated: true,
      message:
        'تم إيقاف بروتوكول PPTP نهائياً لعدم أمانه تشفيرياً. استخدم WireGuard لراوترات RouterOS v7 أو L2TP/IPsec لراوترات v6 من لوحة التحكم.',
    },
    { status: 410, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
