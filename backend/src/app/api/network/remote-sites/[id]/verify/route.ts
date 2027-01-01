import { gatewayFault, inspectSite, matchesGatewayTarget, sameOrigin } from '@/server/services/network/gateway-registry';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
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
    const readOnly=Boolean(managed && site.existingPeer);
    if (managed) {
      const operator=await requireGlobalOperation(requirePermission('routers.manage'));
      if (!operator.authorized) return operator.response;
      if (operator.userId!==authCheck.userId || !sameOrigin(req)) return NextResponse.json({error:'انتهى التفويض.'},{status:403});
      const consent=await req.json().catch(()=>null);
      if (!matchesGatewayTarget(consent,site) || Object.keys(consent).length!==(readOnly?4:3) ||
          (readOnly && consent.readOnly!==true))
        return NextResponse.json({error:'تغيّر الموقع أو الراوتر. حدّث السجل وأكّد الفحص من جديد.'},{status:409});
    }
    if (readOnly) {
      if (site.dellApplied || site.radiusEnabled || site.status!=='saved' || !site.wgPublicKey ||
          !site.routerId || site.router?.authMode!=='local')
        return NextResponse.json({error:'تحقق من ربط النظير الخارجي وحالة الموقع.'},{status:409});
    }
    if(managed && ((!site.dellApplied&&!readOnly)||['recovering','isolating','isolated','stopping'].includes(site.status)))
      return NextResponse.json({error:'طبّق إعدادات الإدارة أولاً.'},{status:409});
    let fault:ReturnType<typeof gatewayFault>|null=null;
    const managedPpp=managed && site.kind==='v6_l2tp';
    const remote=managed ? await (managedPpp?(await import('@/server/managed-links')).inspectPpp(site):inspectSite(site)).catch(error=>{
      fault=gatewayFault(error);
      return null;
    }) : null;
    // Hybrid L2TP terminates at the gateway. The local return leg is
    // WireGuard there, but a standalone AWS server sees the PPP peer itself.
    const directPpp = site.kind === 'v6_l2tp' && site.onboardingMode.startsWith('aws_');
    const pinned = site.onboardingMode?.startsWith('aws_')&&!directPpp&&!!site.wgPublicKey;
    const targets = site.kind === 'relay' ? [site.tunnelIp, site.nasSourceIp] : [site.tunnelIp];
    const pathVerified=readOnly ? remote?.readOnlyPath===true : remote?.ready===true;
    const probe = managed ? {
      ok:pathVerified,code:'CHECK_GATEWAY',live:{interfaceUp:pathVerified,siteHandshakeAgeSec:remote?.age},
      sites:Object.fromEntries(targets.map(ip=>[ip,{inAllowedIps:pathVerified,returnRouteReady:remote?.routes}]))
    } : await invokeRemoteSiteHelper(
      {
        action: 'status',
        iface: site.wgInterface,
        siteIps: targets,...(pinned&&{expectedPeer:site.wgPublicKey}),
        ...(directPpp && { transport: 'ppp', localIp: site.hubTunnelIp }),
      },
      false,
    );

    const live = probe.live as { peerMatched?:boolean; siteRxBytes?:number;siteTxBytes?:number; pppPeerUp?: boolean; interfaceUp?: boolean; siteHandshakeAgeSec?: number } | undefined;
    const siteChecks = probe.sites as Record<string, { inAllowedIps?: boolean; returnRouteReady?: boolean }> | undefined;
    const wgInterfaceUp = !directPpp && probe.ok && live?.interfaceUp === true;
    // Keep the older leg for expiry. The diagnostic response carries both independent ages.
    const age = managedPpp ? remote?.dellAge : managed ? remote && remote.dellAge!==null && remote.age!==null
      ? Math.max(remote.dellAge,remote.age) : null : directPpp ? null : live?.siteHandshakeAgeSec;
    const handshakeAgeSec = probe.ok && (!pinned || live?.peerMatched===true) && typeof age === 'number' && Number.isSafeInteger(age) && age >= 0 && age <= 2147483647 ? age : null;
    const handshakeFresh = handshakeAgeSec !== null && handshakeAgeSec <= 180;
    const pppPeerUp = managedPpp ? !!remote && 'ppp' in remote && remote.ppp===true : directPpp && probe.ok && live?.pppPeerUp === true && site.tunnelIp === site.nasSourceIp;
    const returnRouteReady = probe.ok && targets.every(ip =>
      siteChecks?.[ip]?.returnRouteReady === true && (directPpp ? pppPeerUp : siteChecks[ip].inAllowedIps === true));
    const transportReady = (!pinned||live?.peerMatched===true) && returnRouteReady && (directPpp ? pppPeerUp : wgInterfaceUp && handshakeFresh);

    // A relay terminates the tunnel, not RouterOS. Never forward credentials
    // to it or to a changed address just because the API port is reachable.
    const router = site.router;
    const bound = router?.isActive && router.nasname === site.nasSourceIp;
    const apiExpected = Boolean(router?.username || router?.password);
    let apiChecked = false;
    let apiReachable = false;
    // An unmanaged path has no firewall attestation. Never send credentials over
    // plaintext or to a relay, even with a valid pair of WireGuard handshakes.
    const apiPermitted=!readOnly || (site.kind==='v7' && site.apiPort===8729 && site.nasSourceIp===site.tunnelIp);
    if (apiPermitted && transportReady && bound && router?.username && router.password &&
        router.ipAddress === site.nasSourceIp && router.port === site.apiPort) {
      const conflict = await prisma.router.findFirst({
        where: { id: { not: router.id }, OR: [{ ipAddress: site.nasSourceIp }, { nasname: site.nasSourceIp }] },
        select: { id: true },
      });
      if (!conflict) {
        // The helper can take seconds. Revalidate the same operator and both
        // records after the round trip, before using the stored credentials.
        if (managed) {
          const grant=await requireGlobalOperation(requirePermission('routers.manage'));
          if (!grant.authorized || grant.userId!==authCheck.userId)
            return NextResponse.json({error:'انتهى التفويض.'},{status:403});
          const unchanged=await prisma.remoteSite.findFirst({where:{id,updatedAt:site.updatedAt,routerId:site.routerId,onboardingMode:site.onboardingMode,
            router:{is:{id:router.id,updatedAt:router.updatedAt}}},select:{id:true}});
          if(!unchanged)return NextResponse.json({error:'تغيّرت بيانات الربط. حدّث السجل وأعد الفحص.'},{status:409});
        }
        apiChecked = true;
        apiReachable = await verifyRouterApi({
          ipAddress: site.nasSourceIp, port: site.apiPort, username: router.username, password: router.password,
        }, managed && site.kind==='v7' ? site.wgPublicKey ?? undefined : undefined);
      }
    }

    // Accounting is separate evidence. A historical or future timestamp is
    // neither a new authentication nor a validated Disconnect.
    let radiusValidated = false;
    let accountingReceivedAt:Date|null=null;
    let initializeBoundary=false;
    if (site.status !== 'radius_pending' && site.radiusEnabled && bound && router?.authMode === 'radius' &&
        await assignedNasAllowed(prisma, router.id, site.nasSourceIp)) {
      const now = new Date();
      const synced=managed ? await prisma.appFlag.findUnique({where:{key:'links.accounting.'+site.id}}) : null;
      // Older installations do not have a completion marker. Start observing at the first
      // check after upgrade instead of certifying old receipts from the previous configuration.
      initializeBoundary=managed && !synced;
      const boundary=synced?.value===router.id ? +synced.createdAt : +now;
      const since = Math.max(now.getTime() - 30 * 60_000, site.createdAt.getTime(), site.dellAppliedAt?.getTime() ?? 0,
        managed ? router.updatedAt.getTime() : 0);
      const window = { gte: new Date(since), lte: now, ...(managed && {gt:new Date(boundary)}) };
      const recentAcct = await prisma.radacct.findFirst({
        where: { nasipaddress: site.nasSourceIp,
          receivedAt: window },
        orderBy:[{receivedAt:'desc'},{radacctid:'desc'}],
        select: { receivedAt: true },
      });
      accountingReceivedAt=recentAcct?.receivedAt ?? null;
      radiusValidated = Boolean(recentAcct) && (!managed || (accountingReceivedAt!==null && transportReady && apiReachable));
    }

    // Compute honest connection state (never conflate saved config with connected!)
    let computedStatus: string;
    if (!site.dellApplied && !returnRouteReady) {
      computedStatus = 'configured';
    } else if (transportReady && (apiExpected ? apiReachable : radiusValidated) &&
        (!site.radiusEnabled || radiusValidated) && site.status !== 'radius_pending') {
      computedStatus = 'connected';
    } else if ((pppPeerUp || wgInterfaceUp) && returnRouteReady) {
      computedStatus = 'degraded';
    } else {
      computedStatus = 'disconnected';
    }

    const observation = {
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
    };
    // An external peer stays owned by its operator. Neither configuration nor
    // cached management / RADIUS authorization is written for this diagnostic.
    if(managed){
      const current=await requireGlobalOperation(requirePermission('routers.manage'));
      if(!current.authorized || current.userId!==authCheck.userId)
        return NextResponse.json({error:'انتهى التفويض أثناء الفحص.'},{status:403});
    }
    let updated;
    if(readOnly){
      updated=await prisma.remoteSite.findFirst({where:observation.where,
        select:{id:true,status:true,updatedAt:true,dellApplied:true,radiusEnabled:true}});
      if (!updated) return NextResponse.json({error:'تغيّرت بيانات الربط. حدّث السجل وأعد الفحص.'},{status:409});
      await prisma.activityLog.create({data:{userId:authCheck.userId,username:authCheck.session.user.email||'admin',
        module:'network',action:'GATEWAY_INSPECT',description:site.onboardingMode+' / '+site.id,
        status:computedStatus==='connected'?'success':'warning'}});
    }else if(initializeBoundary){
      updated=await prisma.$transaction(async tx=>{
        const saved=await tx.remoteSite.update(observation);
        await tx.appFlag.create({data:{key:'links.accounting.'+id,createdAt:saved.updatedAt,value:site.routerId}});
        return saved;
      });
    }else updated=await prisma.remoteSite.update(observation);

    return NextResponse.json(
      {
        site: updated,
        checks: {
          ...(managed && {gateway:remote,fault}),
          observedAt,readOnly,apiPermitted,apiExpected,
          configurationSaved: true,
          dellApplied: updated.dellApplied,
          transport: directPpp ? 'ppp' : 'wireguard',
          pppPeerUp,
          wgInterfaceUp,
          handshakeAgeSec,
          handshakeFresh,
          ...(pinned&&{peerMatched:live?.peerMatched===true,rx:live?.siteRxBytes??null,tx:live?.siteTxBytes??null}),
          returnRouteReady,
          apiChecked,
          transportReady,
          apiReachable,
          radiusEnabled: updated.radiusEnabled,
          radiusValidated,
          accountingReceivedAt,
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
    log.error({ siteId: id }, 'Remote site verify error');
    return NextResponse.json({ error: 'تعذّر إكمال فحص الاتصال الحي للموقع البعيد.' }, { status: 500 });
  }
}
