import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { getErrorMessage } from '@/lib/error-utils';
import { assignedNasAllowed } from '@/server/services/radius/access-policy';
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
    const targets = site.kind === 'relay' ? [site.tunnelIp, site.nasSourceIp] : [site.tunnelIp];
    const dellStatus = await invokeRemoteSiteHelper(
      {
        action: 'status',
        iface: site.wgInterface,
        siteIps: targets,
      },
      false,
    );

    const live = dellStatus.live as { interfaceUp?: boolean; siteHandshakeAgeSec?: number } | undefined;
    const siteChecks = dellStatus.sites as Record<string, { inAllowedIps?: boolean; returnRouteReady?: boolean }> | undefined;
    const wgInterfaceUp = dellStatus.ok && live?.interfaceUp === true;
    const age = live?.siteHandshakeAgeSec;
    const handshakeAgeSec = dellStatus.ok && typeof age === 'number' && Number.isSafeInteger(age) && age >= 0 && age <= 2147483647 ? age : null;
    const handshakeFresh = handshakeAgeSec !== null && handshakeAgeSec <= 180;
    const returnRouteReady = dellStatus.ok && targets.every(ip =>
      siteChecks?.[ip]?.returnRouteReady === true && siteChecks[ip].inAllowedIps === true);
    const transportReady = wgInterfaceUp && handshakeFresh && returnRouteReady;

    // A relay terminates the tunnel, not RouterOS. Never forward credentials
    // to it or to a changed address just because the API port is reachable.
    const router = site.router;
    const bound = router?.isActive && router.nasname === site.nasSourceIp;
    const apiExpected = Boolean(router?.username || router?.password);
    let apiChecked = false;
    let apiReachable = false;
    if (transportReady && bound && router?.username && router.password &&
        router.ipAddress === site.nasSourceIp && router.port === site.apiPort) {
      const conflict = await prisma.router.findFirst({
        where: { id: { not: router.id }, OR: [{ ipAddress: site.nasSourceIp }, { nasname: site.nasSourceIp }] },
        select: { id: true },
      });
      if (!conflict) {
        apiChecked = true;
        apiReachable = await verifyRouterApi({
          ipAddress: site.nasSourceIp, port: site.apiPort, username: router.username, password: router.password,
        });
      }
    }

    // Accounting is separate evidence. A historical or future timestamp is
    // neither a new authentication nor a validated Disconnect.
    let radiusValidated = false;
    if (site.radiusEnabled && bound && router?.authMode === 'radius' &&
        await assignedNasAllowed(prisma, router.id, site.nasSourceIp)) {
      const now = new Date();
      const since = Math.max(now.getTime() - 30 * 60_000, site.createdAt.getTime(), site.dellAppliedAt?.getTime() ?? 0);
      const window = { gte: new Date(since), lte: now };
      const recentAcct = await prisma.radacct.findFirst({
        where: { nasipaddress: site.nasSourceIp,
          OR: [{ acctstarttime: window }, { acctupdatetime: window }, { acctstoptime: window }] },
        select: { radacctid: true },
      });
      radiusValidated = Boolean(recentAcct);
    }

    // Compute honest connection state (never conflate saved config with connected!)
    let computedStatus: string;
    if (!site.dellApplied && !returnRouteReady) {
      computedStatus = 'configured';
    } else if (transportReady && (apiExpected ? apiReachable : radiusValidated)) {
      computedStatus = 'connected';
    } else if (wgInterfaceUp && returnRouteReady) {
      computedStatus = 'degraded';
    } else {
      computedStatus = 'disconnected';
    }

    const updated = await prisma.remoteSite.update({
      where: { id, updatedAt: site.updatedAt },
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
          transportReady,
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
    if (err && typeof err === 'object' && 'code' in err && err.code === 'P2025') {
      return NextResponse.json({ error: 'تغير الموقع أثناء الفحص. أعد الفحص.' }, { status: 409 });
    }
    log.error({ siteId: id, err: getErrorMessage(err) }, 'Remote site verify error');
    return NextResponse.json({ error: 'تعذّر إكمال فحص الاتصال الحي للموقع البعيد.' }, { status: 500 });
  }
}
