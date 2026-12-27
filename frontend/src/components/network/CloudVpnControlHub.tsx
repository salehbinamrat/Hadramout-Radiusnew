'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Gauge,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Stethoscope,
  Terminal,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { apiAdmin } from '@/lib/api';

interface WgPeerRow {
  publicKey: string;
  name?: string;
  endpoint?: string;
  allowedIps?: string;
  lastHandshake?: string;
  handshakeAgeSec?: number | null;
  online?: boolean;
  hasPsk?: boolean;
  transfer?: string;
}

interface WgSummary {
  installed: boolean;
  publicIp?: string;
  listenPort?: number;
  subnet?: string;
  gatewayIp?: string;
  peers?: WgPeerRow[];
}

interface L2tpSummary {
  installed: boolean;
  publicIp?: string;
  subnet?: string;
  localIp?: string;
  peers?: Array<{ username: string; vpnIp: string }>;
}

interface PeerQualitySummary {
  vpnIp: string;
  publicKey: string;
  name: string;
  online: boolean;
  currentLatencyMs: number | null;
  handshakeAgeSec: number | null;
  uptimePct24h: number;
  avgLatencyMs24h: number | null;
  drops24h: number;
  lastSeenAt: string | null;
  sampleCount: number;
  accountingLagDetected?: boolean;
  accountingLagMinutes?: number | null;
  activeSessions?: number;
}

interface WatchdogSnapshot {
  updatedAt: string | null;
  totalPeers: number;
  onlinePeers: number;
  offlinePeers: number;
  accountingLagPeers?: number;
  peers: PeerQualitySummary[];
}

interface HealthResult {
  vpnIp: string;
  pingReachable: boolean;
  latencyMs: number | null;
  radiusListening: boolean;
  wgPeer?: {
    online?: boolean;
    handshakeAgeSec?: number | null;
    hasPsk?: boolean;
  } | null;
}

interface DiagnosticStage {
  id: 'wireguard' | 'ping' | 'radius' | 'coa_api';
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  hint?: string;
}

interface RouterDiagnosticsResult {
  vpnIp: string;
  checkedAt: string;
  overall: 'healthy' | 'degraded' | 'down';
  routerName: string | null;
  coaPort: number;
  apiPort: number;
  activeSessions: number | null;
  stages: DiagnosticStage[];
}

type RouterProfile = 'v7_cgnat_dualwan' | 'v7_standard' | 'v6_l2tp_ipsec';

