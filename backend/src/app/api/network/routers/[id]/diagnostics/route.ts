import { NextRequest, NextResponse } from 'next/server';
import { localProbeBlock, supportsLocalApiChange } from '@/lib/router-api-management';
import { fieldCheck } from '@/server/services/radius/field-check';
import { readNasReceipts } from '@/server/services/session-freshness';
import { pathIssue, directConnection } from '@/server/services/network/direct-radius';
import net from 'node:net';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { evaluateNasDiagnostics, type ProbeOutcome } from '@/lib/nas-diagnostics';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { canAccessRouter } from '@/server/auth/tenant-scope';
import { inspectRouterOs, unavailableInspection } from '@/server/services/mikrotik/router-inspection';
import { decryptSecret } from '@/server/crypto/secret-vault';
import { isRadclientAvailable } from '@/server/services/radius/coa.service';
import { redactSensitiveSecrets, resolveBlastRadiusPolicy } from '@/lib/radius-security-policy';

/**
 * Independent Read-Only NAS & RADIUS Diagnostic Wizard Endpoint
 * Hadramout RADIUS — Strict API vs RADIUS Separation + Zero Production Mutation
 *
 * Performs non-destructive, read-only diagnostics across:
 *   1. MikroTik API TCP reachability
 *   2. Optional (?deep=1) read-only RouterOS inspection using strictly /print commands
 *   3. FreeRADIUS NAS client registration & secret integrity
 *   4. Accounting freshness & stale open-session audit
 *   5. CoA disconnect readiness (radclient binary availability)
 *
 * NEVER modifies any setting on production MikroTik routers or FreeRADIUS.
 */

export interface DiagnosticCheckItem {
  id: string;
  titleAr: string;
  status: 'pass' | 'warn' | 'fail' | 'untested';
  detailAr: string;
  readingState?: 'success' | 'failed' | 'unsupported';
}

