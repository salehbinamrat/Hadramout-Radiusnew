import { presencePlan, activeAddresses, samplePlan, summarizeCoverage } from '@/server/services/presence';
import { sessionDisconnectReason } from '@/server/services/radius/target';
import { hasAnyPermission } from '@/server/auth/permissions';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { radiusTargetsForScope } from '@/server/services/radius/access-policy';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { buildPppoeScopeWhere, intersectRouterScope } from '@/server/auth/tenant-scope';
import { readSessionHistory } from '@/server/services/radius/session-page';
import { readLiveSessionPage } from '@/server/services/live-sessions';
import { localAccountKey } from '@/server/services/mikrotik/display-sampler';
import { lastSessionObservations } from '@/server/services/session-sync-report';
import { parseUptime } from '@/server/services/mikrotik/active-sessions.service';

// ─── Formatting helpers ─────────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / Math.pow(1024, exponent);
  return `${value.toFixed(2)} ${units[exponent]}`;
}

function formatDuration(seconds: number): string {
  if (!seconds) return '0s';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${remainingSeconds}s`;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

// ─── GET handler: list active sessions from RADIUS (radacct) ────────────────

export async function GET(request: NextRequest) {
  const authCheck = await requirePermission('sessions.view');
  if (!authCheck.authorized) return authCheck.response;

  const operatorScope = await resolveSessionOperatorScope(authCheck.session);
  if (operatorScope.isDenied) {
    return NextResponse.json({ error: 'ليس لديك صلاحية عرض الجلسات.' }, { status: 403 });
  }

  try {
    const searchParams = request.nextUrl.searchParams;
    const requestedType = searchParams.get('type');
    const type = requestedType === 'pppoe' || requestedType === 'hotspot' ? requestedType : null;
    const routerId = searchParams.get('routerId')==='all'?null:searchParams.get('routerId');
    const routerScope = intersectRouterScope(operatorScope, routerId, 'id');
    if (!routerScope.allowed) {
      return NextResponse.json({ error: 'ليس لديك صلاحية عرض جلسات هذه الشبكة.' }, { status: 403 });
    }
    const search = searchParams.get('search');
    const page = Math.min(100000,Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1));
    const limit = Math.min(500,Math.max(1, Number.parseInt(searchParams.get('limit') || '100', 10) || 100));
    const offset = (page-1)*limit;
    const customerScope = buildPppoeScopeWhere(operatorScope,routerId);
    const cardScope = intersectRouterScope(operatorScope,routerId);
    // ── 1. Get active routers (for NAS IP → router mapping) ─────────────────
    const routerWhere: any = { ...(routerScope.where as Record<string, unknown>) };

    const routers = await prisma.router.findMany({
      where: routerWhere,
      select: {
        id: true,
        name: true,
        nasname: true,
        ipAddress: true,
        authMode: true,
        isActive: true,
      },
    });

    const routerByNasIp = new Map([...await radiusTargetsForScope(prisma, routers)].map(([ip,r])=>[ip,{id:r.id,name:r.name}]));
    const nasIpList = [...routerByNasIp.keys()];
    if (searchParams.get('historyOnly') === '1') {
      const totals = await readSessionHistory(prisma, operatorScope, routerId, nasIpList);
      return NextResponse.json({ allTimeStats: {
        ...totals,
        totalBandwidthFormatted: formatBytes(totals.totalBandwidth),
        totalDurationFormatted: formatDuration(totals.totalDuration),
      } });
    }
    const measuredAt=new Date();
    const plan=await presencePlan(prisma,routers,measuredAt);
    const radius = await readLiveSessionPage(prisma,operatorScope,routerId,activeAddresses(plan),type,search,offset,limit,measuredAt);
    const activeSessions = radius.rows;
    // ── 3. Determine session types ──────────────────────────────────────────
    // Look up all usernames in pppoeUser and hotspotVoucher
    const allUsernames = [...new Set(activeSessions.map((s) => s.username))];

    const control = operatorScope.role==='SUPER_ADMIN' ||
      await hasAnyPermission(authCheck.userId,['customers.isolate','network.edit']).catch(()=>false);
    const [pppoeUsers, hotspotVouchers, openIds] = await Promise.all([
      prisma.pppoeUser.findMany({
        where: { ...customerScope.where, username: { in: allUsernames } },
        select: {
          id: true,
          username: true, routerId:true, createdAt:true,
          customerId: true,
          name: true,
          phone: true,
          profile: { select: { name: true } },
          area: { select: { id: true, name: true } },
        },
      }),
      prisma.hotspotVoucher.findMany({
        where: { ...cardScope.where, code: { in: allUsernames } },
        select: {
          id: true,
          code: true, routerId:true, createdAt:true,
          status: true,
          batchCode: true,
          firstLoginAt: true,
          expiresAt: true,
          agent: { select: { id: true, name: true } },
          profile: { select: { name: true } },
          router: { select: { id: true, name: true } },
        },
      }),
      // Count collisions once for the page, including rows on other pages.
      // Only keys are read here. No credentials outside inventory scope.
      control && activeSessions.length ? prisma.radacct.findMany({
        where:{acctstoptime:null,nasipaddress:{in:nasIpList},
          acctsessionid:{in:[...new Set(activeSessions.map(a=>a.acctsessionid))]}},
        select:{nasipaddress:true,acctsessionid:true},
      }) : [],
    ]);
    const keyFor = (id:string,session:string)=>JSON.stringify([id,session.toLowerCase()]);
    const idCounts = new Map<string,number>();
    for (const row of openIds) {
      const router = routerByNasIp.get(row.nasipaddress);
      if (!router) continue;
      const key=keyFor(router.id,row.acctsessionid);
      idCounts.set(key,(idCounts.get(key)??0)+1);
    }

    const pppoeByUsername = new Map(pppoeUsers.map((u) => [u.username, u]));
    const voucherByCode = new Map(hotspotVouchers.map((v) => [v.code, v]));

    const nowUtc = Date.now();
    const now = nowUtc;

    // Only show sessions for users registered in the database.
    // Sessions where the username is not in pppoeUser OR hotspotVoucher are
    // from unregistered/ghost users and must be excluded from all views.
    let allSessions = [...activeSessions
      .filter((acct) => pppoeByUsername.has(acct.username) || voucherByCode.has(acct.username) || routerByNasIp.has(acct.nasipaddress))
      .map((acct) => {
      const pppoeUser = pppoeByUsername.get(acct.username);
      const voucher = voucherByCode.get(acct.username);
      const sessionType: 'pppoe' | 'hotspot' = pppoeUser ? 'pppoe' : 'hotspot';

      const effectiveStartTime = acct.acctstarttime?.toISOString() ?? null;
      const elapsedMs = acct.acctstarttime ? (acct.acctupdatetime?.getTime() ?? now) - acct.acctstarttime.getTime() : 0;
      const duration = acct.acctsessiontime ?? Math.max(0, Math.floor(elapsedMs / 1000));

      // Use radacct bytes (updated by Interim-Update packets from router)
      const uploadBytes   = Number(acct.acctinputoctets  ?? 0);
      const downloadBytes = Number(acct.acctoutputoctets ?? 0);
      const router = routerByNasIp.get(acct.nasipaddress) || { id: 'unknown', name: acct.nasipaddress };
      const disconnectReason = sessionDisconnectReason(control,
        idCounts.get(keyFor(router.id,acct.acctsessionid))===1,router.id,acct,pppoeUser,voucher);
      return {
        disconnectAllowed: disconnectReason===null, disconnectReason,
        id: String(acct.radacctid),
        // A serving operator can count a roaming session without learning
        // a login credential belonging to someone else's inventory.
        username: pppoeUser || voucher ? acct.username : 'كرت مشترك',
        sessionId: acct.acctsessionid,
        type: sessionType,
        nasIpAddress: acct.nasipaddress,
        framedIpAddress: acct.framedipaddress || null,
        macAddress: acct.callingstationid || '',
        calledStationId: acct.calledstationid || '-',
        startTime: effectiveStartTime,
        lastUpdate: acct.receivedAt?.toISOString() ?? null,
        duration,
        durationFormatted: formatDuration(duration),
        uploadBytes,
        downloadBytes,
        totalBytes: uploadBytes + downloadBytes,
        uploadFormatted: formatBytes(uploadBytes),
        downloadFormatted: formatBytes(downloadBytes),
        totalFormatted: formatBytes(uploadBytes + downloadBytes),
        router: { id: router.id, name: router.name },
        user:
          sessionType === 'pppoe' && pppoeUser
            ? {
                id: pppoeUser.id,
                customerId: pppoeUser.customerId ?? null,
                name: pppoeUser.name,
                phone: pppoeUser.phone,
                profile: pppoeUser.profile?.name ?? null,
                area: pppoeUser.area ?? null,
              }
            : null,
        voucher:
          sessionType === 'hotspot' && voucher
            ? {
                id: voucher.id,
                status: voucher.status,
                profile: voucher.profile?.name ?? null,
                batchCode: voucher.batchCode,
                expiresAt: voucher.expiresAt
                  ? new Date(voucher.expiresAt).toISOString()
                  : null,
                agent: voucher.agent
                  ? { id: voucher.agent.id, name: voucher.agent.name }
                  : null,
              }
            : null,
        dataSource: 'radius',
      };
    })];

    // Reapply the operator's branch to each read, including cache hits.
    const localRouters = routers.filter(r => r.authMode === 'local');
    const localRouterNames = new Map(localRouters.map(r => [r.id, r.name]));
    const { sessions: local, freshness } = await samplePlan(plan,type);
    const localNames = [...new Set(local.filter(s => s.type === 'pppoe').map(s => s.username))];
    const details = [];
    for (let i = 0; i < localNames.length; i += 1000) {
      const users = await prisma.pppoeUser.findMany({
        where: { ...customerScope.where, routerId: { in: [...localRouterNames.keys()] }, username: { in: localNames.slice(i, i + 1000) } },
        select: { id:true,username:true,routerId:true,customerId:true,name:true,phone:true,profile:{select:{name:true}},area:{select:{id:true,name:true}} },
      });
      details.push(...users);
    }
    const byLocal = new Map(details.map(u => [localAccountKey(u), u]));
    const [pppoe, hotspot] = await Promise.all((['pppoe','hotspot'] as const).map(kind =>
      lastSessionObservations(kind, freshness.observations.filter(o => o.type === kind && o.status !== 'ready').map(o => o.routerId))
    ));
    const observations = freshness.observations.map(o => ({
      ...o, name: localRouterNames.get(o.routerId),
      lastReadAt: o.status === 'ready' ? o.sampledAt : (o.type === 'pppoe' ? pppoe : hotspot).get(o.routerId) ?? o.sampledAt,
    }));
    const radiusRows = allSessions.length;
    for (const ms of local) {
      const pppoeUser = ms.type === 'pppoe' ? byLocal.get(localAccountKey(ms)) : undefined;
      if (operatorScope.allowedAreaId && !pppoeUser) continue;

      // Determine session type from MikroTik source type, not from DB
      // registration. A PPPoE session from MikroTik is PPPoE even if the
      // user is not registered in our pppoeUser table (local-auth router).
      const sessionType = ms.type === 'pppoe' ? 'pppoe' : 'hotspot';
      const duration = parseUptime(ms.uptime);
      // pppoe-in interface: rx-byte = from client = upload, tx-byte = to client = download
      const uploadBytes = ms.rxBytes;
      const downloadBytes = ms.txBytes;

      // Use a unique ID that includes sessionId/MAC to distinguish
      // multiple sessions from the same username (different devices).
      const uniqueSuffix = ms.sessionId || ms.macAddress || ms.ipAddress || '';
      const disconnectReason = !control ? 'لا تملك صلاحية فصل الجلسات.'
        : !ms.sessionId || !/^\*[0-9a-f]+$/i.test(ms.sessionId) ? 'تعذّر تحديد جلسة محلية للفصل.' : null;
      allSessions.push({
        disconnectAllowed: disconnectReason===null, disconnectReason,
        id: `mt-${ms.routerId}-${ms.username}-${uniqueSuffix}`,
        username: ms.username,
        sessionId: ms.sessionId ? 'local:'+[ms.routerId,sessionType,ms.sessionId,ms.username].map(encodeURIComponent).join(':') : '',
        type: sessionType,
        nasIpAddress: '',
        framedIpAddress: ms.ipAddress,
        macAddress: ms.macAddress || '-',
        calledStationId: '-',
        startTime: new Date(Date.parse(ms.sampledAt) - duration * 1000).toISOString(),
        lastUpdate: ms.sampledAt,
        duration,
        durationFormatted: formatDuration(duration),
        uploadBytes,
        downloadBytes,
        totalBytes: uploadBytes + downloadBytes,
        uploadFormatted: formatBytes(uploadBytes),
        downloadFormatted: formatBytes(downloadBytes),
        totalFormatted: formatBytes(uploadBytes + downloadBytes),
        router: { id: ms.routerId, name: localRouterNames.get(ms.routerId) ?? ms.routerName },
        user: sessionType === 'pppoe' && pppoeUser ? {
          id: pppoeUser.id,
          customerId: pppoeUser.customerId ?? null,
          name: pppoeUser.name,
          phone: pppoeUser.phone,
          profile: pppoeUser.profile?.name ?? null,
          area: pppoeUser.area ?? null,
        } : null,
        voucher: null,
        dataSource: 'mikrotik',
      });
    }

    const q = search?.toLowerCase();
    const localSessions = allSessions.slice(radiusRows).filter(s=> (!type || type===s.type)
      && (!q || [s.username,s.framedIpAddress,s.macAddress,s.user?.name,s.user?.phone].some(v=>v?.toLowerCase().includes(q))));
    localSessions.sort((a,b)=>a.id.localeCompare(b.id));
    const stats = {
      total:radius.total+localSessions.length,
      uniqueAccounts: radius.uniqueAccounts + new Set(localSessions.map(s=>JSON.stringify([s.router.id,s.type,s.username]))).size,
      pppoe:radius.pppoe+localSessions.filter(s=>s.type==='pppoe').length,
      hotspot:radius.hotspot+localSessions.filter(s=>s.type==='hotspot').length,
      totalUpload:radius.upload+localSessions.reduce((n,s)=>n+s.uploadBytes,0),
      totalDownload:radius.download+localSessions.reduce((n,s)=>n+s.downloadBytes,0),
    };
    const totalBandwidth=stats.totalUpload+stats.totalDownload;
    const localOffset=Math.max(0,offset-radius.total);
    const paginatedSessions=allSessions.slice(0,radiusRows).concat(localSessions.slice(localOffset,localOffset+limit-radiusRows));

    const coverage = summarizeCoverage(plan,freshness,measuredAt,type);
    return NextResponse.json({
      sessions: paginatedSessions,
      coverage: {...coverage,confirmedSessions:coverage.canCount?stats.total:null,unconfirmed:radius.receipts?.unconfirmed??0},
      stats: {
        ...stats,
        totalBandwidth,
        totalUploadFormatted: formatBytes(stats.totalUpload),
        totalDownloadFormatted: formatBytes(stats.totalDownload),
        totalBandwidthFormatted: formatBytes(totalBandwidth),
      },
      allTimeStats: null,
      freshness: { ...freshness, coverage, observations, radiusReceipts: radius.receipts },
      pagination: {
        page,
        limit, total: stats.total,
        totalPages: Math.max(1, Math.ceil(stats.total / limit)),
      },
      mode: 'radius',
    });
  } catch (error) {
    logError('[Sessions API] Failed to list active sessions', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
