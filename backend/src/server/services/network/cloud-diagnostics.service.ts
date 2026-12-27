import 'server-only';
import net from 'node:net';
import { prisma } from '@/server/db/client';
import { runVpnCtl } from './vpn-ctl.service';

export type DiagnosticStageStatus = 'pass' | 'warn' | 'fail';

export interface DiagnosticStage {
  id: 'wireguard' | 'ping' | 'radius' | 'coa_api';
  label: string;
  status: DiagnosticStageStatus;
  detail: string;
  hint?: string;
}

export interface RouterCloudDiagnosticsResult {
  vpnIp: string;
  checkedAt: string;
  overall: 'healthy' | 'degraded' | 'down';
  routerName: string | null;
  coaPort: number;
  apiPort: number;
  activeSessions: number | null;
  stages: DiagnosticStage[];
}

const ACCOUNTING_LAG_MINUTES = 15;

function probeTcpPort(host: string, port: number, timeoutMs = 2500): Promise<{ open: boolean; latencyMs: number | null }> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ open, latencyMs: open ? Date.now() - start : null });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function runRouterCloudDiagnostics(params: {
  vpnIp: string;
  publicKey?: string;
}): Promise<RouterCloudDiagnosticsResult> {
  const vpnIp = String(params.vpnIp || '').trim();
  const checkedAt = new Date().toISOString();

  if (!net.isIPv4(vpnIp)) {
    throw new Error('عنوان IP للنفق غير صالح للفحص التشخيصي.');
  }

  // Stage 1 & 2: WireGuard Handshake + Tunnel Ping via restricted helper
  const healthRes = await runVpnCtl<{
    pingReachable?: boolean;
    latencyMs?: number | null;
    radiusListening?: boolean;
    wgPeer?: {
      online?: boolean;
      handshakeAgeSec?: number | null;
      hasPsk?: boolean;
    } | null;
  }>(
    {
      action: 'health_check',
      vpnIp,
      publicKey: params.publicKey || '',
    },
    12_000,
  );

  const stages: DiagnosticStage[] = [];
  const healthData = healthRes.ok ? healthRes.data : null;
  const wgPeer = healthData?.wgPeer ?? null;

  if (!healthRes.ok || !healthData) {
    stages.push({
      id: 'wireguard',
      label: 'مصافحة WireGuard',
      status: 'fail',
      detail: 'تعذر الاتصال بالمساعد السحابي (hadramout-vpn-ctl).',
      hint: 'تأكد من تثبيت المساعد عبر install-vpn-helper.sh على السيرفر.',
    });
  } else if (wgPeer?.online) {
    const age = typeof wgPeer.handshakeAgeSec === 'number' ? `${wgPeer.handshakeAgeSec} ثانية` : 'نشطة';
    stages.push({
      id: 'wireguard',
      label: 'مصافحة WireGuard',
      status: 'pass',
      detail: `متصل (${age})${wgPeer.hasPsk ? ' • PSK مفعّل' : ''}`,
    });
  } else {
    stages.push({
      id: 'wireguard',
      label: 'مصافحة WireGuard',
      status: 'fail',
      detail: wgPeer?.handshakeAgeSec != null
        ? `خامل منذ ${wgPeer.handshakeAgeSec} ثانية`
        : 'لا توجد مصافحة WireGuard مسجّلة حتى الآن',
      hint: 'تحقق من لصق سكربت WireGuard في الراوتر، ومن فتح UDP 51820، ومن تفعيل persistent-keepalive=25s.',
    });
  }

  const pingReachable = Boolean(healthData?.pingReachable);
  const latencyMs = typeof healthData?.latencyMs === 'number' ? healthData.latencyMs : null;
  if (pingReachable) {
    const highLat = latencyMs !== null && latencyMs > 180;
    stages.push({
      id: 'ping',
      label: 'استجابة النفق (Ping)',
      status: highLat ? 'warn' : 'pass',
      detail: latencyMs !== null ? `متاح (${latencyMs} ms)` : 'متاح',
      hint: highLat ? 'زمن الاستجابة مرتفع نسبياً (مألوف أحياناً على Starlink/CGNAT). راقب استقرار MTU 1380.' : undefined,
    });
  } else {
    stages.push({
      id: 'ping',
      label: 'استجابة النفق (Ping)',
      status: 'fail',
      detail: 'لا يستجيب الراوتر للـ Ping داخل النفق',
      hint: 'تأكد من تعيين IP النفق على واجهة WireGuard واستثناء النفق من FastTrack وPCC في MikroTik.',
    });
  }

  // Stage 3: FreeRADIUS listener + NAS DB match + silent accounting lag check
  const matches = await prisma.router.findMany({
    where: { OR: [{ nasname: vpnIp }, { ipAddress: vpnIp }] }, take: 2,
    select: { id: true, name: true, nasname: true, ipAddress: true, port: true, coaPort: true, isActive: true },
  }).catch(() => null);
  const routerRecord = matches?.length === 1 ? matches[0] : null;
  let activeSessions: number | null = null;
  let lastAcctUpdate: Date | null = null;
  if (routerRecord?.isActive) {
    const where = { nasipaddress: { in: [routerRecord.nasname, vpnIp] }, acctstoptime: null };
    const snapshot = await prisma.radacct.aggregate({
      where, _count: { _all: true }, _max: { acctupdatetime: true, acctstarttime: true },
    }).catch(() => null);
    if (snapshot) {
      activeSessions = snapshot._count._all;
      const { acctupdatetime, acctstarttime } = snapshot._max;
      const latest = Math.max(acctupdatetime?.getTime() ?? 0, acctstarttime?.getTime() ?? 0);
      if (latest > 0) lastAcctUpdate = new Date(latest);
    }
  }

  const radiusListening = healthData?.radiusListening;
  const lagMinutes = lastAcctUpdate ? Math.floor((Date.now() - lastAcctUpdate.getTime()) / 60_000) : null;

  if (typeof radiusListening !== 'boolean') {
    stages.push({ id: 'radius', label: 'خدمة FreeRADIUS والمحاسبة', status: 'warn',
      detail: 'تعذّر التحقق من استماع خدمة FreeRADIUS.' });
  } else if (!radiusListening) {
    stages.push({
      id: 'radius',
      label: 'خدمة FreeRADIUS والمحاسبة',
      status: 'fail',
      detail: 'خدمة FreeRADIUS لا تستمع على منافذ 1812/1813',
      hint: 'تحقق من خدمة freeradius على السيرفر (systemctl status freeradius).',
    });
  } else if (!matches || matches.length > 1) {
    stages.push({ id: 'radius', label: 'خدمة FreeRADIUS والمحاسبة', status: 'warn',
      detail: !matches ? 'تعذّرت قراءة سجلات NAS.' : 'عنوان النفق يطابق أكثر من سجل NAS. راجع الربط قبل اتخاذ أي إجراء.' });
  } else if (!routerRecord) {
    stages.push({
      id: 'radius',
      label: 'خدمة FreeRADIUS والمحاسبة',
      status: 'warn',
      detail: 'FreeRADIUS يعمل، لكن لم يُربط هذا IP بسجل NAS في صفحة الراوترات بعد',
      hint: `أضف راوتراً بعنوان NAS IP = ${vpnIp} ليقبل FreeRADIUS طلبات المصادقة منه.`,
    });
  } else if (!routerRecord.isActive || activeSessions === null ||
      (activeSessions > 0 && (lagMinutes === null || lagMinutes < 0))) {
    stages.push({ id: 'radius', label: 'خدمة FreeRADIUS والمحاسبة', status: 'warn',
      detail: !routerRecord.isActive ? 'سجل NAS معطّل.' : 'تعذّر تأكيد بيانات المحاسبة أو توقيت آخر جلسة.' });
  } else if (activeSessions > 0 && lagMinutes !== null && lagMinutes >= ACCOUNTING_LAG_MINUTES) {
    stages.push({
      id: 'radius',
      label: 'خدمة FreeRADIUS والمحاسبة',
      status: 'warn',
      detail: `FreeRADIUS يعمل (${activeSessions} جلسة نشطة)، لكن آخر تحديث محاسبة كان قبل ${lagMinutes} دقيقة`,
      hint: 'تأكد من تفعيل radius-accounting=yes وinterim-update=5m في MikroTik Hotspot/PPP Profile.',
    });
  } else {
    stages.push({
      id: 'radius',
      label: 'خدمة FreeRADIUS والمحاسبة',
      status: 'pass',
      detail: `الخدمة تستمع • NAS: ${routerRecord.name} • الجلسات النشطة: ${activeSessions}`,
    });
  }

  // Stage 4: CoA 3799 config + RouterOS API TCP reachability
  const coaPort = routerRecord?.coaPort || 3799;
  const apiPort = routerRecord?.port || 8728;
  const apiProbe = pingReachable && routerRecord?.isActive ? await probeTcpPort(vpnIp, apiPort, 2500) : { open: false, latencyMs: null };

  if (!routerRecord?.isActive) {
    stages.push({ id: 'coa_api', label: 'واجهة الراوتر والفصل الفوري', status: 'warn',
      detail: 'لم يُفحص المنفذ لعدم وجود سجل NAS نشط ومحدّد.' });
  } else if (apiProbe.open) {
    stages.push({
      id: 'coa_api',
      label: `اتصال واجهة الراوتر (TCP ${apiPort})`,
      status: 'pass',
      detail: `منفذ MikroTik API (${apiPort}) مفتوح (${apiProbe.latencyMs ?? 0} ms) • منفذ CoA المسجّل ${coaPort}/UDP لم يُختبر`,
    });
  } else if (pingReachable) {
    stages.push({
      id: 'coa_api',
      label: `اتصال واجهة الراوتر (TCP ${apiPort})`,
      status: 'warn',
      detail: `النفق متصل لكن منفذ API (${apiPort}) غير مستجيب • منفذ CoA المسجّل ${coaPort}/UDP لم يُختبر`,
      hint: `تأكد من تفعيل /ip/service/enable api ومن قاعدة Firewall للسماح بمنفذ ${apiPort} و${coaPort} من بوابة النفق.`,
    });
  } else {
    stages.push({
      id: 'coa_api',
      label: `اتصال واجهة الراوتر (TCP ${apiPort})`,
      status: 'fail',
      detail: 'تعذر فحص API/CoA لأن النفق غير متاح',
      hint: 'أصلح اتصال نفق WireGuard أولاً ثم أعد التشخيص.',
    });
  }

  const hasFail = stages.some((s) => s.status === 'fail');
  const hasWarn = stages.some((s) => s.status === 'warn');
  const overall: 'healthy' | 'degraded' | 'down' = hasFail ? 'down' : hasWarn ? 'degraded' : 'healthy';

  return {
    vpnIp,
    checkedAt,
    overall,
    routerName: routerRecord?.name || null,
    coaPort,
    apiPort,
    activeSessions,
    stages,
  };
}
