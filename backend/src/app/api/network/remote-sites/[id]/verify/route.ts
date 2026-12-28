import { inspectSite, sameOrigin } from '@/server/services/network/gateway-registry';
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
    const observedAt = new Date();
    const managed=site.onboardingMode?.startsWith('gw_');
    if(managed && (!sameOrigin(req)||!site.dellApplied||site.status==='recovering'))
      return NextResponse.json({error:'طبّق إعدادات الإدارة أولاً.'},{status:409});
    const remote=managed ? await inspectSite(site).catch(()=>null) : null;
    // Hybrid L2TP terminates at the gateway. The local return leg is
    // WireGuard there, but a standalone AWS server sees the PPP peer itself.
    const directPpp = site.kind === 'v6_l2tp' && site.onboardingMode.startsWith('aws_');
    const targets = site.kind === 'relay' ? [site.tunnelIp, site.nasSourceIp] : [site.tunnelIp];
    const probe = managed ? {
      ok:remote?.ready===true,code:'CHECK_GATEWAY',live:{interfaceUp:remote?.ready,siteHandshakeAgeSec:remote?.age},
      sites:Object.fromEntries(targets.map(ip=>[ip,{inAllowedIps:remote?.ready,returnRouteReady:remote?.routes}]))
    } : await invokeRemoteSiteHelper(
      {
        action: 'status',
        iface: site.wgInterface,
        siteIps: targets,
        ...(directPpp && { transport: 'ppp', localIp: site.hubTunnelIp }),
      },
      false,
    );

    const live = probe.live as { pppPeerUp?: boolean; interfaceUp?: boolean; siteHandshakeAgeSec?: number } | undefined;
    const siteChecks = probe.sites as Record<string, { inAllowedIps?: boolean; returnRouteReady?: boolean }> | undefined;
    const wgInterfaceUp = !directPpp && probe.ok && live?.interfaceUp === true;
    const age = directPpp ? null : live?.siteHandshakeAgeSec;
    const handshakeAgeSec = probe.ok && typeof age === 'number' && Number.isSafeInteger(age) && age >= 0 && age <= 2147483647 ? age : null;
    const handshakeFresh = handshakeAgeSec !== null && handshakeAgeSec <= 180;
    const pppPeerUp = directPpp && probe.ok && live?.pppPeerUp === true && site.tunnelIp === site.nasSourceIp;
    const returnRouteReady = probe.ok && targets.every(ip =>
      siteChecks?.[ip]?.returnRouteReady === true && (directPpp ? pppPeerUp : siteChecks[ip].inAllowedIps === true));
    const transportReady = returnRouteReady && (directPpp ? pppPeerUp : wgInterfaceUp && handshakeFresh);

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
        }, managed && site.kind==='v7' ? site.wgPublicKey ?? undefined : undefined);
      }
    }

    // Accounting is separate evidence. A historical or future timestamp is
    // neither a new authentication nor a validated Disconnect.
    let radiusValidated = false;
    if (site.status !== 'radius_pending' && site.radiusEnabled && bound && router?.authMode === 'radius' &&
        await assignedNasAllowed(prisma, router.id, site.nasSourceIp)) {
      const now = new Date();
      const since = Math.max(now.getTime() - 30 * 60_000, site.createdAt.getTime(), site.dellAppliedAt?.getTime() ?? 0);
      const window = { gte: new Date(since), lte: now };
      const recentAcct = await prisma.radacct.findFirst({
        where: { nasipaddress: site.nasSourceIp,
          receivedAt: window },
        select: { radacctid: true },
      });
      radiusValidated = Boolean(recentAcct) && (!managed || (transportReady && apiReachable));
    }

    // Compute honest connection state (never conflate saved config with connected!)
    let computedStatus: string;
    if (!site.dellApplied && !returnRouteReady) {
      computedStatus = 'configured';
    } else if (transportReady && (apiExpected ? apiReachable : radiusValidated)) {
      computedStatus = 'connected';
    } else if ((pppPeerUp || wgInterfaceUp) && returnRouteReady) {
      computedStatus = 'degraded';
    } else {
      computedStatus = 'disconnected';
    }

    const updated = await prisma.remoteSite.update({
      where: { id, updatedAt: site.updatedAt, routerId: site.routerId,
        ...(router && { router: { is: { id: router.id, updatedAt: router.updatedAt } } }) },
      data: {
        lastVerifiedAt: observedAt,
        lastHandshakeAgeSec: handshakeAgeSec,
        lastReturnRouteOk: returnRouteReady,
        lastApiReachable: apiReachable,
        lastRadiusValidated: radiusValidated,
        status: site.status === 'radius_pending' ? site.status : computedStatus,
      },
    });

    return NextResponse.json(
      {
        site: updated,
        checks: {
          ...(managed && {gateway:remote}),
          configurationSaved: true,
          dellApplied: updated.dellApplied,
          transport: directPpp ? 'ppp' : 'wireguard',
          pppPeerUp,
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
          helperCode: probe.ok ? 'OK' : probe.code || 'UNAVAILABLE',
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
