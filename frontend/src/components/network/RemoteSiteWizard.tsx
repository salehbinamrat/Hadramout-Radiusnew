'use client';

import { useCallback, useEffect, useState } from 'react';
import { ageLabel } from '../../lib/device-observation';
import { apiAdmin } from '@/lib/api';

interface RemoteSiteSnippets {
  awsHubSteps: string;
  remoteDeviceSteps: string;
  optionalRadiusSteps: string | null;
  dellSummarySteps: string;
}

interface RemoteSiteItem {
  id: string;
  name: string;
  slot: number;
  kind: 'v7' | 'v6_l2tp' | 'relay';
  tunnelIp: string;
  nasSourceIp: string;
  wgPublicKey: string | null;
  existingPeer: boolean;
  hubPublicIp: string;
  hubTunnelIp: string;
  dellTunnelIp: string;
  wgInterface: string;
  wgPort: number;
  routerOsVersion: string;
  onboardingMode: string;
  radiusEnabled: boolean;
  apiPort: number;
  coaPort: number;
  routerId: string | null;
  dellApplied: boolean;
  dellAppliedAt: string | null;
  lastBackupPath: string | null;
  lastVerifiedAt: string | null;
  lastHandshakeAgeSec: number | null;
  lastReturnRouteOk: boolean;
  lastApiReachable: boolean;
  lastRadiusValidated: boolean;
  status: string;
  notes: string | null;
  snippets: RemoteSiteSnippets;
}

interface PreflightData {
  ok: boolean;
  code?: string;
  discovered?: {
    iface?: string;
    configExists?: boolean;
    dellTunnelIp?: string | null;
    hubEndpoint?: string | null;
    hubTunnelIp?: string | null;
    existingAllowedCidrs?: string[];
  } | null;
  live?: {
    interfaceUp?: boolean;
    localIp?: string | null;
    handshakeAgeSec?: number | null;
  } | null;
}

interface RemoteSitesListResponse {
  awsOnly?: boolean;
  helperInstalled: boolean;
  preflight: PreflightData;
  nextSuggestedSlot: number | null;
  sites: RemoteSiteItem[];
}

const STATUS_LABELS: Record<string, { label: string; tone: 'good' | 'info' | 'warn' }> = {
  radius_pending: { label: 'مزامنة RADIUS معلّقة', tone: 'warn' },
  connected: { label: 'تأكد مسار الاتصال وقت الفحص', tone: 'info' },
  dell_applied: { label: 'مطبّق على Dell — بانتظار المصافحة', tone: 'info' },
  configured: { label: 'تم الحفظ فقط (غير متصل بعد)', tone: 'warn' },
  degraded: { label: 'اتصال جزئي — راجع API أو المصافحة', tone: 'warn' },
  disconnected: { label: 'غير متصل', tone: 'warn' },
};