export function CloudVpnControlHub({ onChanged }: { onChanged?: () => void }) {
  const [wg, setWg] = useState<WgSummary | null>(null);
  const [l2tp, setL2tp] = useState<L2tpSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // Quick Multi-Router Onboarding Wizard state
  const [routerName, setRouterName] = useState('');
  const [profile, setProfile] = useState<RouterProfile>('v7_cgnat_dualwan');
  const [useFailover, setUseFailover] = useState(false);
  const [failoverIp, setFailoverIp] = useState('');
  const [failoverPubKey, setFailoverPubKey] = useState('');
  const [failoverPort, setFailoverPort] = useState('51820');
  const [failoverGateway, setFailoverGateway] = useState('10.202.0.1');
  const [failoverVpnIp, setFailoverVpnIp] = useState('10.202.0.2');
  const [generated, setGenerated] = useState<{
    title?: string;
    vpnIp: string;
    gatewayIp: string;
    presharedKey?: string | null;
    script: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Live Health Probe, Diagnostics, SLA & Key Rotation state
  const [healthByIp, setHealthByIp] = useState<Record<string, HealthResult>>({});
  const [qualityByIp, setQualityByIp] = useState<Record<string, PeerQualitySummary>>({});
  const [diagnosticsByIp, setDiagnosticsByIp] = useState<Record<string, RouterDiagnosticsResult>>({});
  const [runningWatchdog, setRunningWatchdog] = useState(false);
  const [exportingSla, setExportingSla] = useState(false);
  const [probingIp, setProbingIp] = useState<string | null>(null);
  const [diagnosingIp, setDiagnosingIp] = useState<string | null>(null);
  const [rotatingKey, setRotatingKey] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const [wgRes, l2tpRes] = await Promise.all([
        apiAdmin<WgSummary>('/api/network/vps-wg-peer', { cache: 'no-store' }).catch(() => ({ installed: false })),
        apiAdmin<L2tpSummary>('/api/network/vps-l2tp-peer', { cache: 'no-store' }).catch(() => ({ installed: false })),
      ]);
      setWg(wgRes);
      setL2tp(l2tpRes);
      try {
        const wdRes = await apiAdmin<{ success?: boolean; watchdog?: WatchdogSnapshot }>(
          '/api/network/vps-wg-peer',
          { method: 'POST', body: JSON.stringify({ action: 'watchdog_status' }) },
        );
        if (wdRes.success && wdRes.watchdog?.peers) {
          const map: Record<string, PeerQualitySummary> = {};
          for (const item of wdRes.watchdog.peers) map[item.vpnIp] = item;
          setQualityByIp(map);
        }
      } catch { /* non-fatal */ }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const runBootstrap = async (kind: 'wg' | 'l2tp' | 'tuning') => {
    setBusyAction(kind);
    setNotice(null);
    try {
      if (kind === 'wg') {
        const res = await apiAdmin<{ success?: boolean; error?: string; publicIp?: string; listenPort?: number }>(
          '/api/network/vps-wg-peer',
          { method: 'POST', body: JSON.stringify({ action: 'bootstrap' }) },
        );
        if (!res.success) throw new Error(res.error || 'تعذرت تهيئة WireGuard');
        setNotice({
          tone: 'ok',
          text: `تم تفعيل خادم WireGuard وضبط نواة الأداء العالي بنجاح (${res.publicIp || 'VPS'}:${res.listenPort || 51820}).`,
        });
      } else if (kind === 'l2tp') {
        const res = await apiAdmin<{ success?: boolean; error?: string; publicIp?: string }>(
          '/api/network/vps-l2tp-peer',
          { method: 'POST', body: JSON.stringify({ action: 'bootstrap' }) },
        );
        if (!res.success) throw new Error(res.error || 'تعذرت تهيئة L2TP/IPsec');
        setNotice({
          tone: 'ok',
          text: `تم تفعيل خادم L2TP/IPsec (strongSwan + xl2tpd MTU 1400) بنجاح لراوترات RouterOS v6.`,
        });
      } else {
        const res = await apiAdmin<{ success?: boolean; error?: string }>(
          '/api/network/vps-wg-peer',
          { method: 'POST', body: JSON.stringify({ action: 'apply_tuning' }) },
        );
        if (!res.success) throw new Error(res.error || 'تعذر تطبيق ضبط النواة');
        setNotice({
          tone: 'ok',
          text: 'تم تطبيق ضبط نواة Linux للأداء العالي (مخازن UDP 16MB + BBR + TCPMSS Clamping) بدون أي انقطاع.',
        });
      }
      await loadStatus();
      onChanged?.();
    } catch (e: unknown) {
      setNotice({
        tone: 'err',
        text: e instanceof Error ? e.message : 'تعذر تنفيذ العملية من لوحة التحكم.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickAddRouter = async () => {
    const cleanName = routerName.trim();
    if (!cleanName) {
      setNotice({ tone: 'err', text: 'أدخل اسم الراوتر أو الفرع أولاً (مثلاً: branch-tarim-1).' });
      return;
    }
    setBusyAction('add');
    setNotice(null);
    setGenerated(null);
    try {
      if (profile === 'v6_l2tp_ipsec') {
        const res = await apiAdmin<{
          success?: boolean;
          error?: string;
          vpnIp?: string;
          routerosScript?: string;
        }>('/api/network/vps-l2tp-peer', {
          method: 'POST',
          body: JSON.stringify({ action: 'add', label: cleanName }),
        });
        if (!res.success || !res.vpnIp || !res.routerosScript) {
          throw new Error(res.error || 'تعذرت إضافة راوتر L2TP/IPsec');
        }
        setGenerated({
          title: `سكربت L2TP/IPsec — ${cleanName}`,
          vpnIp: res.vpnIp,
          gatewayIp: l2tp?.localIp || '10.201.0.1',
          script: res.routerosScript,
        });
        setNotice({
          tone: 'ok',
          text: `تم إنشاء نفق L2TP/IPsec للراوتر "${cleanName}" بدون إعادة تشغيل xl2tpd (IP: ${res.vpnIp}).`,
        });
      } else {
        const failoverPayload =
          useFailover && failoverIp.trim() && failoverPubKey.trim()
            ? {
                serverPublicIp: failoverIp.trim(),
                serverPublicKey: failoverPubKey.trim(),
                wgPort: Number(failoverPort) || 51820,
                gatewayIp: failoverGateway.trim(),
                vpnIp: failoverVpnIp.trim(),
              }
            : undefined;

        const res = await apiAdmin<{
          success?: boolean;
          error?: string;
          vpnIp?: string;
          gatewayIp?: string;
          presharedKey?: string | null;
          mikrotikScript?: string;
        }>('/api/network/vps-wg-peer', {
          method: 'POST',
          body: JSON.stringify({
            action: 'add',
            nasName: cleanName,
            profile,
            enablePsk: true,
            ...(failoverPayload ? { failover: failoverPayload } : {}),
          }),
        });
        if (!res.success || !res.vpnIp || !res.mikrotikScript) {
          throw new Error(res.error || 'تعذرت إضافة راوتر WireGuard');
        }
        setGenerated({
          title: failoverPayload ? `سكربت WireGuard + Failover — ${cleanName}` : `سكربت WireGuard — ${cleanName}`,
          vpnIp: res.vpnIp,
          gatewayIp: res.gatewayIp || wg?.gatewayIp || '10.200.0.1',
          presharedKey: res.presharedKey,
          script: res.mikrotikScript,
        });
        setNotice({
          tone: 'ok',
          text: `تم إنشاء نفق WireGuard للراوتر "${cleanName}" عبر wg syncconf بدون أي انقطاع للراوترات الأخرى (IP: ${res.vpnIp}).`,
        });
      }
      setRouterName('');
      await loadStatus();
      onChanged?.();
    } catch (e: unknown) {
      setNotice({
        tone: 'err',
        text: e instanceof Error ? e.message : 'تعذر إنشاء النفق.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunWatchdogSweep = async () => {
    setRunningWatchdog(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{
        success?: boolean;
        watchdog?: WatchdogSnapshot & { alertsSent?: number; recoveriesSent?: number; accountingAlertsSent?: number };
        error?: string;
      }>('/api/network/vps-wg-peer', {
        method: 'POST',
        body: JSON.stringify({ action: 'watchdog_run', sendAlerts: true }),
      });
      if (res.success && res.watchdog) {
        const map: Record<string, PeerQualitySummary> = {};
        for (const item of res.watchdog.peers || []) map[item.vpnIp] = item;
        setQualityByIp(map);
        setNotice({
          tone: 'ok',
          text: `تم فحص جميع الأنفاق (${res.watchdog.onlinePeers}/${res.watchdog.totalPeers} متصل). تنبيهات انقطاع: ${res.watchdog.alertsSent || 0} • تنبيهات محاسبة RADIUS: ${res.watchdog.accountingAlertsSent || 0}.`,
        });
      } else {
        setNotice({ tone: 'err', text: res.error || 'تعذر تشغيل فحص المراقب الشامل.' });
      }
    } catch (e: unknown) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'تعذر تشغيل فحص المراقب الشامل.' });
    } finally {
      setRunningWatchdog(false);
    }
  };

  const handleExportSlaCsv = async () => {
    setExportingSla(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{ success?: boolean; csv?: string; filename?: string; error?: string }>(
        '/api/network/vps-wg-peer',
        { method: 'POST', body: JSON.stringify({ action: 'sla_report', days: 30, format: 'csv' }) },
      );
      if (!res.success || !res.csv) {
        throw new Error(res.error || 'تعذر توليد تقرير SLA');
      }
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename || 'hadramout-vpn-sla-30d.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({ tone: 'ok', text: 'تم تنزيل تقرير جودة الأنفاق (SLA — 30 يوماً) بصيغة CSV بنجاح.' });
    } catch (e: unknown) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'تعذر تصدير تقرير SLA.' });
    } finally {
      setExportingSla(false);
    }
  };

  const handleProbePeer = async (vpnIp: string, publicKey?: string) => {
    setProbingIp(vpnIp);
    try {
      const res = await apiAdmin<{ success?: boolean; health?: HealthResult; error?: string }>(
        '/api/network/vps-wg-peer',
        {
          method: 'POST',
          body: JSON.stringify({ action: 'health', vpnIp, publicKey }),
        },
      );
      if (res.success && res.health) {
        setHealthByIp((prev) => ({ ...prev, [vpnIp]: res.health! }));
      } else {
        setNotice({ tone: 'err', text: res.error || 'تعذر إجراء الفحص الحي للنفق.' });
      }
    } catch (e: unknown) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'فشل الفحص الحي.' });
    } finally {
      setProbingIp(null);
    }
  };

  const handleDiagnosePeer = async (vpnIp: string, publicKey?: string) => {
    setDiagnosingIp(vpnIp);
    setNotice(null);
    try {
      const res = await apiAdmin<{ success?: boolean; diagnostics?: RouterDiagnosticsResult; error?: string }>(
        '/api/network/vps-wg-peer',
        {
          method: 'POST',
          body: JSON.stringify({ action: 'diagnose', vpnIp, publicKey }),
        },
      );
      if (res.success && res.diagnostics) {
        setDiagnosticsByIp((prev) => ({ ...prev, [vpnIp]: res.diagnostics! }));
      } else {
        setNotice({ tone: 'err', text: res.error || 'تعذر تنفيذ التشخيص الشامل للراوتر.' });
      }
    } catch (e: unknown) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'فشل التشخيص الشامل.' });
    } finally {
      setDiagnosingIp(null);
    }
  };

  const handleRotateKey = async (peer: WgPeerRow, peerIp: string) => {
    const label = peer.name || peerIp || 'الراوتر';
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`هل تريد تدوير مفتاح WireGuard للراوتر "${label}"؟ ستحتاج للصق سكربت التحديث في الراوتر بعد التدوير.`)
    ) {
      return;
    }
    setRotatingKey(peer.publicKey);
    setNotice(null);
    try {
      const res = await apiAdmin<{
        success?: boolean;
        vpnIp?: string;
        presharedKey?: string | null;
        rotationScript?: string;
        error?: string;
      }>('/api/network/vps-wg-peer', {
        method: 'POST',
        body: JSON.stringify({ action: 'rotate_key', publicKey: peer.publicKey, vpnIp: peerIp, rotatePsk: true }),
      });
      if (!res.success || !res.rotationScript) {
        throw new Error(res.error || 'تعذر تدوير المفتاح');
      }
      setGenerated({
        title: `سكربت تحديث مفتاح WireGuard (تدوير آمن) — ${label}`,
        vpnIp: res.vpnIp || peerIp,
        gatewayIp: wg?.gatewayIp || '10.200.0.1',
        presharedKey: res.presharedKey,
        script: res.rotationScript,
      });
      setNotice({
        tone: 'ok',
        text: `تم تدوير مفتاح WireGuard للراوتر "${label}" عبر wg syncconf بدون انقطاع للراوترات الأخرى. الصق السكربت أدناه في MikroTik.`,
      });
      await loadStatus();
      onChanged?.();
    } catch (e: unknown) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : 'فشل تدوير المفتاح.' });
    } finally {
      setRotatingKey(null);
    }
  };

  const copyScript = async () => {
    if (!generated?.script) return;
    try {
      await navigator.clipboard.writeText(generated.script);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore clipboard error */
    }
  };

  const wgPeers = wg?.peers || [];
  const onlineWgCount = wgPeers.filter((p) => p.online).length;

  return (
    <div className="bg-card border border-brand-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-brand-500/15 text-brand-500">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-bold text-foreground">
              مركز الربط السحابي الفوري للراوترات (Zero-SSH • Zero-Outage)
            </h2>
            <p className="text-xs text-muted-foreground">
              Split-Tunnel صارم لـ RADIUS وCoA وAPI فقط — إنترنت المشتركين لا يمر عبر الـ VPS أبداً
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-border hover:bg-muted transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          تحديث الحالة
        </button>
      </div>

      {/* Status + Zero-SSH Bootstrap Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* WireGuard Card */}
        <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-emerald-500" />
              WireGuard (RouterOS v7)
            </span>
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                wg?.installed
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
              }`}
            >
              {wg?.installed ? `نشط (${onlineWgCount}/${wgPeers.length} متصل)` : 'غير مهيأ'}
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {wg?.installed
              ? `${wg.publicIp || 'VPS'}:${wg.listenPort || 51820} • ${wg.subnet || '10.200.0.0/24'}`
              : 'الخيار الأفضل خلف Starlink وCGNAT وDual-WAN بدون تضارب.'}
          </p>
          <button
            type="button"
            onClick={() => void runBootstrap('wg')}
            disabled={busyAction !== null}
            className="w-full py-1.5 px-3 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
          >
            {busyAction === 'wg'
              ? 'جارٍ التهيئة...'
              : wg?.installed
                ? 'إعادة فحص وتحديث WireGuard'
                : 'تهيئة وتشغيل WireGuard الآن'}
          </button>
        </div>

        {/* L2TP/IPsec Card */}
        <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Server className="w-4 h-4 text-violet-500" />
              L2TP/IPsec (RouterOS v6)
            </span>
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                l2tp?.installed
                  ? 'bg-violet-500/15 text-violet-600 dark:text-violet-400'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              {l2tp?.installed ? `مثبّت (${l2tp.peers?.length || 0} عميل)` : 'غير مهيأ'}
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {l2tp?.installed
              ? `${l2tp.publicIp || 'VPS'} • ${l2tp.subnet || '10.201.0.0/24'} (بدون إعادة تشغيل xl2tpd)`
              : 'مخصص لراوترات RouterOS v6 القديمة فقط مع IPsec إلزامي وMTU 1400.'}
          </p>
          <button
            type="button"
            onClick={() => void runBootstrap('l2tp')}
            disabled={busyAction !== null}
            className="w-full py-1.5 px-3 rounded-lg text-xs font-semibold bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-50 transition-colors"
          >
            {busyAction === 'l2tp'
              ? 'جارٍ التهيئة...'
              : l2tp?.installed
                ? 'إعادة فحص L2TP/IPsec'
                : 'تهيئة L2TP/IPsec (v6)'}
          </button>
        </div>

        {/* High-Scale Kernel Tuning Card */}
        <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Gauge className="w-4 h-4 text-sky-500" />
              ضبط النواة للأداء العالي
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400">
              High-Scale ISP
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            مخازن UDP 16MB + BBR + netdev_budget=600 + TCPMSS Clamping لمنع ضياع حزم RADIUS وCoA.
          </p>
          <button
            type="button"
            onClick={() => void runBootstrap('tuning')}
            disabled={busyAction !== null}
            className="w-full py-1.5 px-3 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white disabled:opacity-50 transition-colors"
          >
            {busyAction === 'tuning' ? 'جارٍ التطبيق...' : 'تطبيق ضبط الأداء العالي'}
          </button>
        </div>
      </div>

      {/* Quick Remote Router Onboarding Wizard */}
      <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-foreground">
            <Terminal className="w-4 h-4 text-brand-500" />
            ربط راوتر بعيد جديد بنقرة واحدة (معالج ذكي لـ Starlink وCGNAT وv7/v6)
          </div>
          {profile !== 'v6_l2tp_ipsec' && (
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={useFailover}
                onChange={(e) => setUseFailover(e.target.checked)}
                className="rounded border-border"
              />
              تضمين تبديل تلقائي لـ VPS احتياطي (Failover)
            </label>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={routerName}
            onChange={(e) => setRouterName(e.target.value)}
            placeholder="اسم الراوتر / الفرع (مثل: branch-tarim-1)"
            className="px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500/40"
          />
          <select
            value={profile}
            onChange={(e) => setProfile(e.target.value as RouterProfile)}
            className="px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500/40"
          >
            <option value="v7_cgnat_dualwan">RouterOS v7 — Starlink / CGNAT / Dual-WAN (MTU 1380 — موصى به)</option>
            <option value="v7_standard">RouterOS v7 — WireGuard قياسي (MTU 1420)</option>
            <option value="v6_l2tp_ipsec">RouterOS v6 — L2TP/IPsec (MTU 1400)</option>
          </select>
          <button
            type="button"
            onClick={() => void handleQuickAddRouter()}
            disabled={busyAction !== null}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold bg-brand-500 hover:bg-brand-600 text-black disabled:opacity-50 transition-colors"
          >
            <Plus className="w-4 h-4" />
            {busyAction === 'add' ? 'جارٍ الإنشاء...' : 'إنشاء النفق وتوليد السكربت'}
          </button>
        </div>

        {/* Optional Dual-VPS Failover Inputs */}
        {useFailover && profile !== 'v6_l2tp_ipsec' && (
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 p-2.5 rounded-lg border border-sky-500/30 bg-sky-500/5">
            <input
              type="text"
              value={failoverIp}
              onChange={(e) => setFailoverIp(e.target.value)}
              placeholder="IP الـ VPS الاحتياطي"
              className="px-2.5 py-1.5 rounded border border-border bg-background text-[11px] font-mono"
            />
            <input
              type="text"
              value={failoverPubKey}
              onChange={(e) => setFailoverPubKey(e.target.value)}
              placeholder="PublicKey الاحتياطي"
              className="px-2.5 py-1.5 rounded border border-border bg-background text-[11px] font-mono"
            />
            <input
              type="text"
              value={failoverPort}
              onChange={(e) => setFailoverPort(e.target.value)}
              placeholder="المنفذ (51820)"
              className="px-2.5 py-1.5 rounded border border-border bg-background text-[11px] font-mono"
            />
            <input
              type="text"
              value={failoverGateway}
              onChange={(e) => setFailoverGateway(e.target.value)}
              placeholder="بوابة الاحتياطي (10.202.0.1)"
              className="px-2.5 py-1.5 rounded border border-border bg-background text-[11px] font-mono"
            />
            <input
              type="text"
              value={failoverVpnIp}
              onChange={(e) => setFailoverVpnIp(e.target.value)}
              placeholder="IP الراوتر الاحتياطي (10.202.0.2)"
              className="px-2.5 py-1.5 rounded border border-border bg-background text-[11px] font-mono"
            />
          </div>
        )}

        {generated && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-mono">
                {generated.title && (
                  <span className="font-sans font-bold text-foreground">{generated.title}</span>
                )}
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  VPN IP: {generated.vpnIp}
                </span>
                <span className="px-2 py-0.5 rounded bg-muted text-foreground">
                  Gateway: {generated.gatewayIp}
                </span>
                {generated.presharedKey && (
                  <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-400">
                    PSK مفعّل
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void copyScript()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs"
              >
                {copied ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'تم النسخ' : 'نسخ سكربت MikroTik'}
              </button>
            </div>
            <pre
              dir="ltr"
              className="text-[11px] font-mono bg-slate-950 text-emerald-300 p-3 rounded-lg overflow-x-auto max-h-64 whitespace-pre"
            >
              {generated.script}
            </pre>
          </div>
        )}
      </div>

      {/* Live WireGuard Peers Health, Diagnostics, SLA & Key Rotation Strip */}
      {wgPeers.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-emerald-500" />
              مراقبة وفحص حي وجودة 24 ساعة للراوترات المتصلة ({onlineWgCount}/{wgPeers.length})
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportSlaCsv()}
                disabled={exportingSla}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-600/15 hover:bg-sky-600/25 text-sky-700 dark:text-sky-300 font-semibold text-[11px] disabled:opacity-50"
              >
                <Download className="w-3 h-3" />
                {exportingSla ? 'جارٍ التصدير...' : 'تصدير تقرير SLA (CSV)'}
              </button>
              <button
                type="button"
                onClick={() => void handleRunWatchdogSweep()}
                disabled={runningWatchdog}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 font-semibold text-[11px] disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${runningWatchdog ? 'animate-spin' : ''}`} />
                {runningWatchdog ? 'جارٍ الفحص الشامل...' : 'فحص شامل وتحديث سجل 24 ساعة'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {wgPeers.slice(0, 12).map((peer) => {
              const peerIp = (peer.allowedIps || '').split(',')[0]?.split('/')[0]?.trim() || '';
              const h = peerIp ? healthByIp[peerIp] : undefined;
              const q = peerIp ? qualityByIp[peerIp] : undefined;
              const diag = peerIp ? diagnosticsByIp[peerIp] : undefined;
              return (
                <div
                  key={peer.publicKey}
                  className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground truncate">{peer.name || peerIp || 'راوتر'}</span>
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                        peer.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {peer.online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                      {peer.online ? 'متصل' : 'خامل'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono">
                    <span>{peerIp || '—'}</span>
                    <span>{peer.transfer || '—'}</span>
                  </div>
                  {q && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                        استقرار 24س: {q.uptimePct24h}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-700 dark:text-sky-300 font-mono">
                        {q.avgLatencyMs24h != null ? `${q.avgLatencyMs24h}ms` : '—'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          q.drops24h > 0 ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        انقطاعات: {q.drops24h}
                      </span>
                      {q.accountingLagDetected && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-700 dark:text-orange-300">
                          <AlertTriangle className="w-2.5 h-2.5" />
                          تأخر محاسبة RADIUS ({q.accountingLagMinutes ?? 15}د)
                        </span>
                      )}
                    </div>
                  )}

                  {/* Sequential 4-stage diagnostics output */}
                  {diag && (
                    <div className="rounded-md border border-border/80 bg-background/80 p-2 space-y-1 text-[10px]">
                      {diag.stages.map((st) => (
                        <div key={st.id} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold text-foreground">{st.label}</span>
                            <span
                              className={`px-1.5 py-0.2 rounded font-semibold ${
                                st.status === 'pass'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : st.status === 'warn'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'bg-destructive/15 text-destructive'
                              }`}
                            >
                              {st.status === 'pass' ? 'سليم' : st.status === 'warn' ? 'تنبيه' : 'عطل'}
                            </span>
                          </div>
                          <div className="text-muted-foreground">{st.detail}</div>
                          {st.hint && <div className="text-amber-600 dark:text-amber-400">{st.hint}</div>}
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-border/60">
                    <span className="text-[11px] text-muted-foreground">
                      {h
                        ? h.pingReachable
                          ? `Ping: ${h.latencyMs ?? '?'}ms • RADIUS: ${h.radiusListening ? 'جاهز' : 'متوقف'}`
                          : 'لا يستجيب للـ Ping'
                        : peer.handshakeAgeSec != null
                          ? `آخر مصافحة: قبل ${peer.handshakeAgeSec}ث`
                          : 'بانتظار أول مصافحة'}
                    </span>
                    {peerIp && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleProbePeer(peerIp, peer.publicKey)}
                          disabled={probingIp === peerIp}
                          className="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 text-primary font-semibold text-[10px]"
                        >
                          {probingIp === peerIp ? 'يفحص...' : 'فحص حي'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDiagnosePeer(peerIp, peer.publicKey)}
                          disabled={diagnosingIp === peerIp}
                          className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 font-semibold text-[10px]"
                        >
                          <Stethoscope className="w-2.5 h-2.5" />
                          {diagnosingIp === peerIp ? 'يشخّص...' : 'تشخيص'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRotateKey(peer, peerIp)}
                          disabled={rotatingKey === peer.publicKey}
                          title="تدوير مفتاح WireGuard بدون انقطاع"
                          className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 font-semibold text-[10px]"
                        >
                          <KeyRound className="w-2.5 h-2.5" />
                          {rotatingKey === peer.publicKey ? '...' : 'تدوير'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Status Notice */}
      {notice && (
        <div
          role={notice.tone === 'err' ? 'alert' : 'status'}
          className={`rounded-lg px-3 py-2 text-xs font-medium ${
            notice.tone === 'ok'
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
              : 'bg-destructive/10 text-destructive border border-destructive/30'
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}
