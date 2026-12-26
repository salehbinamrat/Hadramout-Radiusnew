import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError, logWarn } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import { promisify } from 'util';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { clearIsolationSettingsCache } from '@/server/services/isolation.service';
import { isValidIpv4, isValidIpv4Cidr } from '@/lib/image-magic';
import { logActivity } from '@/server/services/activity-log.service';

const execFileAsync = promisify(execFile);

/**
 * Update VPS kernel route for isolation pool whenever settings change.
 * Only runs on Linux (i.e., on the VPS itself, not on dev machines).
 * Non-fatal: errors are logged but never bubble up to the API response.
 */
async function syncIsolationRouteOnVps(oldPool: string | null, newPool: string): Promise<void> {
  if (process.platform !== 'linux') return;
  if (!newPool || !isValidIpv4Cidr(newPool)) return;

  try {
    // Detect ppp0 peer/gateway IP dynamically — works regardless of VPN subnet
    const { stdout } = await execFileAsync('ip', ['route', 'show', 'dev', 'ppp0'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    const peerIp = stdout.trim().split('\n')[0]?.split(' ')[0] ?? '';
    if (!isValidIpv4(peerIp)) {
      logWarn('[Isolation Route] ppp0 not up or peer IP not detected — skipping route sync');
      return;
    }

    // Remove old pool route + iptables rule when pool CIDR changes (re-validate oldPool against second-order injection)
    if (oldPool && oldPool !== newPool && isValidIpv4Cidr(oldPool)) {
      await execFileAsync('ip', ['route', 'del', oldPool, 'dev', 'ppp0'], { timeout: 5000 }).catch(() => {});
      await execFileAsync('iptables', ['-D', 'INPUT', '-s', oldPool, '-p', 'tcp', '--dport', '80', '-j', 'ACCEPT'], { timeout: 5000 }).catch(() => {});
    }

    await execFileAsync('ip', ['route', 'replace', newPool, 'via', peerIp, 'dev', 'ppp0', 'metric', '100'], { timeout: 5000 });

    // Ensure iptables allows port 80 from the new pool
    try {
      await execFileAsync('iptables', ['-C', 'INPUT', '-s', newPool, '-p', 'tcp', '--dport', '80', '-j', 'ACCEPT'], { timeout: 5000 });
    } catch {
      await execFileAsync('iptables', ['-I', 'INPUT', '-s', newPool, '-p', 'tcp', '--dport', '80', '-j', 'ACCEPT'], { timeout: 5000 });
    }

    // Persist ISOLATION_POOL to /etc/vpn/vpn.conf so 99-vpn-routes uses it after ppp0 reconnects
    const vpnConfPath = '/etc/vpn/vpn.conf';
    let existing = '';
    try { existing = await fs.readFile(vpnConfPath, 'utf8'); } catch { /* file may not exist yet */ }
    const updated = existing
      .split('\n')
      .filter(l => !l.startsWith('ISOLATION_POOL='))
      .concat([`ISOLATION_POOL=${newPool}`])
      .join('\n')
      .replace(/^\n+/, '');
    await fs.mkdir('/etc/vpn', { recursive: true });
    await fs.writeFile(vpnConfPath, updated, 'utf8');

    logInfo(`[Isolation Route] Synced: ${newPool} via ${peerIp} (ppp0), vpn.conf updated`);
  } catch (err) {
    logError('[Isolation Route] Failed to sync VPS route (non-fatal):', err);
  }
}

// GET - Get isolation settings
export async function GET(_request: NextRequest) {
  const authCheck = await requirePermission('settings.view');
  if (!authCheck.authorized) return authCheck.response;
  try {
    logInfo('[Isolation API] GET request received');
    
    const company = await prisma.company.findFirst({
      select: {
        isolationEnabled: true,
        isolationIpPool: true,
        isolationServerIp: true,
        isolationRateLimit: true,
        isolationRedirectUrl: true,
        isolationMessage: true,
        isolationAllowDns: true,
        isolationAllowPayment: true,
        isolationNotifyWhatsapp: true,
        isolationNotifyEmail: true,
        gracePeriodDays: true,
        postpaidIsolirMode: true,
        baseUrl: true,
      }
    });

    logInfo('[Isolation API] Company found:', company ? 'Yes' : 'No');

    if (!company) {
      return NextResponse.json({
        success: false,
        error: 'Company settings not found'
      }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      data: company
    });
  } catch (error: unknown) {
    logError('[Isolation API] Get isolation settings error:', error);
    return NextResponse.json({
      success: false,
      error: getErrorMessage(error)
    }, { status: 500 });
  }
}

// PUT - Update isolation settings
export async function PUT(request: NextRequest) {
  const authCheck = await requirePermission('settings.edit');
  if (!authCheck.authorized) return authCheck.response;
  try {
    const body = await request.json();
    
    const {
      isolationEnabled,
      isolationIpPool,
      isolationServerIp,
      isolationRateLimit,
      isolationRedirectUrl,
      isolationMessage,
      isolationAllowDns,
      isolationAllowPayment,
      isolationNotifyWhatsapp,
      isolationNotifyEmail,
      gracePeriodDays,
      postpaidIsolirMode
    } = body;

    // Validate IP pool format (basic validation)
    if (isolationIpPool && (typeof isolationIpPool !== 'string' || !isValidIpv4Cidr(isolationIpPool))) {
      return NextResponse.json({
        success: false,
        error: 'Invalid IP pool format. Use CIDR notation (e.g., 192.168.200.0/24)'
      }, { status: 400 });
    }

    // Validate server IP (plain IPv4)
    if (isolationServerIp && (typeof isolationServerIp !== 'string' || !isValidIpv4(isolationServerIp))) {
      return NextResponse.json({
        success: false,
        error: 'Invalid server IP format. Use a plain IPv4 address (e.g., 103.151.140.110)'
      }, { status: 400 });
    }

    if (isolationRateLimit && !isolationRateLimit.match(/^\d+[kmg]?\/\d+[kmg]?$/i)) {
      return NextResponse.json({
        success: false,
        error: 'Invalid rate limit format. Use format like: 64k/64k, 1M/1M'
      }, { status: 400 });
    }

    if (gracePeriodDays !== undefined && gracePeriodDays !== null &&
        (!Number.isInteger(gracePeriodDays) || gracePeriodDays < 0 || gracePeriodDays > 30)) {
      return NextResponse.json({
        success: false,
        error: 'فترة السماح يجب أن تكون بين 0 و30 يوماً'
      }, { status: 400 });
    }

    const company = await prisma.company.findFirst();

    if (!company) {
      return NextResponse.json({
        success: false,
        error: 'Company not found'
      }, { status: 404 });
    }

    const updated = await prisma.company.update({
      where: { id: company.id },
      data: {
        isolationEnabled: isolationEnabled ?? company.isolationEnabled,
        isolationIpPool: isolationIpPool ?? company.isolationIpPool,
        isolationServerIp: isolationServerIp !== undefined ? (isolationServerIp || null) : company.isolationServerIp,
        isolationRateLimit: isolationRateLimit ?? company.isolationRateLimit,
        isolationRedirectUrl: isolationRedirectUrl ?? company.isolationRedirectUrl,
        isolationMessage: isolationMessage ?? company.isolationMessage,
        isolationAllowDns: isolationAllowDns ?? company.isolationAllowDns,
        isolationAllowPayment: isolationAllowPayment ?? company.isolationAllowPayment,
        isolationNotifyWhatsapp: isolationNotifyWhatsapp ?? company.isolationNotifyWhatsapp,
        isolationNotifyEmail: isolationNotifyEmail ?? company.isolationNotifyEmail,
        gracePeriodDays: gracePeriodDays ?? company.gracePeriodDays,
        ...((postpaidIsolirMode === 'DUE_DATE' || postpaidIsolirMode === 'PAYMENT_DATE') && { postpaidIsolirMode }),
      }
    });

    // Upsert all three isolir attributes: DELETE+INSERT to prevent duplicates.
    // radgroupreply has no UNIQUE constraint, so ON DUPLICATE KEY UPDATE would keep adding rows.
    const rateLimit = isolationRateLimit ?? company.isolationRateLimit ?? '64k/64k';
    const poolName = 'pool-isolir';
    await prisma.$transaction([
      prisma.$executeRaw`DELETE FROM radgroupreply WHERE groupname = 'isolir' AND attribute = 'Mikrotik-Rate-Limit'`,
      prisma.$executeRaw`INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ('isolir', 'Mikrotik-Rate-Limit', ':=', ${rateLimit})`,
      prisma.$executeRaw`DELETE FROM radgroupreply WHERE groupname = 'isolir' AND attribute = 'Mikrotik-Group'`,
      prisma.$executeRaw`INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ('isolir', 'Mikrotik-Group', ':=', 'isolir')`,
      prisma.$executeRaw`DELETE FROM radgroupreply WHERE groupname = 'isolir' AND attribute = 'Framed-Pool'`,
      prisma.$executeRaw`INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ('isolir', 'Framed-Pool', ':=', ${poolName})`,
      prisma.$executeRaw`DELETE FROM radgroupreply WHERE groupname = 'isolir' AND attribute = 'Mikrotik-Address-List'`,
      prisma.$executeRaw`INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ('isolir', 'Mikrotik-Address-List', ':=', 'isolir')`,
    ]);

    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'UPDATE_ISOLATION_SETTINGS',
      description: `تحديث إعدادات العزل (Pool: ${isolationIpPool ?? company.isolationIpPool ?? 'default'})`,
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    // Clear isolation settings cache so cron picks up new values immediately
    clearIsolationSettingsCache();

    // Sync VPS kernel route if isolation pool CIDR changed (fire-and-forget, non-fatal)
    const oldPool = company.isolationIpPool ?? null;
    const finalPool = isolationIpPool ?? oldPool;
    if (finalPool) {
      syncIsolationRouteOnVps(oldPool, finalPool).catch(console.error);
    }

    return NextResponse.json({
      success: true,
      message: 'Isolation settings updated successfully',
      data: updated
    });
  } catch (error: unknown) {
    logError('Update isolation settings error:', error);
    return NextResponse.json({
      success: false,
      error: getErrorMessage(error)
    }, { status: 500 });
  }
}