function derivePrefix(ip: string): string {
  const parts = ip.trim().split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.` : '';
}

interface GatewayChoice {id:string;name:string;host:string;hub:string;dell:string;iface:string;port:number}
export function RemoteSiteWizard({initialHost='',gateway,onSaved,initialAws=false,initialKind='v7'}:{
  initialAws?:boolean;initialKind?:'v7'|'v6_l2tp'|'relay';
  initialHost?:string;gateway?:GatewayChoice;onSaved?:(id:string)=>void
}) {
  const [loading, setLoading] = useState(true);
  const [helperInstalled, setHelperInstalled] = useState(false);
  const [preflight, setPreflight] = useState<PreflightData | null>(null);
  const [sites, setSites] = useState<RemoteSiteItem[]>([]);
  const [traffic,setTraffic]=useState<{id:string;rx:number;tx:number}>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [dellPreview, setDellPreview] = useState<Record<string, unknown> | null>(null);
  const [authorizeDell, setAuthorizeDell] = useState(false);
  const [authorizeRadius, setAuthorizeRadius] = useState(false);

  const [serverAwsOnly, setServerAwsOnly] = useState(false);
  const [awsOnly, setAwsOnly] = useState(initialAws);
  const [form, setForm] = useState({
    name: '',
    slot: '3', lanPrefix:'', nasKey:'',
    kind: initialKind,
    routerOsVersion: initialKind==='relay'?'any-relay':initialKind==='v6_l2tp'?'v6-l2tp':'v7',
    exactVersion: '',
    hubPublicIp: initialHost,
    hubTunnelIp: '',
    dellTunnelIp: '',
    tunnelIp: '',
    nasSourceIp: '',
    wgInterface: 'hrwg',
    wgPort: '51820',
    wgPublicKey: '',
    existingPeer: false,
    apiPort: gateway ? '8729' : '8728',
    coaPort: '3799',
    apiUsername: '',
    apiPassword: '',
    registerRouter: true,
    notes: '',
  });

  const loadSites = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiAdmin<RemoteSitesListResponse>('/api/network/remote-sites');
      setServerAwsOnly(data.awsOnly === true);
      if (data.awsOnly) setAwsOnly(true);
      setHelperInstalled(Boolean(data.helperInstalled));
      setPreflight(data.preflight ?? null);
      const visible=(data.sites||[]).filter(s=>!s.onboardingMode?.startsWith('gw_')&&(!(data.awsOnly||initialAws)||s.onboardingMode.startsWith('aws_')));
      setSites(visible);

      // Auto-populate discovered topology safely without hard-coding example IPs
      const disc = data.preflight?.discovered;
      const nextSlot = data.nextSuggestedSlot ?? 3;
      setForm((prev) => {
        if(gateway) {
          const prefix=derivePrefix(gateway.hub);
          const occupied=new Set(data.sites.flatMap(s=>[s.tunnelIp,s.nasSourceIp]).concat([gateway.hub,gateway.dell]));
          const address=Array.from({length:252},(_,i)=>prefix+(i+3)).find(ip=>!occupied.has(ip));
          return {...prev,slot:String(nextSlot),wgInterface:gateway.iface,hubPublicIp:gateway.host,
            wgPort:String(gateway.port),hubTunnelIp:gateway.hub,dellTunnelIp:gateway.dell,tunnelIp:address||''};
        }
        const endpointParts = (disc?.hubEndpoint || '').split(':');
        const discoveredHubIp = endpointParts[0] || prev.hubPublicIp;
        const discoveredPort = endpointParts[1] || prev.wgPort;
        const discoveredHubTunnel = disc?.hubTunnelIp || prev.hubTunnelIp;
        const discoveredDellTunnel = disc?.dellTunnelIp || prev.dellTunnelIp;
        const prefix = derivePrefix(discoveredHubTunnel || discoveredDellTunnel);
        const suggestedTunnel = prefix ? `${prefix}${nextSlot}` : prev.tunnelIp;

        return {
          ...prev,
          slot: String(nextSlot),
          wgInterface: disc?.iface || prev.wgInterface,
          hubPublicIp: prev.hubPublicIp || discoveredHubIp,
          wgPort: discoveredPort || prev.wgPort,
          hubTunnelIp: prev.hubTunnelIp || discoveredHubTunnel,
          dellTunnelIp: prev.dellTunnelIp || discoveredDellTunnel,
          tunnelIp: prev.tunnelIp || suggestedTunnel,
        };
      });

      setSelectedId(current => visible.some(site => site.id === current) ? current : visible[0]?.id ?? null);
      setDellPreview(null);
      setAuthorizeDell(false);
      setAuthorizeRadius(false);
    } catch {
      setNotice({ tone: 'warn', text: 'تعذّر تحميل بيانات المواقع البعيدة. تحقّق من الاتصال بالخادم.' });
    } finally {
      setLoading(false);
    }
  }, [gateway,initialAws]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  const [clock, setClock] = useState(0);
  useEffect(() => {
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const selectedSite = sites.find((s) => s.id === selectedId) ?? null;
  const standalone = serverAwsOnly || (selectedSite?.onboardingMode?.startsWith('aws_') ?? awsOnly);
  const directPpp = selectedSite?.kind === 'v6_l2tp' && selectedSite.onboardingMode.startsWith('aws_');
  const pendingSync = selectedSite?.status === 'radius_pending';

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2500);
    } catch {
      setNotice({ tone: 'warn', text: 'تعذّر النسخ التلقائي. حدّد النص وانسخه يدوياً.' });
    }
  };

  const handleSlotChange = (rawSlot: string) => {
    const clean = rawSlot.replace(/[^\d]/g, '').slice(0, 3);
    const prefix = derivePrefix(gateway?.hub || (awsOnly ? form.hubTunnelIp : form.dellTunnelIp || form.hubTunnelIp));
    setForm((prev) => ({
      ...prev,
      slot: clean,
      tunnelIp: prefix && clean ? `${prefix}${clean}` : prev.tunnelIp,
    }));
  };

  const handleCreateSite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || (gateway && !window.confirm(
      'حجز الموقع «'+form.name+'» عبر «'+gateway.name+'» على '+form.tunnelIp+
      '/32؟ سيُحفظ سجل الراوتر للإدارة فقط دون تطبيق الربط أو تفعيل RADIUS.'
    ))) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{ site: RemoteSiteItem; message: string }>('/api/network/remote-sites', {
        method: 'POST',
        body: JSON.stringify({
          gatewayId:gateway?.id,
          name: form.name,
          nasKey:!gateway&&form.registerRouter?form.nasKey||undefined:undefined,
          slot: Number(form.slot), lanPrefix:form.lanPrefix.trim()||undefined,
          kind: form.kind,
          routerOsVersion: form.exactVersion.trim() || form.routerOsVersion,
          tunnelIp: form.tunnelIp,
          nasSourceIp: form.kind === 'relay' ? form.nasSourceIp : form.tunnelIp,
          wgPublicKey: form.kind === 'v6_l2tp' ? null : (form.wgPublicKey.trim() || null),
          existingPeer: form.existingPeer,
          hubPublicIp: form.hubPublicIp,
          hubTunnelIp: form.hubTunnelIp,
          awsOnly,
          dellTunnelIp: awsOnly ? undefined : form.dellTunnelIp,
          wgInterface: form.wgInterface,
          wgPort: Number(form.wgPort) || 51820,
          apiPort: Number(form.apiPort) || (gateway ? 8729 : 8728),
          coaPort: Number(form.coaPort) || 3799,
          apiUsername: form.apiUsername.trim() || null,
          apiPassword: form.apiPassword || null,
          registerRouter: form.registerRouter,
          notes: form.notes.trim() || null,
        }),
      });
      setNotice({ tone: 'good', text: res.message || 'تم حفظ الموقع البعيد بنجاح.' });
      setForm((prev) => ({ ...prev, name: '',lanPrefix:'',nasKey:'', wgPublicKey: '', apiPassword: '', notes: '', exactVersion: '', nasSourceIp: '', apiUsername: '' }));
      onSaved?.(res.site.id);
      setSelectedId(res.site.id);
      setDellPreview(null);
      setAuthorizeDell(false);
      await loadSites();
    } catch (err: unknown) {
      setNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'تعذّر حفظ الموقع البعيد.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSiteAction = async (
    action: 'preview_dell' | 'apply_dell' | 'rollback_dell' | 'enable_radius' | 'disable_radius' | 'retry_radius' | 'reconnect',
    authorized = false,
  ) => {
    if (!selectedSite) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{
        preview?: Record<string, unknown>;
        message?: string;
        warning?: string | null;
      }>(`/api/network/remote-sites/${selectedSite.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action, authorized }),
      });
      if (action === 'preview_dell') {
        setDellPreview(res.preview ?? null);
        setNotice({ tone: 'good', text: 'تمت معاينة تعديل خادم Dell دون تنفيذ أي تغيير بعد.' });
      } else {
        setNotice({
          tone: res.warning ? 'warn' : 'good',
          text: res.warning || res.message || 'تم تنفيذ الإجراء بنجاح.',
        });
        setAuthorizeDell(false);
        setAuthorizeRadius(false);
        await loadSites();
      }
    } catch (err: unknown) {
      setNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'تعذّر تنفيذ الإجراء.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyLive = async () => {
    if (!selectedSite) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{
        checks: {
          actuallyConnected: boolean;
          radiusEnabled:boolean;radiusValidated:boolean;accountingReceivedAt?:string|null;
          transportReady: boolean;
          peerMatched?:boolean;rx?:number;tx?:number;
          pppPeerUp?: boolean;
          wgInterfaceUp: boolean;
          handshakeFresh: boolean;
          returnRouteReady: boolean;
          apiChecked: boolean;
          apiReachable: boolean;
        };
      }>(`/api/network/remote-sites/${selectedSite.id}/verify`, { method: 'POST' });

      const c = res.checks;
      setTraffic(c.peerMatched && typeof c.rx==='number' && typeof c.tx==='number'?{id:selectedSite.id,rx:c.rx,tx:c.tx}:undefined);
      setNotice({
        tone: c.actuallyConnected && !c.radiusEnabled ? 'good' : 'warn',
        text: c.radiusEnabled && c.transportReady ?
          (c.accountingReceivedAt?'رُصدت محاسبة عند آخر فحص. تحقق من قرار دخول الكرت والفصل بشكل مستقل.':
          'تأكد مسار النفق فقط. لم تُرصد محاسبة مطابقة. اختبر كرتًا وراجع المصدر والمنفذ.') +
          (c.apiChecked&&!c.apiReachable?' لم تتأكد إدارة الراوتر.':'')
          : c.actuallyConnected
          ? c.pppPeerUp ? 'تأكد مسار PPP. تحقق من حماية IPsec على البوابة بصورة مستقلة.' : c.apiReachable ? 'تأكد النفق ونجح اتصال الإدارة بالراوتر.' : 'تأكد النفق ورُصدت محاسبة حديثة. لم يُختبر اتصال الإدارة.'
          : c.peerMatched===false?'تعذّرت مطابقة النظير. تحقق من المفتاح العام وقصر AllowedIPs على عناوين الموقع وحدها وتحديث أداة الخادم.'
          : c.transportReady ? 'النفق متاح. تحقّق من عنوان إدارة الراوتر ومنفذه أو سجّل جلسة محاسبة تجريبية.'
            : directPpp ? 'تحقق من عنوان نظير PPP على AWS ومسار العودة وتحديث أداة الربط.' : 'تحقّق من مسارات العودة ومصافحة نظير الموقع ومن تحديث أداة الربط على الخادم.',
      });
      await loadSites();
    } catch (err: unknown) {
      setNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'تعذّر الفحص الحي للموقع.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveSite = async (removeFromDell: boolean, removeRouterRecord = false) => {
    if (!selectedSite) return;
    const effect = removeRouterRecord ? 'حذف سجل الموقع والراوتر معًا دون تعديل النفق' :
      removeFromDell ? 'إزالة المسار من Dell وحذف سجل الموقع مع إبقاء الراوتر' : 'حذف سجل الموقع فقط مع إبقاء الراوتر والمسار';
    if (!window.confirm(`هل تؤكد ${effect} للموقع ${selectedSite.name}؟`)) return;
    if (removeFromDell && !authorizeDell) {
      setNotice({ tone: 'warn', text: 'فعّل خيار تأكيد التفويض أولاً لإزالة مسارات الموقع من خادم Dell.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiAdmin<{ message: string }>(`/api/network/remote-sites/${selectedSite.id}`, {
        method: 'DELETE',
        body: JSON.stringify({
          removeFromDell,
          removeRouterRecord,
          authorized: true,
        }),
      });
      setNotice({ tone: 'good', text: res.message || 'تمت إزالة الموقع المحدد بأمان.' });
      setSelectedId(null);
      setDellPreview(null);
      setAuthorizeDell(false);
      await loadSites();
    } catch (err: unknown) {
      setNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'تعذّرت إزالة الموقع.',
      });
    } finally {
      setBusy(false);
    }
  };

  const hubDisplay = selectedSite?.hubTunnelIp || form.hubTunnelIp || 'Hub WG';
  const dellDisplay = selectedSite?.dellTunnelIp || form.dellTunnelIp || 'Dell WG';
  const siteDisplay = selectedSite?.tunnelIp || form.tunnelIp || 'Site WG';

  return (
    <div className="hr-remote-wizard" dir="rtl">
      {/* Live Network Topology Diagram */}
      <div className="hr-path" dir="ltr" aria-label="مخطط الشبكة البعيدة">
        <b>
          Remote Site
          <small>{siteDisplay}</small>
        </b>
        <span>⇄</span>
        <b>
          {gateway?.name || 'AWS Hub'}
          <small>{hubDisplay}</small>
        </b>
        {!standalone && <><span>⇄</span>
        <b>
          Dell RadiusPlus
          <small>{dellDisplay}</small>
        </b></>}
      </div>

      {/* Dell Local Helper Status */}
      {gateway ? null : standalone ? <p>خدمات الموقع على AWS مباشرة. راجع النفق ومسار العودة قبل تفعيل المصادقة.</p> : <div className={helperInstalled ? 'hr-good' : 'hr-warning'} style={{ marginTop: 12 }}>
        <strong>
          {helperInstalled
            ? 'الخدمة المحلية المقيّدة على خادم Dell جاهزة'
            : 'أداة خادم Dell المحلية غير مثبّتة بعد'}
        </strong>
        <p>
          {helperInstalled
            ? `واجهة WireGuard المكتشفة: ${preflight?.discovered?.iface || 'hrwg'} · حالة الواجهة: ${
                preflight?.live?.interfaceUp ? 'نشطة (UP)' : 'غير نشطة'
              } · جميع عمليات خادم Dell تُدار من هنا دون شاشة طرفية.`
            : 'يمكنك حفظ المواقع وتوليد أوامر AWS وMikroTik الآن، ولتطبيق مسارات Dell من اللوحة ثبّت install-remote-site-helper.sh مرة واحدة كـ root.'}
        </p>
      </div>}

      {notice && (
        <div role="status" className={notice.tone === 'good' ? 'hr-good' : 'hr-warning'} style={{ marginTop: 12 }}>
          <p>{notice.text}</p>
        </div>
      )}

      {/* Step 1: Add Remote Site Form */}
      <form className="hr-step" onSubmit={handleCreateSite}>
        <h3>
          <span>١</span> إضافة موقع بعيد جديد (وضع الإدارة فقط افتراضياً)
        </h3>
        <p>
          لا يغيّر المعالج إعدادات HotSpot أو PPPoE أو Starlink أو NAT أو الراوتر الرئيسي تلقائياً، ولا يطلب أو يخزّن أي مفتاح خاص.
        </p>

        <div className="hr-grid">
          {!gateway && <label>
            استضافة الموقع الجديد
            <select disabled={serverAwsOnly||initialAws} value={awsOnly?'aws':'hybrid'} onChange={e=>setAwsOnly(e.target.value==='aws')}>
              <option value="aws">AWS فقط</option>
              {!serverAwsOnly&&!initialAws&&<option value="hybrid">بوابة VPS مع Dell</option>}
            </select>
          </label>}
          <label>
            اسم الموقع البعيد
            <input
              type="text"
              required
              maxLength={gateway?36:120}
              placeholder={gateway?"المكلا":"فرع تريم الشرقي"}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label>شبكة الفرع الخاصة (اختياري)
            <input dir="ltr" value={form.lanPrefix} maxLength={18} onChange={e=>setForm({...form,lanPrefix:e.target.value})}/>
            <small>اكتب شبكة CIDR لاكتشاف التداخل. لن نضيف مسارًا لشبكة المشتركين. بدونها يقتصر الفحص على العناوين المسجلة.</small>
          </label>
          <label>
            إصدار MikroTik وطريقة الربط
            <select
              value={form.routerOsVersion}
              onChange={(e) => {
                const ver = e.target.value;
                const kind = ver === 'v6-l2tp' ? 'v6_l2tp' : ver === 'any-relay' ? 'relay' : 'v7';
                setForm({ ...form, routerOsVersion: ver, kind, exactVersion: '' });
              }}
            >
              <option value="v7.15+">WireGuard (7.15+)</option>
              <option value="v7">WireGuard مباشر</option>
              {!gateway&&<option value="v6-l2tp">L2TP/IPsec إلى AWS</option>}
              <option value="any-relay">وسيط Linux</option>
            </select>
            <small>
              {form.kind === 'relay' ? 'للإصدارات القديمة أو غير المعروفة، يتولى وسيط Linux النفق عبر مسار خاص.'
                : form.kind === 'v6_l2tp' ? 'تحقّق من توافق الجهاز مع نفق L2TP المحمي بـ IPsec قبل الربط المباشر.'
                : form.routerOsVersion === 'v7.15+' ? 'تحقّق من دعم WireGuard وMessage-Authenticator على الجهاز قبل التفعيل.'
                : 'تحقّق من دعم WireGuard على الراوتر. للإصدارات القديمة أو غير المعروفة اختر وسيط Linux.'}
            </small>
          </label>
          <label>
            رقم إصدار RouterOS (اختياري)
            <input dir="ltr" autoComplete="off" placeholder="6.49.17 / 7.18.2" maxLength={80}
              value={form.exactVersion} onChange={(e) => setForm({ ...form, exactVersion: e.target.value })} />
            <small>رقم الإصدار وحده لا يثبت التوافق. اختبر RADIUS والمحاسبة والفصل كلًا على حدة.</small>
          </label>
          <label>
            رقم الموقع الفريد (3–254)
            <input
              dir="ltr"
              inputMode="numeric"
              required
              value={form.slot}
              onChange={(e) => handleSlotChange(e.target.value)}
            />
          </label>
          <label>
            عنوان نفق الموقع البعيد (/32)
            <input
              dir="ltr"
              required
              placeholder="10.x.x.3"
              value={form.tunnelIp}
              onChange={(e) => setForm({ ...form, tunnelIp: e.target.value })}
            />
          </label>
          {form.kind === 'relay' && (
            <label>
              عنوان مصدر NAS للراوتر (LAN IP)
              <input
                dir="ltr"
                required
                placeholder="192.168.x.1"
                value={form.nasSourceIp}
                onChange={(e) => setForm({ ...form, nasSourceIp: e.target.value })}
              />
            </label>
          )}
          {!gateway&&<><label>
            عنوان IPv4 العام لبوابة AWS
            <input
              dir="ltr"
              required
              placeholder="Public IPv4"
              value={form.hubPublicIp}
              onChange={(e) => setForm({ ...form, hubPublicIp: e.target.value })}
            />
          </label>
          <label>
            عنوان نفق بوابة AWS (Hub)
            <input
              dir="ltr"
              required
              placeholder="10.x.x.1"
              value={form.hubTunnelIp}
              onChange={(e) => setForm({ ...form, hubTunnelIp: e.target.value })}
            />
          </label>
          {!awsOnly && <label>
            عنوان نفق خادم Dell (RadiusPlus)
            <input
              dir="ltr"
              required
              placeholder="10.x.x.2"
              value={form.dellTunnelIp}
              onChange={(e) => setForm({ ...form, dellTunnelIp: e.target.value })}
            />
          </label>}
          </>}
          {form.kind !== 'v6_l2tp' && (
            <label>
              المفتاح العام لـ WireGuard (اختياري — لا تدخل المفتاح الخاص أبداً)
              <input
                dir="ltr"
                placeholder="Base64 PublicKey (44 chars)"
                value={form.wgPublicKey}
                onChange={(e) => setForm({ ...form, wgPublicKey: e.target.value })}
              />
            </label>
          )}
          {!gateway&&form.registerRouter&&<label>سر NAS للضبط اليدوي
            <input type="password" dir="ltr" required autoComplete="new-password" minLength={16} maxLength={96}
              value={form.nasKey} onChange={e=>setForm({...form,nasKey:e.target.value})}/>
            <small>احفظ 16 إلى 96 محرفًا إنجليزيًا أو رقمًا أو _!@%+=.- في مدير كلمات المرور. أدخل السر نفسه محليًا بعد التحقق من النفق.</small>
          </label>}
          <label>
            منفذ API للراوتر
            {gateway&&<small>التسجيل التلقائي المباشر يتطلب API-SSL على 8729 بشهادة موثوقة تطابق عنوان النفق. اترك الحساب فارغًا حتى تطابق الجهاز.</small>}
            <input
              dir="ltr"
              inputMode="numeric"
              value={form.apiPort}
              onChange={(e) => setForm({ ...form, apiPort: e.target.value })}
            />
          </label>
          <label>
            مستخدم إدارة API (اختياري للحفظ)
            {awsOnly && <small>للربط اليدوي بنظير WireGuard جديد اترك الحساب فارغًا واعتمد المفتاح العام وتحقق من المصافحة ومسار العودة. في الربط المُدار أو PPP تحقق من API خلال خمس دقائق من التفعيل.</small>}
            <input
              dir="ltr"
              value={form.apiUsername}
              onChange={(e) => setForm({ ...form, apiUsername: e.target.value })}
            />
          </label>
          <label>
            كلمة مرور API (تُشفّر AES-256-GCM)
            <input
              type="password"
              dir="ltr"
              autoComplete="new-password"
              value={form.apiPassword}
              onChange={(e) => setForm({ ...form, apiPassword: e.target.value })}
            />
          </label>
        </div>

        <label className="hr-confirm">
          <input
            type="checkbox"
            checked={form.existingPeer}
            onChange={(e) => setForm({ ...form, existingPeer: e.target.checked })}
          />
          هذا نظير WireGuard قائم ومُعدّ مسبقاً (حافظ على مفاتيحه دون إعادة توليد).
        </label>

        <label className="hr-confirm">
          <input
            type="checkbox"
            disabled={Boolean(gateway)}
            checked={form.registerRouter}
            onChange={(e) => setForm({ ...form, registerRouter: e.target.checked })}
          />
          تسجيل الراوتر تلقائياً في وحدة الراوترات/NAS بسر RADIUS فريد (يبقى بوضع الإدارة فقط حتى تفعيل RADIUS صراحة).
        </label>

        <div className="hr-actions">
          <button type="submit" className="hr-primary" disabled={busy}>
            {busy ? 'جارٍ الحفظ...' : '+ حفظ الموقع البعيد وتوليد الخطوات'}
          </button>
        </div>
      </form>

      {!gateway && <>
      {/* Step 2: Saved Remote Sites & Lifecycle */}
      <div className="hr-step">
        <h3>
          <span>٢</span> المواقع البعيدة المسجّلة <small>{sites.length}</small>
        </h3>
        {loading ? (
          <p>جارٍ تحميل المواقع البعيدة...</p>
        ) : sites.length === 0 ? (
          <p>لا توجد مواقع بعيدة مسجّلة بعد. أضف أول موقع من النموذج أعلاه.</p>
        ) : (
          <div className="hr-remote-list">
            {sites.map((site) => {
              const badge = STATUS_LABELS[site.status] || STATUS_LABELS.configured;
              return (
                <button
                  key={site.id}
                  type="button"
                  aria-pressed={selectedId === site.id}
                  disabled={busy}
                  className={`hr-remote-card ${selectedId === site.id ? 'is-selected' : ''}`}
                  onClick={() => {
                    setSelectedId(site.id);
                    setDellPreview(null);
                    setAuthorizeDell(false);
                    setAuthorizeRadius(false);
                  }}
                >
                  <div>
                    <strong>
                      #{site.slot} · {site.name}
                    </strong>
                    <small dir="ltr">
                      {site.tunnelIp} · {site.routerOsVersion === 'any-relay' ? 'إصدار RouterOS غير محدد' : 'RouterOS ' + site.routerOsVersion}{site.kind === 'relay' ? ` (NAS ${site.nasSourceIp})` : ''}
                    </small>
                  </div>
                  <span className={`hr-pill hr-pill-${badge.tone}`}>{badge.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Step 3: Selected Site Dell Control, Separate AWS/MikroTik Commands & Live Health */}
      {selectedSite && (
        <>
          <div className="hr-step">
            <h3>
              <span>٣</span> نتائج آخر فحص للاتصال — {selectedSite.name}
            </h3>
            {standalone&& !directPpp && !selectedSite.radiusEnabled && !selectedSite.existingPeer&&<form
              key={selectedSite.id} onSubmit={async e=>{
                e.preventDefault();
                const wgPublicKey=String(new FormData(e.currentTarget).get('peer')||'').trim();
                if(!confirm('تأكيد اعتماد المفتاح العام لهذا الموقع؟ سيُلغى الفحص السابق. يجب إعداد الطرف الآخر ومراجعة إلغاء المفتاح القديم على الخادم.'))return;
                setBusy(true);setTraffic(undefined);
                try{
                  await apiAdmin(`/api/network/remote-sites/${selectedSite.id}`,{method:'PATCH',body:JSON.stringify({action:'update_meta',wgPublicKey,authorized:true})});
                  await loadSites();setNotice({tone:'warn',text:'حُفظ المفتاح العام. طابق النظير على الخادم ثم افحص النفق.'});
                }catch{setNotice({tone:'warn',text:'تعذر اعتماد المفتاح. راجع التفويض وتفرّد المفتاح.'})}
                finally{setBusy(false)}
              }}>
              <label>المفتاح العام للفرع فقط<input name="peer" required dir="ltr" autoComplete="off" minLength={44} maxLength={44} defaultValue={selectedSite.wgPublicKey||''}/></label>
              <button className="hr-button" disabled={busy}>اعتماد المفتاح العام</button></form>}
            {selectedSite.routerId&&<a className="underline" href={'/admin/network/routers/'+encodeURIComponent(selectedSite.routerId)}>تشخيص اتصال الراوتر</a>}
            {traffic?.id===selectedSite.id&&<p>وقت الفحص · استلام {traffic.rx} بايت · إرسال {traffic.tx} بايت</p>}
            {clock > 0 && <p>{ageLabel(selectedSite.lastVerifiedAt, clock)}</p>}
            <div className="hr-status-grid">
              <div className="hr-status-box">
                <small>حفظ الإعدادات</small>
                <strong>محفوظ ({pendingSync ? 'مزامنة معلّقة' : selectedSite.radiusEnabled ? 'وضع RADIUS' : 'الإدارة فقط'})</strong>
              </div>
              {!standalone && <div className="hr-status-box">
                <small>تطبيق خادم Dell</small>
                <strong>{selectedSite.dellApplied ? 'مطبّق مع نسخة احتياطية' : 'بانتظار التطبيق'}</strong>
              </div>}
              <div className="hr-status-box">
                <small>{directPpp ? 'نظير PPP على AWS' : 'مصافحة WireGuard'}</small>
                <strong>
                  {directPpp ? (selectedSite.lastReturnRouteOk ? 'تأكد المسار وقت الفحص، راجع IPsec' : 'لم يتأكد المسار') :
                    typeof selectedSite.lastHandshakeAgeSec === 'number' && Number.isSafeInteger(selectedSite.lastHandshakeAgeSec) && selectedSite.lastHandshakeAgeSec >= 0
                    ? `قبل الفحص بـ ${selectedSite.lastHandshakeAgeSec} ثانية`
                    : 'غير معروفة / لا توجد مصافحة'}
                </strong>
              </div>
              <div className="hr-status-box">
                <small>مسار العودة إلى الخادم</small>
                <strong>{selectedSite.lastReturnRouteOk ? 'تأكد وقت الفحص' : 'غير متحقق'}</strong>
              </div>
              <div className="hr-status-box">
                <small>وصول API للراوتر</small>
                <strong>{selectedSite.lastApiReachable ? 'استجاب وقت الفحص' : 'لم يتأكد الاتصال'}</strong>
              </div>
              <div className="hr-status-box">
                <small>محاسبة RADIUS وقت الفحص</small>
                <strong>
                  {pendingSync ? 'لم تتأكد المزامنة' : selectedSite.radiusEnabled
                    ? selectedSite.lastRadiusValidated
                      ? 'رُصدت محاسبة خلال 30 دقيقة'
                      : 'مفعّل — بانتظار جلسة اختبار'
                    : 'غير مفعّل (إدارة فقط)'}
                </strong>
              </div>
            </div>

            <div className="hr-actions">
              <button type="button" className="hr-primary" disabled={busy} onClick={handleVerifyLive}>
                فحص الاتصال الحي الآن
              </button>
              {!standalone && <button type="button" disabled={busy} onClick={() => handleSiteAction('preview_dell', false)}>
                معاينة تعديل Dell (بدون تنفيذ)
              </button>}
            </div>

            {!standalone && <>
            {dellPreview && (
              <pre dir="ltr">{JSON.stringify(dellPreview, null, 2)}</pre>
            )}

            <label className="hr-confirm">
              <input
                type="checkbox"
                checked={authorizeDell}
                onChange={(e) => setAuthorizeDell(e.target.checked)}
              />
              أؤكد تفويض خادم Dell لتنفيذ التعديل المحدد للموقع #{selectedSite.slot} ({selectedSite.tunnelIp}) فقط دون تعديل المسار الافتراضي أو نفق AWS–Dell.
            </label>

            <div className="hr-actions">
              <button
                type="button"
                className="hr-primary"
                disabled={busy || !authorizeDell}
                onClick={() => handleSiteAction('apply_dell', true)}
              >
                تطبيق على خادم Dell (مع نسخة احتياطية)
              </button>
              <button
                type="button"
                disabled={busy || !authorizeDell}
                onClick={() => handleSiteAction('reconnect', true)}
              >
                إعادة ربط هذا الموقع على Dell
              </button>
              <button
                type="button"
                disabled={busy || !authorizeDell}
                onClick={() => handleSiteAction('rollback_dell', true)}
              >
                تراجع لآخر نسخة احتياطية
              </button>
            </div></>}
            <div className="hr-actions">
              {selectedSite.radiusEnabled || pendingSync ? <p>أوقف RADIUS وأكمل المزامنة قبل حذف الموقع.</p> : <>
                <button type="button" disabled={busy} onClick={() => handleRemoveSite(false)}>حذف سجل الموقع فقط</button>
                {selectedSite.routerId && <button type="button" disabled={busy} onClick={() => handleRemoveSite(false, true)}>
                  حذف سجل الموقع والراوتر
                </button>}
                {!standalone && selectedSite.dellApplied && <button type="button" disabled={busy || !authorizeDell}
                  onClick={() => handleRemoveSite(true)}>إزالة مسار Dell وسجل الموقع</button>}
              </>}
            </div>
          </div>

          <div className="hr-step">
            <h3>
              <span>٤</span> أوامر منفصلة وقصيرة للنسخ (AWS من الجوال + الراوتر البعيد)
            </h3>

            <div className="hr-snippet-card">
              <div className="hr-snippet-head">
                <strong>تجهيز بوابة AWS والتحقق من المسار</strong>
                <button
                  type="button"
                  onClick={() => copyText('aws', selectedSite.snippets.awsHubSteps)}
                >
                  {copiedKey === 'aws' ? 'تم النسخ ✓' : 'نسخ أوامر AWS'}
                </button>
              </div>
              <pre dir="ltr">{selectedSite.snippets.awsHubSteps}</pre>
            </div>

            <div className="hr-snippet-card">
              <div className="hr-snippet-head">
                <strong>
                  {selectedSite.kind === 'v7'
                    ? `أوامر MikroTik RouterOS ${selectedSite.routerOsVersion} (وضع الإدارة فقط)`
                    : selectedSite.kind === 'v6_l2tp'
                      ? 'أوامر MikroTik RouterOS المباشرة (L2TP/IPsec — وضع الإدارة فقط)'
                      : 'أوامر وسيط Linux وراوتر RouterOS'}
                </strong>
                <button
                  type="button"
                  onClick={() => copyText('router', selectedSite.snippets.remoteDeviceSteps)}
                >
                  {copiedKey === 'router' ? 'تم النسخ ✓' : 'نسخ أوامر الموقع'}
                </button>
              </div>
              <pre dir="ltr">{selectedSite.snippets.remoteDeviceSteps}</pre>
            </div>

            {/* Separate explicit authorization block for RADIUS */}
            <div className="hr-info">
              <strong>تفعيل مصادقة RADIUS والمحاسبة و CoA (إجراء اختياري مستقل)</strong>
              <p>
                الوضع الافتراضي هو الإدارة فقط. لا يُفعّل RADIUS على هذا الموقع إلا بعد نجاح النفق وتأكيد التفويض المستقل أدناه.
              </p>
              <label className="hr-confirm" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={authorizeRadius}
                  onChange={(e) => setAuthorizeRadius(e.target.checked)}
                />
                أؤكد {pendingSync ? 'إعادة مزامنة وضع ' + (selectedSite.radiusEnabled ? 'تفعيل' : 'إيقاف') : selectedSite.radiusEnabled ? 'إيقاف' : 'تفعيل'} RADIUS لهذا الموقع فقط ({selectedSite.nasSourceIp}).
              </label>
              <div className="hr-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="hr-primary"
                  disabled={busy || !authorizeRadius}
                  onClick={() =>
                    handleSiteAction(pendingSync ? 'retry_radius' : selectedSite.radiusEnabled ? 'disable_radius' : 'enable_radius', true)
                  }
                >
                  {pendingSync ? 'إعادة مزامنة RADIUS' : selectedSite.radiusEnabled ? 'إيقاف RADIUS والعودة لوضع الإدارة فقط' : 'تفعيل RADIUS لهذا الموقع'}
                </button>
              </div>
            </div>

            {!pendingSync && selectedSite.snippets.optionalRadiusSteps && (
              <div className="hr-snippet-card">
                <div className="hr-snippet-head">
                  <strong>قائمة مراجعة الراديوس والفصل. أنشئ السكربت من صفحة الراوتر</strong>
                  <button
                    type="button"
                    onClick={() => copyText('radius', selectedSite.snippets.optionalRadiusSteps || '')}
                  >
                    {copiedKey === 'radius' ? 'تم النسخ ✓' : 'نسخ أوامر RADIUS'}
                  </button>
                </div>
                <pre dir="ltr">{selectedSite.snippets.optionalRadiusSteps}</pre>
              </div>
            )}
          </div>
        </>
      )}
      </>}
    </div>
  );
}
