import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { isIPv4 } from 'node:net';

const execFileAsync = promisify(execFile);
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

/**
 * Test Gateway Connectivity (ICMP Ping)
 * For non-MikroTik routers/gateways like VPS RADIUS server
 */
export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('routers.manage'));
  if (!authCheck.authorized) return authCheck.response;

  const limited = await rateLimit(request, RateLimitPresets.strict);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  try {
    const body = await request.json().catch(() => null);
    const ipAddress = body?.ipAddress;

    if (!ipAddress || typeof ipAddress !== 'string') {
      return NextResponse.json(
        { success: false, message: 'IP Address is required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const trimmedIp = ipAddress.trim();
    if (!isIPv4(trimmedIp)) {
      return NextResponse.json(
        { success: false, message: 'Invalid IP address format' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    try {
      // Test ping (3 packets, 2 second timeout) — execFile with arg array, no shell involved
      const isWindows = process.platform === 'win32';
      const args = isWindows
        ? ['-n', '3', '-w', '2000', trimmedIp]
        : ['-c', '3', '-W', '2', trimmedIp];

      const { stdout } = await execFileAsync('ping', args, { timeout: 10000 });

      const success = isWindows
        ? !stdout.includes('Request timed out') && !stdout.includes('unreachable')
        : /([1-3])\s+(?:packets\s+)?received/i.test(stdout);

      if (success) {
        const latencyMatch = stdout.match(/time[=<](\d+(?:\.\d+)?)\s*ms/i);
        const latency = latencyMatch ? latencyMatch[1] : 'N/A';

        return NextResponse.json({
          success: true,
          message: `Gateway is reachable (latency: ${latency}ms)`,
          details: {
            ipAddress: trimmedIp,
            latency,
            timestamp: new Date().toISOString(),
          },
        }, { headers: NO_STORE_HEADERS });
      } else {
        return NextResponse.json({
          success: false,
          message: `Gateway is unreachable (${trimmedIp})`,
          details: 'No response from host',
        }, { headers: NO_STORE_HEADERS });
      }
    } catch (error: unknown) {
      logError('Gateway ping failed:', getErrorMessage(error));
      return NextResponse.json({
        success: false,
        message: `Gateway is unreachable (${trimmedIp})`,
        details: 'Host did not respond to ICMP ping',
      }, { headers: NO_STORE_HEADERS });
    }
  } catch (error: unknown) {
    logError('Gateway test error:', error);
    return NextResponse.json(
      { success: false, message: getErrorMessage(error) || 'Failed to test gateway' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
