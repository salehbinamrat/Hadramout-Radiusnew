import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { logWarn } from '@/server/logger';

/**
 * Legacy arbitrary SSH bash execution endpoint — permanently disabled in Phase 44
 * (OWASP OS Command Injection Defense / CWE-78) to eliminate remote shell RCE and
 * SSH credential exposure. All VPN & routing configuration is now managed directly
 * from the Admin Control Panel via the restricted /usr/local/sbin/hadramout-vpn-ctl helper.
 */
export async function POST() {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'));
  if (!authCheck.authorized) return authCheck.response;

  logWarn('[VPN Routing] Blocked deprecated remote SSH bash execution request (Phase 44 security policy)');
  return NextResponse.json(
    {
      success: false,
      deprecated: true,
      message:
        'تم تعطيل تنفيذ أوامر Bash عن بُعد عبر SSH لأسباب أمنية. استخدم إدارة WireGuard وL2TP/IPsec المدمجة في لوحة التحكم (Zero-SSH).',
    },
    { status: 410, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
