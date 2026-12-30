import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireRouterOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client';
import { radiusServerAddress, routerOsSecret, usableRadiusIPv4 } from '@/server/network/radius-endpoint';
import { directConnection, pathIssue, safeNasKey } from '@/server/services/network/direct-radius';
import { decryptSecret } from '@/server/crypto/secret-vault';
import { resolveBlastRadiusPolicy } from '@/lib/radius-security-policy';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authCheck = await requireRouterOperation(requirePermission('routers.manage'), params);
  if (!authCheck.authorized) return authCheck.response;
  try {
    const { id: routerId } = await params;

    const router = await prisma.router.findUnique({
      where: { id: routerId },
      include: {
        connection:true,
        remoteSites: { select: { onboardingMode:true, radiusEnabled:true, nasSourceIp:true,
          hubTunnelIp:true, dellTunnelIp:true, status:true } },
        vpnClient: {
          include: {
            vpnServer: true,
          },
        },
      },
    });

    if (!router || router.id !== routerId) {
      return NextResponse.json({ error: 'Router not found' }, { status: 404 });
    }

    if (!router.isActive || router.authMode === 'local') {
      return NextResponse.json({error:'يلزم راوتر نشط في وضع RADIUS. عند الرجوع للوضع المحلي استعد إعدادات الخدمة السابقة من نسختك.'},{status:409});
    }
    const body = await request.json().catch(()=>null);
    const service = body?.service;
    const server = body?.server;
    const profile = body?.profile;
    const safeName = (v:unknown):v is string => typeof v==='string' && v===v.trim() && /^[a-zA-Z0-9_. -]{1,64}$/.test(v);
    if (service==='hotspot' ? !safeName(server)||!safeName(profile) :
        service!=='ppp'||body?.confirmPpp!==true) {
      return NextResponse.json({error:'حدد خادم الهوتسبوت وملف التعريف بأسماء إنجليزية سليمة، أو أكد إعداد PPP.'},{status:400});
    }
    const direct=router.connection;
    if(direct && (direct.source!==router.nasname || !direct.syncedAt || router.remoteSites?.length ||
        (direct.service!=='both' && direct.service!==service)))
      return NextResponse.json({error:'راجع المصدر ومزامنة NAS والخدمة المختارة قبل إنشاء السكربت.'},{status:409});
    let radiusServerIp = direct?.serverIp ?? radiusServerAddress();
    const aws = ['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'');
    const sites = router.remoteSites ?? [];
    const site = sites[0];
    if (sites.length > 1 || (site && (!site.radiusEnabled || site.status === 'radius_pending' ||
        site.nasSourceIp !== router.nasname || (aws && !site.onboardingMode.startsWith('aws_'))))) {
      return NextResponse.json({error:'راجع ربط الموقع ونمط التشغيل وأكمل مزامنة RADIUS أولًا.'},{status:409});
    }
    const serviceIp = site?.onboardingMode.startsWith('aws_') ? site.hubTunnelIp : site?.dellTunnelIp;
    if (!direct && aws && (!radiusServerIp || (serviceIp && serviceIp !== radiusServerIp))) {
      return NextResponse.json({error:'حدّد عنوان خدمة RADIUS الخاص على واجهة AWS وتحقق من تطابق عنوان الموقع.'},{status:409});
    }
    if (serviceIp) radiusServerIp = serviceIp;
    let nasSrcAddress = router.nasname;
    if (!direct && router.vpnClientId && !router.vpnClient) {
      return NextResponse.json({ error: 'راجع ربط عميل VPN بهذا الراوتر.' }, { status: 409 });
    }
    if (!direct && router.vpnClientId && router.vpnClient) {
      // Router terhubung via VPN Client
      const vpnType = (router.vpnClient.vpnType || '').toUpperCase()

      // Only legacy VPN records infer a gateway from a subnet or a peer.
      if (!aws && !site && vpnType === 'WIREGUARD') {
        // WireGuard VPS mode: RADIUS server = VPS gateway IP (x.x.x.1)
        // Derived from the VPN server's subnet (e.g. 10.200.0.0/24 → 10.200.0.1)
        const subnet = router.vpnClient.vpnServer?.subnet || ''
        radiusServerIp = subnet.replace(/\.\d+\/\d+$/, '.1')
      } else if (!aws && !site) {
        // PPP VPN: RADIUS server = VPN IP of the client marked as isRadiusServer
        const radiusServerVpn = await prisma.vpnClient.findFirst({
          where: { isRadiusServer: true, vpnServerId: router.vpnClient.vpnServerId },
        })
        if (!radiusServerVpn) return NextResponse.json({error:'حدّد خادم RADIUS في شبكة VPN نفسها.'},{status:409});
        radiusServerIp = radiusServerVpn.vpnIp;
      }

      // src-address = VPN IP of this NAS router so FreeRADIUS can match nasname
      nasSrcAddress = router.vpnClient.vpnIp || '';
    }
    if (!usableRadiusIPv4(radiusServerIp) || !usableRadiusIPv4(nasSrcAddress) || radiusServerIp === nasSrcAddress) {
      return NextResponse.json({ error: 'حدّد عنواني IPv4 مختلفين لخادم RADIUS ومصدر NAS يمكن الوصول إليهما عبر الشبكة.' }, { status: 400 });
    }
    if (router.nasname !== nasSrcAddress) {
      return NextResponse.json({ error: 'عنوان عميل VPN يختلف عن NAS. تحقق من مصدر الحزم وترجمة العناوين قبل توليد إعداد تلقائي.' }, { status: 409 });
    }
    const local=direct && ['LAN_DIRECT','PRIVATE_ROUTED'].includes(direct.method);
    const key=decryptSecret(router.secret || '');
    if(local){
      if(router.vpnClientId||!safeNasKey(key))
        return NextResponse.json({error:'راجع ارتباط VPN السابق والسر المحلي في سجل الراوتر.'},{status:409});
      const plan=directConnection.safeParse({method:direct.method,service:direct.service,
        serverIp:direct.serverIp,backupIp:direct.backupIp??undefined,sharedBackupConfirmed:true,
        authPort:router.ports,accountingPort:direct.accountingPort});
      if(!plan.success)return NextResponse.json({error:'راجع عناوين الراديوس والمنافذ المسجلة.'},{status:409});
      const issue=await pathIssue(plan.data,router.ipAddress,nasSrcAddress,router.coaPort);
      if(issue)return NextResponse.json({error:issue},{status:409});
    }
    const radiusSecret = routerOsSecret(key);
    if (!radiusSecret) {
      return NextResponse.json(
        { error: 'السر المشترك (RADIUS Secret) غير مضبوط أو ضعيف؛ يرجى تعيين سر قوي في إعدادات الراوتر قبل التهيئة.' },
        { status: 400 }
      );
    }
    const radiusAuthPort = router.ports ? parseInt(router.ports.toString()) : 1812;
    const radiusAcctPort = direct?.accountingPort ?? 1813;
    const radiusCOAPort = router.coaPort || 3799;
    const { requireMessageAuthenticator } = resolveBlastRadiusPolicy();
    const compatibilityNote = requireMessageAuthenticator === 'no'
      ? 'استخدم شبكة إدارة معزولة. راجع دعم Message-Authenticator في الراوتر والخادم قبل التفعيل.'
      : `سياسة Message-Authenticator على الخادم ${requireMessageAuthenticator}. تحقق من دعم الراوتر ومطابقة الإعداد قبل التطبيق. لا تخفّض الحماية لتجاوز رفض المصادقة.`;

    if (!Number.isInteger(radiusAuthPort)||radiusAuthPort<1||radiusAuthPort>65535)
      return NextResponse.json({error:'منفذ مصادقة غير صالح.'},{status:400});

    // The preview never mutates SQL or RouterOS. Reject shared profiles and
    // pre-existing destinations instead of changing another operator's entry.
    const hotspot = service==='hotspot';
    const preconditions = hotspot ? [
      `:local hrProfile [/ip hotspot profile find where name="${profile}"]`,
      ':if ([:len $hrProfile] != 1) do={ :error "Unknown HotSpot profile" }',
      `:if ([:len [/ip hotspot find where name="${server}" and profile="${profile}"]] != 1) do={ :error "Check HotSpot server and profile" }`,
      `:if ([:len [/ip hotspot find where profile="${profile}"]] != 1) do={ :error "Shared HotSpot profile" }`,
    ] : [];
    const selector = hotspot ? ` called-id="${server}"` : '';
    // With both services, each explicitly approved scope gets its own selector.
    const matchService=direct?.service==='both'?' and service~"'+service+'"':'';
    const checks = local ? [
      `:if ([:len [/ip address find where disabled=no and invalid=no and address~"^${nasSrcAddress.split('.').join('[.]')}/"]] != 1) do={ :error "Verify active NAS source address" }`,
      `:if ([:len [/radius find where service~"${service}"]] > 0) do={ :error "Review existing RADIUS service and priority" }`,
    ] : [];
    const script = [
      '{', ...preconditions,
      '# Enter the NAS secret locally between the quotes before running.',
      ':local hrSecret ""',
      local ? ':if ([:len $hrSecret] < 16 || [:len $hrSecret] > 96) do={ :error "Set the NAS secret locally before applying" }'
        : ':if ([:len $hrSecret] < 6) do={ :error "Set the NAS secret locally before applying" }',
      ...checks,
      `:if ([:len [/radius find where address=${radiusServerIp}${matchService}]] > 0) do={ :error "Review existing RADIUS destination" }`,
      ...(direct?.backupIp ? [`:if ([:len [/radius find where address=${direct.backupIp}${matchService}]] > 0) do={ :error "Review backup RADIUS destination" }`] : []),
      `/radius add address=${radiusServerIp} secret=$hrSecret src-address=${nasSrcAddress} service=${service}${selector} authentication-port=${radiusAuthPort} accounting-port=${radiusAcctPort} timeout=3s comment="Hadramout ${service}"`,
      ...(direct?.backupIp ? [`/radius add address=${direct.backupIp} secret=$hrSecret src-address=${nasSrcAddress} service=${service}${selector} authentication-port=${radiusAuthPort} accounting-port=${radiusAcctPort} timeout=3s comment="Hadramout backup ${service}"`] : []),
      hotspot ? '/ip hotspot profile set $hrProfile use-radius=yes radius-accounting=yes radius-interim-update=5m'
        : '/ppp aaa set use-radius=yes accounting=yes interim-update=5m',
      '}',
    ].join('\n');

    return NextResponse.json({
      success: true,
      message: 'أدخل سر NAS محليًا قبل تنفيذ الأوامر.',
      script,
      ...(local&&{requiresLocalSecret:true,globalPpp:!hotspot}),
      compatibilityNote,
      // Bind the new form's in-memory key to this exact local record, never return a stored secret.
      ...(!direct && !router.vpnClientId && !router.remoteSites?.length && router.type === 'mikrotik'
        ? { localUpdatedAt: router.updatedAt } : {}),
      scriptRos6:script,
      scriptRos7:script,
      config: {
        radiusServer: radiusServerIp,
        nasSrcAddress: nasSrcAddress || null,
        authPort: radiusAuthPort.toString(),
        acctPort: radiusAcctPort.toString(),
        coaPort: radiusCOAPort.toString(),
        backupServer: direct?.backupIp || null,
        connectionType: direct ? direct.method : router.vpnClientId ? 'VPN' : 'IP مباشر',
      },
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json(
      {
        error: 'تعذّر إعداد المعاينة.',
      },
      { status: 500 }
    );
  }
}