function probeTcpPort(host: string, port: number, timeoutMs = 3000): Promise<ProbeOutcome> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (outcome: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(outcome);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      finish({ ok: true, latencyMs: Date.now() - startedAt, checkedAt, error: null });
    });
    socket.once('timeout', () => {
      finish({ ok: false, latencyMs: null, checkedAt, error: `انتهت مهلة الاتصال بالمنفذ ${port}` });
    });
    socket.once('error', (err) => {
      finish({ ok: false, latencyMs: null, checkedAt, error: err.message });
    });

    try { socket.connect(port, host); } catch {
      finish({ ok: false, latencyMs: null, checkedAt, error: 'بيانات اتصال المنفذ غير صالحة.' });
    }
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requirePermission('routers.view');
  if (!auth.authorized) return auth.response;

  const { id } = await context.params;
  const operatorScope = await resolveSessionOperatorScope(auth.session);
  if (!canAccessRouter(operatorScope, id)) {
    return NextResponse.json({ error: 'غير مصرح بالوصول إلى تشخيص هذا الراوتر' }, { status: 403 });
  }

  const deep = new URL(req.url).searchParams.get('deep') === '1';

  const router = await prisma.router.findUnique({
    where: { id },
    select: {
      id: true,
      name: true, updatedAt: true,
      type: true,
      nasname: true,
      ipAddress: true,
      port: true,
      username: true,
      password: true,
      secret: true, coaPort: true,
      authMode: true, isActive:true, ports:true, connection:true, vpnClientId:true,
      remoteSites:{select:{id:true,kind:true,routerOsVersion:true,onboardingMode:true,lastHandshakeAgeSec:true,lastReturnRouteOk:true,lastVerifiedAt:true,tunnelIp:true}},
    },
  });

  if (!router) {
    return NextResponse.json({ error: 'الراوتر غير موجود' }, { status: 404 });
  }

  const host = router.ipAddress || router.nasname;
  const apiPort = router.port || 8728;

  const direct=router.connection;
  const manual = direct ? !direct.managed : router.remoteSites?.some(s=>s.onboardingMode==='aws_pinned_manual') && !router.username;
  const blocked = localProbeBlock(router);
  const supported = router.type === 'mikrotik' && !manual && !blocked && router.isActive !== false;
  const nas = { nasipaddress: router.nasname };
  const [apiProbe, history, receipts, radclientReady] = await Promise.all([
    supported && host ? probeTcpPort(host, apiPort) : Promise.resolve<ProbeOutcome>({
      ok: false, latencyMs: null, checkedAt: new Date().toISOString(),
      error: blocked || (supported ? 'عنوان IP للراوتر غير مضبوط.' : router.isActive===false?'السجل معطّل.':'الجهاز لا يدعم MikroTik API.'),
    }),
    // Start and Stop can be more recent than the latest interim update.
    prisma.radacct.aggregate({
      where: nas, _max: { acctupdatetime: true, acctstarttime: true, acctstoptime: true },
    }).catch(() => null),
    readNasReceipts(prisma, [router.nasname], new Date()).catch(() => null),
    isRadclientAvailable().catch(() => null),
  ]);
  const receipt = receipts?.get(router.nasname);
  const receiptWindowMinutes = receipt?.windowMinutes ?? null;
  const activeSessionsCount = receipts ? receipt?.recent ?? 0 : null;
  const staleSessionsCount = receipts ? receipt?.unconfirmed ?? 0 : null;
  const lastAccountingPacketAt = history
    ? Object.values(history._max).reduce<Date | null>((last, stamp) => stamp && (!last || stamp > last) ? stamp : last, null)
    : null;
  const accountingIncomplete = !history || activeSessionsCount == null || staleSessionsCount == null;
  let decryptedSecret = '', decryptedPassword = '';
  try { decryptedSecret = router.secret ? decryptSecret(router.secret) : ''; } catch { /* unavailable */ }
  if (deep && supported && apiProbe.ok && router.password) {
    try { decryptedPassword = decryptSecret(router.password); } catch { /* unavailable */ }
  }
  const hasValidSecret = decryptedSecret.trim().length >= 6 && decryptedSecret !== 'secret123';
  const knownSecrets = [decryptedSecret, decryptedPassword];
  const blastPolicy = resolveBlastRadiusPolicy();

  const observedAt=new Date();
  const routerOsInspection = !deep ? null
    : !supported ? unavailableInspection(apiProbe.error||'هذا النوع لا يدعم RouterOS.', 'unsupported')
    : !apiProbe.ok ? unavailableInspection('تعذّر الوصول إلى منفذ الإدارة.')
    : !router.username || !decryptedPassword ? unavailableInspection('بيانات الدخول إلى RouterOS غير متاحة.')
    : await inspectRouterOs({ host, port: apiPort, username: router.username, password: decryptedPassword,
        expected:direct?{source:router.nasname,server:direct.serverIp,backup:direct.backupIp,
          auth:router.ports??1812,acct:direct.accountingPort,service:direct.service}:undefined }, knownSecrets);

  // Record evidence only for the same managed, authenticated path. A delayed
  // result cannot defeat a later receipt or cross an administrative edit.
  if(direct?.managed && direct.syncedAt && direct.source===router.nasname &&
    routerOsInspection?.authenticated && routerOsInspection.ok && routerOsInspection.identity &&
    routerOsInspection.accountingRemoved && !router.remoteSites?.length && !router.vpnClientId) {
    await prisma.$executeRaw`INSERT INTO session_observations(router_id,kind,read_at)
      SELECT n.id,'link-down',${observedAt} FROM nas n JOIN router_connections c ON n.id=c.routerId
      WHERE n.id=${id} AND n.updatedAt=${router.updatedAt} AND c.revision=${direct.revision}
        AND n.authMode='radius' AND n.isActive=1 AND c.managed=1
        AND NOT EXISTS(SELECT 1 FROM nas x WHERE x.id<>n.id AND (x.ipAddress=n.ipAddress OR x.nasname=n.nasname))
        AND EXISTS(SELECT 1 FROM session_observations a WHERE a.router_id=n.id AND a.kind IN ('acct-update','acct-insert','acct-stop'))
      ON DUPLICATE KEY UPDATE read_at=GREATEST(read_at,VALUES(read_at))`;
  }

  const snapshot = evaluateNasDiagnostics({
    routerId: router.id,
    routerName: router.name,
    authMode: router.authMode,
    apiProbe: supported ? apiProbe : null,
    // RADIUS Auth requires explicit radtest execution; never inferred from API TCP success
    radiusAuthProbe: null,
    lastAccountingPacketAt,
  });

  const stale = snapshot.radiusAccounting.state === 'degraded';
  const packetTime = lastAccountingPacketAt?.toLocaleString('ar-YE-u-nu-latn', { timeZone: 'Asia/Aden' });
  const incoming = routerOsInspection?.incomingCoaEnabled;
  const coaPort = routerOsInspection?.incomingCoaPort;
  const expectedPort = router.coaPort ?? 3799;
  const coaConfigured = radclientReady && incoming === true && coaPort === expectedPort;
  const checks: DiagnosticCheckItem[] = [
    {
      id: 'api_tcp',
      titleAr: 'الاتصال الشبكي بمنفذ MikroTik API',
      status: !supported ? 'untested' : apiProbe.ok ? 'pass' : 'fail',
      detailAr: apiProbe.ok
        ? `استجاب المنفذ ${apiPort} في ${apiProbe.latencyMs === 0 ? 'أقل من 1' : apiProbe.latencyMs} ملّي ثانية.`
        : redactSensitiveSecrets(apiProbe.error, knownSecrets) || `تعذر الوصول إلى المنفذ ${apiPort}.`,
    },
    {
      id: 'radius_secret',
      titleAr: 'إعداد عميل RADIUS والسر المشترك (NAS Secret)',
      status: router.authMode === 'radius' ? (hasValidSecret ? 'pass' : 'warn') : 'warn',
      detailAr:
        router.authMode !== 'radius'
          ? 'الراوتر مضبوط على الوضع المحلي وليس RADIUS المركزي.'
          : hasValidSecret
            ? `يوجد سر مخصّص في سجل NAS (${router.nasname}). لم تُختبر المطابقة على الجهاز.`
            : 'السر المشترك غير مضبوط أو يستخدم القيمة الافتراضية الضعيفة؛ يُنصح بتحديثه يدويًا.',
    },
    {
      id: 'accounting_health',
      titleAr: 'سلامة حزم المحاسبة والجلسات النشطة',
      status: accountingIncomplete ? 'fail' : !lastAccountingPacketAt ? 'untested'
        : stale || staleSessionsCount > 0 ? 'warn' : 'pass',
      detailAr: [
        !history ? 'تعذّرت قراءة سجل المحاسبة.'
          : packetTime ? `آخر حزمة مسجّلة في ${packetTime} بتوقيت عدن.` : 'لا توجد حزم محاسبة مسجّلة.',
        stale ? 'وقت الحزمة خارج نافذة آخر 30 دقيقة.' : '',
        activeSessionsCount == null ? 'تعذّر عدّ الجلسات.' : `جلسات بتحديث حديث ${activeSessionsCount}.`,
        staleSessionsCount == null ? 'تعذّر عدّ الجلسات غير المؤكدة.' :
          staleSessionsCount ? `استُبعدت ${staleSessionsCount} جلسة بلا إيصال حديث من الخادم ضمن مهلة الخدمة (${receipt?.minWindowSeconds}–${receipt?.maxWindowSeconds} ثانية).` : '',
      ].filter(Boolean).join(' '),
    },
    {
      id: 'coa_readiness',
      titleAr: 'إعدادات الفصل الفوري (CoA / Disconnect)',
      status: !radclientReady ? 'fail' : coaConfigured ? 'pass' : incoming == null ? 'untested' : 'warn',
      detailAr: radclientReady == null ? 'تعذّر التحقق من أداة radclient.'
        : !radclientReady ? 'أداة radclient غير متوفرة على الخادم.'
        : incoming === false ? 'الاستقبال معطّل على الجهاز.'
        : incoming == null ? 'أداة radclient متوفرة. لم يتأكد استقبال الأوامر على الجهاز.'
        : !coaPort ? 'الاستقبال مفعّل دون رقم منفذ مؤكّد.'
        : coaPort !== expectedPort ? `منفذ الاستقبال في الراوتر ${coaPort} يختلف عن المنفذ المسجّل في النظام ${expectedPort}.`
        : `الاستقبال مفعّل على المنفذ ${coaPort}. لم يُرسل أمر فصل.`,
    },
    {
      id: 'blastradius_policy',
      titleAr: 'سياسة أمان حزم RADIUS (Message-Authenticator / BlastRADIUS)',
      status: blastPolicy.hardened ? 'pass' : 'warn',
      detailAr: blastPolicy.recommendationAr,
    },
  ];

  let summary = manual?'الإدارة غير مطلوبة للربط اليدوي.':!supported ? apiProbe.error||'هذا الجهاز لا يدعم تشخيص RouterOS.'
    : apiProbe.ok ? 'منفذ الإدارة قابل للوصول. لم تُختبر مصادقة API.'
    : 'تعذّر الاتصال بمنفذ الإدارة.';
  if (routerOsInspection && !manual) {
    summary = routerOsInspection.error || 'نجحت قراءات RouterOS الأربع.';
    checks.push({
      id: 'routeros_readonly', titleAr: 'قراءات RouterOS',
      status: routerOsInspection.ok ? 'pass' : routerOsInspection.completed ? 'warn'
        : routerOsInspection.state === 'unsupported' ? 'untested' : 'fail',
      detailAr: summary,
    });
    const readings = routerOsInspection.readings.map((reading): DiagnosticCheckItem => {
      return {
        id: 'routeros_' + reading.id, readingState: reading.state, titleAr: reading.titleAr, detailAr: reading.detailAr,
        status: reading.state === 'success' ? 'pass' : reading.state === 'unsupported' ? 'untested' : 'fail',
      };
    });
    checks.unshift({
      id: 'routeros_version', titleAr: 'إصدار RouterOS',
      status: routerOsInspection.version ? 'pass' : 'untested',
      detailAr: routerOsInspection.version
        ? `RouterOS ${routerOsInspection.version} · تحقّق من إمكانات الجهاز قبل تفعيل أي خدمة.`
        : 'لم تُقرأ النسخة. يمكن متابعة فحص المحاسبة بصورة مستقلة.',
    }, ...readings, ...routerOsInspection.observations);
  }
  if (accountingIncomplete) summary += ' بيانات المحاسبة غير مكتملة.';
  else if (stale) summary += ' بيانات المحاسبة خارج نافذة الحداثة.';
  summary += ' لم تُختبر مصادقة RADIUS أو عملية الفصل.';

  const recent = new Date(Date.now()-15*60_000);
  const config=direct && directConnection.safeParse({method:direct.method,service:direct.service,
    serverIp:direct.serverIp,backupIp:direct.backupIp||undefined,sharedBackupConfirmed:true,
    authPort:router.ports,accountingPort:direct.accountingPort});
  const network = await requirePermission('network.view');
  const manager = operatorScope.isGlobal && supportsLocalApiChange(router)
    ? await requirePermission('routers.manage') : null;
  const canObserve = network.authorized && network.userId === auth.userId;
  const historyFields={id:true,intent:true,state:true,createdAt:true,updatedAt:true,actorId:true,expiresAt:true} as const;
  const [traffic, historyRows, returnIssue] = await Promise.all([
    canObserve ? fieldCheck(prisma,id,[router.nasname],+recent).catch(()=>null) : null,
    prisma.routerProvision.findMany({where:{routerId:id},orderBy:{createdAt:'desc'},take:20,
      select:historyFields}).catch(()=>null),
    config?.success ? pathIssue(config.data,host,router.nasname,expectedPort) : null,
  ]);
  // Later previews must not push a pending recovery out of the visible log.
  if(operatorScope.isGlobal&&historyRows?.length===20){
    const pending=await prisma.routerProvision.findFirst({where:{routerId:id,actorId:auth.userId,intent:'local-hotspot',
      state:{in:['LAN_RUNNING','LAN_REVIEW','LAN_RECOVERABLE']},expiresAt:{gt:new Date()}},
      orderBy:{updatedAt:'desc'},select:historyFields}).catch(()=>null);
    if(pending&&!historyRows.some(item=>item.id===pending.id))historyRows.push(pending);
  }
  // The guided round reads the oldest 30 in order. Never present a truncated round as current.
  const latest=traffic?.truncated ? undefined : traffic?.samples.at(-1);
  // Only disclose a packet already scoped to this NAS by fieldCheck. Never
  // associate a different client's request on the strength of a declared IP.
  const sample=latest?.source===router.nasname&&router.nasname ? latest : undefined;
  const fromNas=!!sample;
  const packetEvidence={
    state:!traffic||traffic.truncated?'UNAVAILABLE':fromNas?'OBSERVED':'NOT_SEEN',
    declared:fromNas&&typeof sample?.differentAddress==='boolean'?
      (sample.differentAddress?'DIFFERENT':'MATCH'):'UNKNOWN',
    ...(fromNas&&{source:router.nasname}),
  };
  const authState=!traffic||traffic.truncated?'تعذر التحقق':!sample||sample.status==='pending'?'لم يتم اختباره':
    sample.status==='rejected'?'متصل جزئيًا':'يعمل';
  const site=router.remoteSites?.[0];
  const directPpp=site?.kind==='v6_l2tp' && site.onboardingMode.startsWith('aws_');
  const observedAge=site?.lastVerifiedAt ? (Date.now()-site.lastVerifiedAt.getTime())/1000 : null;
  const fresh=observedAge!==null && observedAge>=0 && observedAge<=180;
  const handshake=site?.lastHandshakeAgeSec;
  const handshakeValid=fresh && handshake!=null && handshake>=0 && handshake+observedAge<=180;
  const tunnel=direct || (!site&&!router.vpnClientId)?'غير مطلوب'
    : !site || !fresh?'لم يتم اختباره'
    : !site.lastReturnRouteOk?'تعذر التحقق'
    : directPpp?'متصل جزئيًا':!handshakeValid?'تعذر التحقق'
    : site.kind==='v6_l2tp'?'متصل جزئيًا':'يعمل';
  // A PPP peer or a handshake on the hybrid server leg does not prove IPsec on the router.
  const tunnelNote=!direct && site?.kind==='v6_l2tp'
    ? tunnel!=='متصل جزئيًا'?'افحص مسار العودة وحماية IPsec على طرفي نفق L2TP.'
      : directPpp?'تأكد مسار PPP فقط. تحقق من حماية IPsec على الطرفين.'
      :'تأكد مسار الخادم إلى البوابة فقط. تحقق من نفق L2TP/IPsec في الفرع.'
    : null;
  return NextResponse.json({
    success: true,
    data: {
      ...snapshot,
      connectionReport:{
        id,name:router.name,source:router.nasname,host,active:router.isActive,ports:[router.ports,direct?.accountingPort??1813,expectedPort],
        connection:direct,method:direct?.method||site?.kind||(router.vpnClientId?'VPN':'سجل سابق'),
        registration:!router.isActive?'متوقف':!hasValidSecret||router.authMode!=='radius'?'يحتاج إلى إعداد':
          direct?(direct.syncedAt?'يعمل':'يحتاج إلى إعداد'):'لم يتم اختباره',
        route:config?.success?(returnIssue?'تعذر التحقق':'يعمل'):'لم يتم اختباره',returnIssue,
        tunnel,tunnelNote,declaredVersion:direct?.version||site?.routerOsVersion||null,
        site,authState,packetEvidence,decision:sample?.decision,observedAt:sample?.time,
        accounting:sample?.label||(!traffic?'تعذر التحقق':traffic.truncated?'نافذة مزدحمة. ابدأ جولة ميدانية أقصر.':'لا توجد عينة مطابقة في آخر ١٥ دقيقة'),ack:sample?.ack,
        accountingTime:sample?.lastReading??null, lastNasAccountingAt:lastAccountingPacketAt,
        attemptStatus:sample?.status??null, sessions:activeSessionsCount,stale:staleSessionsCount,
        lastReceipt:receipt?.lastReceipt??null, receiptWindowMinutes,
        minWindowSeconds:receipt?.minWindowSeconds??null,maxWindowSeconds:receipt?.maxWindowSeconds??null,
        managementHint:manual?'لا يلزم حساب إدارة لاختبار الكروت.':blocked||(!supported?apiProbe.error:
          !apiProbe.ok?'تحقق من مسار الإدارة والمنفذ المسموح لخادم اللوحة. افحص الراديوس بشكل مستقل.':
          !deep?'استجاب المنفذ فقط. استخدم الفحص الشامل للتحقق من دخول الإدارة.':
          !routerOsInspection?.authenticated&&direct?'راجع شهادة API-SSL وعنوان الإدارة والحساب. لا تغيّر سر الراديوس بسبب فشل الإدارة.':
          routerOsInspection?.error||'نجحت قراءة الإعدادات. تحقّق من وصول المصادقة والمحاسبة بصورة مستقلة.'),
        management:manual?'غير مطلوب':!supported?'غير مدعوم':!apiProbe.ok?'تعذر التحقق':
          !deep?'لم يتم اختباره':routerOsInspection?.ok?'يعمل':routerOsInspection?.authenticated?'متصل جزئيًا':'تعذر التحقق',
        apiManagement:manager?.authorized && manager.userId===auth.userId ? {expectedUpdatedAt:router.updatedAt} : null,
        localProfiles:!!(operatorScope.isGlobal&&supported&&router.isActive&&router.authMode==='radius'&&
          router.username&&router.password&&!site&&!router.vpnClientId&&router.ports===1812&&
          (!direct||(direct.managed&&['LAN_DIRECT','PRIVATE_ROUTED'].includes(direct.method)&&['hotspot','ppp','both'].includes(direct.service)&&!direct.backupIp&&
            direct.accountingPort===1813&&direct.syncedAt&&router.port===8729))),
        tcp:supported?apiProbe.ok:null, version:routerOsInspection?.version||null,
        history:historyRows?.map(({actorId,expiresAt,...item})=>({...item,
          ...(['LAN_APPLIED','LAN_RECOVERABLE'].includes(item.state)&&
            {canUndo:operatorScope.isGlobal&&actorId===auth.userId&&expiresAt>new Date()}),
          ...(['LAN_REVIEW','LAN_RUNNING'].includes(item.state)&&
            {canReview:operatorScope.isGlobal&&actorId===auth.userId&&expiresAt>new Date()})}))??null,
      },
      readOnly: true,
      noProductionMutation: true,
      checkedAt: new Date().toISOString(),
      api: {
        ...snapshot.api,
        state: !supported ? 'untested' : !apiProbe.ok ? 'disconnected' : !deep ? 'untested'
          : routerOsInspection?.ok ? 'connected' : 'degraded',
        tcpReachable: supported ? apiProbe.ok : null,
        error: routerOsInspection?.error ?? snapshot.api.error,
        lastSuccessAt: routerOsInspection?.ok ? new Date().toISOString() : null,
        authenticationVerified: Boolean(routerOsInspection?.authenticated),
      },
      radiusAccounting: {
        ...snapshot.radiusAccounting, evidence: 'stored-packet-history',
        state: !history ? 'untested' : accountingIncomplete || staleSessionsCount ? 'degraded' : snapshot.radiusAccounting.state,
        error: accountingIncomplete ? 'تعذّرت قراءة بعض بيانات المحاسبة.' : snapshot.radiusAccounting.error,
        activeSessionsCount, staleSessionsCount,
      },
      coa: {
        state: !radclientReady ? 'unavailable' : coaConfigured ? 'configured' : incoming === false ? 'disabled' : 'untested',
        radclientAvailable: radclientReady,
        incomingCoaEnabled: incoming ?? null, incomingCoaPort: coaPort ?? null,
        error: radclientReady ? null : 'تعذّر تأكيد توفر radclient على الخادم.',
      },
      routerOsInspection, checks, overallSummaryAr: summary,
    },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
