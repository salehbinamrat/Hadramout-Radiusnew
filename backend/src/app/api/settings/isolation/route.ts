import { logInfo, logError, logWarn } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import { promisify } from 'util';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { getCidrRange, isolationFields, IsolationInputError, isolationTarget, legacyIsolationRoutes, saveIsolationSettings, validIsolationRate } from '@/server/services/isolation.service';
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
  const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
  if (!authCheck.authorized) return authCheck.response;
  try {
    logInfo('[Isolation API] GET request received');
    
    const company = await prisma.company.findFirst({select:isolationFields});

    logInfo('[Isolation API] Company found:', company ? 'Yes' : 'No');

    if (!company) {
      return NextResponse.json({
        success: false,
        error: 'Company settings not found'
      }, { status: 404 });
    }

    const pool = company.isolationIpPool ?? '192.168.200.0/24';
    let ipRangeInfo = null;
    try { ipRangeInfo = getCidrRange(pool); } catch { /* Leave settings editable for correction. */ }
    const billingAddress = isolationTarget(company.isolationServerIp, pool);
    const valid = validIsolationRate(company.isolationRateLimit ?? '64k/64k');
    return NextResponse.json({
      success: true,
      data: { ...company, ipRangeInfo: valid ? ipRangeInfo : null, billingAddress, standalone: !legacyIsolationRoutes() }
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error: unknown) {
    logError('[Isolation API] Get isolation settings error:', error);
    return NextResponse.json({
      success: false,
      error: 'تعذر الوصول إلى إعدادات العزل.'
    }, { status: 500 });
  }
}

// PUT - Update isolation settings
export async function PUT(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!authCheck.authorized) return authCheck.response;
  try {
    const {updated,oldPool} = await saveIsolationSettings(await request.json());
    const finalPool = updated.isolationIpPool;
    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'UPDATE_ISOLATION_SETTINGS',
      description: `تحديث إعدادات العزل (Pool: ${finalPool ?? 'default'})`,
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    // A standalone AWS host has no implicit PPP route, VPN file or firewall changes.
    if (legacyIsolationRoutes() && finalPool && finalPool !== oldPool) {
      syncIsolationRouteOnVps(oldPool, finalPool).catch(error => logError('Isolation route failed',error));
    }

    return NextResponse.json({
      success: true,
      message: 'Isolation settings updated successfully',
      data: updated
    });
  } catch (error: unknown) {
    if (error instanceof IsolationInputError) return NextResponse.json({success:false,error:error.message},{status:400});
    logError('Update isolation settings error:', error);
    return NextResponse.json({
      success: false,
      error: 'تعذر الوصول إلى إعدادات العزل.'
    }, { status: 500 });
  }
}
