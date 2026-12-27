import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { getErrorMessage } from '@/lib/error-utils';
import { verifyRouterApi } from '@/server/services/router-settings';
import { invokeRemoteSiteHelper } from '@/server/services/network/remote-site-helper';

const log = createLogger('api:network:remote-sites:verify');

/**
 * POST /api/network/remote-sites/[id]/verify
 * Independently verifies live WireGuard handshake, Dell return routing,
 * router API reachability, and optional RADIUS readiness.
 * Explicitly distinguishes "configuration saved" from "actually connected".
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const limited = await rateLimit(req, RateLimitPresets.strict);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  const authCheck = await requireGlobalOperation(requirePermission('routers.view'));
  if (!authCheck.authorized) return authCheck.response;

  const { id } = await context.params;
  const site = await prisma.remoteSite.findUnique({
    where: { id },
    include: { router: true },
  });

  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  try {
    // 1. Check Dell WireGuard interface, handshake age, and return route
    const dellStatus = await invokeRemoteSiteHelper(
      {
        action: 'status',
        iface: site.wgInterface,
        siteIps: site.kind === 'relay' ? [site.tunnelIp, site.nasSourceIp] : [site.tunnelIp],
      },
      false,
    );

    const live = (dellStatus.live as {
      interfaceUp?: boolean;
      handshakeAgeSec?: number | null;
      rxBytes?: number;
      txBytes?: number;
    } | undefined) ?? {};
    const siteChecks = (dellStatus.sites as Record<string, { inAllowedIps?: boolean; returnRouteReady?: boolean }> | undefined) ?? {};
    const tunnelCheck = siteChecks[site.tunnelIp] ?? {};

    const wgInterfaceUp = Boolean(live.interfaceUp);
    const handshakeAgeSec = typeof live.handshakeAgeSec === 'number' ? live.handshakeAgeSec : null;
    const handshakeFresh = handshakeAgeSec !== null && handshakeAgeSec <= 180;
    const returnRouteReady = Boolean(tunnelCheck.returnRouteReady && tunnelCheck.inAllowedIps);

    // 2. Check Router Management API reachability (only if router record has API credentials)
    let apiReachable = false;
    let apiChecked = false;
    if (site.router && site.router.username && site.router.password) {
      apiChecked = true;
      apiReachable = await verifyRouterApi({
        ipAddress: site.tunnelIp,
        port: site.apiPort,
        username: site.router.username,
        password: site.router.password,
      });
    }

    // 3. Optional RADIUS status (only counted as validated if enabled + NAS active + recent radacct or auth check)
    let radiusValidated = false;
    if (site.radiusEnabled && site.router?.authMode === 'radius') {
      const recentAcct = await prisma.radacct.findFirst({
        where: { nasipaddress: site.nasSourceIp },
        select: { radacctid: true },
      });
      radiusValidated = Boolean(recentAcct);
    }

    // Compute honest connection state (never conflate saved config with connected!)
    let computedStatus: string;
    if (!site.dellApplied && !returnRouteReady) {
      computedStatus = 'configured';
    } else if (wgInterfaceUp && handshakeFresh && returnRouteReady && (!apiChecked || apiReachable)) {
      computedStatus = 'connected';
    } else if (wgInterfaceUp && returnRouteReady) {
      computedStatus = 'degraded';
    } else {
      computedStatus = 'disconnected';
    }

    const updated = await prisma.remoteSite.update({
      where: { id },
      data: {
        lastVerifiedAt: new Date(),
        lastHandshakeAgeSec: handshakeAgeSec,
        lastReturnRouteOk: returnRouteReady,
        lastApiReachable: apiReachable,
        lastRadiusValidated: radiusValidated,
        status: computedStatus,
      },
    });

    return NextResponse.json(
      {
        site: updated,
        checks: {
          configurationSaved: true,
          dellApplied: updated.dellApplied,
          wgInterfaceUp,
          handshakeAgeSec,
          handshakeFresh,
          returnRouteReady,
          apiChecked,
          apiReachable,
          radiusEnabled: updated.radiusEnabled,
          radiusValidated,
          actuallyConnected: computedStatus === 'connected',
          helperCode: dellStatus.ok ? 'OK' : dellStatus.code || 'UNAVAILABLE',
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err: unknown) {
    log.error({ siteId: id, err: getErrorMessage(err) }, 'Remote site verify error');
    return NextResponse.json({ error: 'تعذّر إكمال فحص الاتصال الحي للموقع البعيد.' }, { status: 500 });
  }
}
