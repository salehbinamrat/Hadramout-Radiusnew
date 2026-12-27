'use client';

import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Clock,
  Copy,
  Download,
  Power,
  Radio,
  RefreshCw,
  Search,
  Signal,
  Terminal,
  Users,
  Wifi,
} from 'lucide-react';
import { apiAdmin } from '@/lib/api';

const QUICK_API = '/api/antennas/quick-services';

type DeviceOs = 'airos' | 'routeros';
type HealthLevel = 'healthy' | 'warning' | 'critical' | 'offline';

interface AntennaQuickItem {
  id: string;
  name: string;
  address: string;
  mac: string | null;
  state: string;
  routerId: string;
  routerName: string;
  lastSeen: string | null;
  signal: number | null;
  ccq: number | null;
  clientsCount: number | null;
  latencyMs: number | null;
  uptimeSec: number | null;
  health: {
    level: HealthLevel;
    label: string;
    reasons: string[];
  };
  schedule: {
    enabled: boolean;
    watchdogEnabled: boolean;
    deviceOs: DeviceOs;
    intervalDays: number;
    preferredHour: number;
    nextRebootAt: string | null;
    lastRebootAt: string | null;
    lastRebootStatus: string | null;
    lastRebootError: string | null;
    lastRebootTrigger: string | null;
    lastWatchdogRebootAt: string | null;
    rebootCount: number;
    snippet: string;
  };
}

interface DraftTimer {
  enabled: boolean;
  watchdogEnabled: boolean;
  deviceOs: DeviceOs;
  intervalDays: number;
  preferredHour: number;
}

interface DetectedDevice {
  host: string;
  port: number;
  deviceOs: DeviceOs;
  osLabel: string;
  model: string;
  firmware: string;
  mac: string | null;
  fingerprint: string;
}

const INTERVAL_OPTIONS = [
  { value: 7, label: 'كل أسبوع (7 أيام)' },
  { value: 3, label: 'كل 3 أيام' },
  { value: 1, label: 'كل يوم (24 ساعة)' },
  { value: 14, label: 'كل أسبوعين (14 يومًا)' },
  { value: 30, label: 'كل شهر (30 يومًا)' },
];

const HOURS = Array.from({ length: 24 }, (_, h) => ({
  value: h,
  label: `${String(h).padStart(2, '0')}:00 بتوقيت عدن`,
}));

const HEALTH_STYLE: Record<HealthLevel, { bg: string; fg: string; dot: string; border: string }> = {
  healthy: { bg: 'var(--aq-success-bg)', fg: 'var(--aq-success)', dot: '#10b981', border: 'var(--aq-success-border)' },
  warning: { bg: 'var(--aq-warn-bg)', fg: 'var(--aq-warn)', dot: '#f59e0b', border: 'var(--aq-warn-border)' },
  critical: { bg: 'var(--aq-error-bg)', fg: 'var(--aq-error)', dot: '#ef4444', border: 'var(--aq-error-border)' },
  offline: { bg: 'var(--muted)', fg: 'var(--muted-foreground)', dot: 'var(--muted-foreground)', border: 'var(--border)' },
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString('ar-YE', {
    timeZone: 'Asia/Aden',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatUptime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  if (days > 0) return `${days}ي ${hours}س`;
  const mins = Math.floor((sec % 3600) / 60);
  return `${hours}س ${mins}د`;
}

function triggerLabel(trigger: string | null): string {
  if (trigger === 'SCHEDULED') return 'تلقائي';
  if (trigger === 'WATCHDOG') return 'حارس التجمّد';
  return 'يدوي';
}

const btnBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 12px',
  borderRadius: '10px',
  fontSize: '12px',
  fontWeight: 600,
  border: '1px solid var(--border)',
  background: 'var(--card)',
  color: 'var(--foreground)',
  cursor: 'pointer',
  transition: 'background 0.15s ease',
};

const btnBlue: React.CSSProperties = {
  ...btnBase,
  background: '#2563eb',
  borderColor: '#2563eb',
  color: '#fff',
};

const btnDangerOutline: React.CSSProperties = {
  ...btnBase,
  background: 'var(--aq-error-bg)',
  borderColor: 'var(--aq-error-border)',
  color: 'var(--aq-error)',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: '10px',
  border: '1px solid var(--border)',
  background: 'var(--card)',
  fontSize: '13px',
  color: 'var(--foreground)',
};

export function AntennaQuickServicesPanel({
  canReboot,
  onNavigate,
}: {
  canReboot: boolean;
  onNavigate: (tab: string) => void;
}) {
  const [items, setItems] = useState<AntennaQuickItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, DraftTimer>>({});
  const [confirmAction, setConfirmAction] = useState<{ id: string; kind: 'reboot' | 'wireless' } | null>(null);
  const [liveOutput, setLiveOutput] = useState<Record<string, { command: string; output: string }>>({});
  const [showSnippetId, setShowSnippetId] = useState<string | null>(null);

  // Auto-detect bar open by default when no antennas enrolled, toggleable from top bar
  const [showDetect, setShowDetect] = useState(true);
  const [detectForm, setDetectForm] = useState({ host: '', port: '22', username: 'ubnt', password: '' });
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<DetectedDevice | null>(null);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await apiAdmin<{ success: boolean; items: AntennaQuickItem[] }>(QUICK_API, {
        cache: 'no-store',
      });
      if (!res?.success) throw new Error('تعذّر تحميل قائمة الأنتينات.');
      setItems(res.items);
      const nextDrafts: Record<string, DraftTimer> = {};
      for (const item of res.items) {
        nextDrafts[item.id] = {
          enabled: item.schedule.enabled,
          watchdogEnabled: item.schedule.watchdogEnabled,
          deviceOs: item.schedule.deviceOs,
          intervalDays: item.schedule.intervalDays,
          preferredHour: item.schedule.preferredHour,
        };
      }
      setDrafts(nextDrafts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر تحميل خدمات الأنتينات.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function updateDraft(id: string, patch: Partial<DraftTimer>) {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] ?? { enabled: false, watchdogEnabled: false, deviceOs: 'airos', intervalDays: 7, preferredHour: 4 }),
        ...patch,
      },
    }));
  }

  async function runAutoDetect() {
    if (detecting) return;
    setDetecting(true);
    setError('');
    setNotice('');
    setDetected(null);
    try {
      const res = await apiAdmin<{ success: boolean; detected?: DetectedDevice; error?: string }>(QUICK_API, {
        method: 'POST',
        body: JSON.stringify({
          action: 'auto_detect',
          host: detectForm.host.trim(),
          port: Number(detectForm.port) || 22,
          username: detectForm.username.trim(),
          password: detectForm.password,
        }),
      });
      if (!res?.success || !res.detected) throw new Error(res?.error || 'تعذّر الفحص التلقائي.');
      setDetected(res.detected);
      setNotice(`تم الكشف عن الجهاز بنجاح: ${res.detected.osLabel} · ${res.detected.model}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر الفحص التلقائي عبر SSH.');
    } finally {
      setDetecting(false);
    }
  }

  async function saveSchedule(item: AntennaQuickItem) {
    if (!canReboot || busyId) return;
    const d = drafts[item.id];
    if (!d) return;
    setBusyId(item.id);
    setNotice('');
    setError('');
    try {
      const res = await apiAdmin<{ success: boolean; schedule: { nextRebootAt: string | null } }>(QUICK_API, {
        method: 'POST',
        body: JSON.stringify({
          action: 'set_reboot_schedule',
          nodeId: item.id,
          enabled: d.enabled,
          watchdogEnabled: d.watchdogEnabled,
          intervalDays: d.intervalDays,
          preferredHour: d.preferredHour,
          deviceOs: d.deviceOs,
        }),
      });
      if (!res?.success) throw new Error('تعذّر حفظ الإعدادات.');
      setNotice(
        d.enabled
          ? `تم حفظ مؤقت «${item.name}» كل ${d.intervalDays} يوم (الموعد القادم: ${formatDateTime(res.schedule.nextRebootAt)})${d.watchdogEnabled ? ' + حارس التجمّد مفعّل' : ''}.`
          : `تم تحديث إعدادات «${item.name}»${d.watchdogEnabled ? ' (حارس التجمّد مفعّل)' : ''}.`
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر حفظ المؤقت.');
    } finally {
      setBusyId(null);
    }
  }

  async function runAction(
    item: AntennaQuickItem,
    kind: 'reboot_now' | 'quick_check' | 'wireless_reset' | 'backup_config'
  ) {
    if (!canReboot || busyId) return;
    const deviceOs = drafts[item.id]?.deviceOs ?? item.schedule.deviceOs;
    setBusyId(item.id);
    setNotice('');
    setError('');
    setConfirmAction(null);
    try {
      const res = await apiAdmin<{
        success: boolean;
        command: string;
        output?: string;
        filename?: string;
        content?: string;
        error?: string;
      }>(QUICK_API, {
        method: 'POST',
        body: JSON.stringify({
          action: kind,
          nodeId: item.id,
          deviceOs,
          ...(kind === 'reboot_now' || kind === 'wireless_reset' ? { confirmed: true } : {}),
        }),
      });
      if (!res?.success) throw new Error(res?.error || 'تعذّر تنفيذ الأمر.');

      if (kind === 'backup_config' && res.content && res.filename) {
        const blob = new Blob([res.content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setNotice(`تم تنزيل النسخة الاحتياطية الحقيقية: ${res.filename}`);
        return;
      }

      if (res.output !== undefined) {
        setLiveOutput((prev) => ({ ...prev, [item.id]: { command: res.command, output: res.output ?? '' } }));
      }
      setNotice(
        kind === 'reboot_now'
          ? `تم إرسال أمر إعادة التشغيل الحقيقي إلى «${item.name}» بنجاح.`
          : kind === 'wireless_reset'
            ? `تمت إعادة تهيئة البث اللاسلكي لـ «${item.name}» بنجاح.`
            : `تم فحص «${item.name}» عبر SSH بنجاح.`
      );
      if (kind === 'reboot_now') await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل تنفيذ الأمر عبر SSH.');
    } finally {
      setBusyId(null);
    }
  }

  async function copyText(text: string, label = 'تم النسخ بنجاح.') {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(label);
    } catch {
      setNotice('انسخ النص يدويًا من المربع.');
    }
  }

  return (
    <section
      className="antenna-quick"
      dir="rtl"
      style={{
        display: 'grid',
        gap: '16px',
        padding: 'clamp(6px, 4vw, 18px)',
        borderRadius: '18px',
        background: 'var(--muted)',
        border: '1px solid var(--border)',
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '12px',
              background: 'var(--aq-success-bg)',
              color: 'var(--aq-success)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Radio size={22} />
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: 'var(--foreground)' }}>
              الخدمات السريعة ومؤقت إعادة تشغيل الأنتينات
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--muted-foreground)' }}>
              لوحة التحكم السريعة لإدارة الأنتينات وجدولة إعادة التشغيل
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button type="button" style={btnBase} onClick={() => setShowDetect((v) => !v)}>
            <Search size={14} />
            فحص تلقائي لجهاز جديد
          </button>
          <button type="button" style={btnBlue} onClick={() => onNavigate('new')}>
            + ربط أنتينا جديدة
          </button>
          <button type="button" style={btnBase} onClick={() => onNavigate('management')}>
            شبكة الإدارة
          </button>
          <button type="button" style={btnBase} disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} />
            تحديث
          </button>
        </div>
      </div>

      {/* Auto-Detect Bar */}
      {showDetect && (
        <div
          style={{
            padding: '14px 16px',
            borderRadius: '14px',
            border: '1px solid var(--border)',
            background: 'var(--card)',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
            display: 'grid',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))',
              gap: '10px',
              alignItems: 'end',
            }}
          >
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 600, color: 'var(--foreground)' }}>
              عنوان IP
              <input
                type="text"
                dir="ltr"
                placeholder="192.168.1.20"
                value={detectForm.host}
                onChange={(e) => setDetectForm((f) => ({ ...f, host: e.target.value }))}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 600, color: 'var(--foreground)' }}>
              المنفذ
              <input
                type="text"
                dir="ltr"
                placeholder="22"
                value={detectForm.port}
                onChange={(e) => setDetectForm((f) => ({ ...f, port: e.target.value }))}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 600, color: 'var(--foreground)' }}>
              اسم المستخدم
              <input
                type="text"
                dir="ltr"
                placeholder="ubnt"
                value={detectForm.username}
                onChange={(e) => setDetectForm((f) => ({ ...f, username: e.target.value }))}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 600, color: 'var(--foreground)' }}>
              كلمة المرور
              <input
                type="password"
                placeholder="••••••••"
                value={detectForm.password}
                onChange={(e) => setDetectForm((f) => ({ ...f, password: e.target.value }))}
                style={inputStyle}
              />
            </label>
            <button
              type="button"
              style={{ ...btnBase, height: '36px', borderColor: 'var(--border)', background: 'var(--muted)' }}
              disabled={detecting || !detectForm.host.trim() || !detectForm.password}
              onClick={() => void runAutoDetect()}
            >
              <Search size={14} />
              {detecting ? 'جارٍ الفحص...' : 'اكتشف تلقائيًا'}
            </button>
          </div>

          {detected && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                background: 'var(--aq-success-bg)',
                border: '1px solid var(--aq-success-border)',
                color: 'var(--aq-success)',
                fontSize: '12px',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span>
                ✓ تم الكشف عن الجهاز بنجاح: <b>{detected.osLabel} · {detected.model}</b> ({detected.firmware})
                {detected.mac ? <> · MAC: <b dir="ltr">{detected.mac}</b></> : null}
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                <code dir="ltr" style={{ fontSize: '11px', background: 'var(--aq-success-bg)', padding: '2px 6px', borderRadius: '6px' }}>
                  {detected.fingerprint}
                </code>
                <button
                  type="button"
                  style={{ ...btnBase, padding: '4px 8px', fontSize: '11px' }}
                  onClick={() => void copyText(detected.fingerprint, 'تم نسخ بصمة SSH.')}
                >
                  نسخ البصمة
                </button>
                <button
                  type="button"
                  style={{ ...btnBlue, padding: '4px 10px', fontSize: '11px' }}
                  onClick={() => onNavigate('new')}
                >
                  متابعة الربط
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {notice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: '10px', background: 'var(--aq-success-bg)', border: '1px solid var(--aq-success-border)', color: 'var(--aq-success)', fontSize: '13px' }}>
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" style={{ padding: '10px 14px', borderRadius: '10px', background: 'var(--aq-error-bg)', border: '1px solid var(--aq-error-border)', color: 'var(--aq-error)', fontSize: '13px' }}>
          {error}
        </div>
      )}

      {loading ? (
        <p style={{ fontSize: '13px', color: 'var(--muted-foreground)' }}>جارٍ تحميل الأنتينات المربوطة...</p>
      ) : items.length === 0 ? (
        <div style={{ padding: '28px', borderRadius: '14px', border: '1px dashed var(--border)', background: 'var(--card)', textAlign: 'center' }}>
          <p style={{ marginBottom: '12px', color: 'var(--muted-foreground)' }}>لا توجد أنتينات مربوطة بالنظام بعد.</p>
          <button type="button" style={btnBlue} onClick={() => onNavigate('new')}>
            ابدأ بربط أول أنتينا بالنظام
          </button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '16px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))' }}>
          {items.map((item) => {
            const d = drafts[item.id] ?? {
              enabled: item.schedule.enabled,
              watchdogEnabled: item.schedule.watchdogEnabled,
              deviceOs: item.schedule.deviceOs,
              intervalDays: item.schedule.intervalDays,
              preferredHour: item.schedule.preferredHour,
            };
            const isBusy = busyId === item.id;
            const level = item.health?.level ?? 'offline';
            const badge = HEALTH_STYLE[level];

            return (
              <div
                key={item.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: '16px',
                  padding: 'clamp(6px, 4vw, 16px)',
                  display: 'grid',
                  gap: '12px',
                  background: 'var(--card)',
                  boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05)',
                }}
              >
                {/* Card Header */}
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Radio size={18} style={{ color: 'var(--muted-foreground)', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '15px', color: 'var(--foreground)' }}>{item.name}</div>
                      <div style={{ fontSize: '12px', color: 'var(--muted-foreground)' }} dir="ltr">
                        IP: {item.address} · {item.routerName}
                      </div>
                    </div>
                  </div>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: '999px',
                      fontSize: '12px',
                      fontWeight: 700,
                      background: badge.bg,
                      color: badge.fg,
                      border: `1px solid ${badge.border}`,
                      whiteSpace: 'normal', maxWidth: '100%',
                    }}
                  >
                    {level === 'warning' || level === 'critical' ? (
                      <AlertTriangle size={12} />
                    ) : (
                      <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: badge.dot }} />
                    )}
                    {item.health?.label ?? (item.state === 'ONLINE' ? 'ممتاز' : 'منقطع')}
                  </span>
                </div>

                {/* Warning Banner when degraded */}
                {item.health?.reasons?.length > 0 && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: '10px',
                      background: 'var(--aq-warn-bg)',
                      border: '1px solid var(--aq-warn-border)',
                      color: 'var(--aq-warn)',
                      fontSize: '12px',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <AlertTriangle size={14} />
                    <span>{item.health.reasons.join(' · ')}</span>
                  </div>
                )}

                {/* Compact Single-line Metrics Bar */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '10px',
                    padding: '9px 12px',
                    borderRadius: '10px',
                    background: 'var(--muted)',
                    border: '1px solid var(--muted)',
                    fontSize: '12px',
                    color: 'var(--foreground)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Signal size={13} style={{ color: '#10b981' }} />
                    الإشارة: <b dir="ltr">{item.signal !== null ? `${item.signal} dBm` : '—'}</b>
                  </span>
                  <span>·</span>
                  <span>
                    الجودة: <b dir="ltr">{item.ccq !== null ? `${item.ccq}%` : '—'}</b>
                  </span>
                  <span>·</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Users size={13} style={{ color: 'var(--muted-foreground)' }} />
                    المتصلين: <b>{item.clientsCount !== null ? item.clientsCount : '—'}</b>
                  </span>
                  <span>·</span>
                  <span>
                    التشغيل: <b>{formatUptime(item.uptimeSec)}</b>
                  </span>
                </div>

                {/* Quick SSH Actions Row */}
                {canReboot && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    <button
                      type="button"
                      style={btnBase}
                      disabled={isBusy}
                      onClick={() => void runAction(item, 'quick_check')}
                    >
                      <Activity size={14} />
                      فحص فوري
                    </button>

                    <button
                      type="button"
                      style={btnBase}
                      disabled={isBusy}
                      onClick={() => void runAction(item, 'backup_config')}
                    >
                      <Download size={14} />
                      نسخة احتياطية
                    </button>

                    {confirmAction?.id === item.id && confirmAction.kind === 'wireless' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runAction(item, 'wireless_reset')}
                        style={{ ...btnBase, background: '#92400e', borderColor: '#92400e', color: '#fff' }}
                      >
                        تأكيد إنعاش البث
                      </button>
                    ) : (
                      <button
                        type="button"
                        style={btnBase}
                        disabled={isBusy}
                        onClick={() => setConfirmAction({ id: item.id, kind: 'wireless' })}
                      >
                        <Wifi size={14} />
                        إنعاش البث
                      </button>
                    )}

                    {confirmAction?.id === item.id && confirmAction.kind === 'reboot' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runAction(item, 'reboot_now')}
                        style={{ ...btnBase, background: '#b42323', borderColor: '#b42323', color: '#fff' }}
                      >
                        تأكيد إعادة التشغيل الآن
                      </button>
                    ) : (
                      <button
                        type="button"
                        style={btnDangerOutline}
                        disabled={isBusy}
                        onClick={() => setConfirmAction({ id: item.id, kind: 'reboot' })}
                      >
                        <Power size={14} />
                        إعادة تشغيل الآن
                      </button>
                    )}
                  </div>
                )}

                {/* Scheduled Reboot Timer + Smart Watchdog */}
                <div
                  style={{
                    borderTop: '1px solid var(--muted)',
                    paddingTop: '12px',
                    display: 'grid',
                    gap: '9px',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--foreground)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={14} style={{ color: 'var(--muted-foreground)' }} />
                      مؤقت إعادة التشغيل التلقائي
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSnippetId((cur) => (cur === item.id ? null : item.id))}
                      style={{ ...btnBase, padding: '3px 8px', fontSize: '11px' }}
                    >
                      <Terminal size={12} />
                      عرض الأمر
                    </button>
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', color: 'var(--foreground)' }}>
                    <input
                      type="checkbox"
                      disabled={!canReboot || isBusy}
                      checked={d.enabled}
                      onChange={(e) => updateDraft(item.id, { enabled: e.target.checked })}
                    />
                    مؤقت إعادة التشغيل التلقائي
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', color: 'var(--foreground)' }}>
                    <input
                      type="checkbox"
                      disabled={!canReboot || isBusy}
                      checked={d.watchdogEnabled}
                      onChange={(e) => updateDraft(item.id, { watchdogEnabled: e.target.checked })}
                    />
                    حارس ذكي لإعادة التشغيل عند ضعف شديد في قراءة موثوقة خلال آخر 15 دقيقة، بحد أقصى مرة كل 24 ساعة وخارج فترة الصيانة
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 162px), 1fr))', gap: '8px' }}>
                    <select aria-label={`فترة إعادة التشغيل بالأيام · ${item.name}`}
                      disabled={!canReboot || isBusy}
                      value={d.intervalDays}
                      onChange={(e) => updateDraft(item.id, { intervalDays: Number(e.target.value) })}
                      style={inputStyle}
                    >
                      {INTERVAL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    <select aria-label={`ساعة إعادة التشغيل بتوقيت عدن · ${item.name}`}
                      disabled={!canReboot || isBusy}
                      value={d.preferredHour}
                      onChange={(e) => updateDraft(item.id, { preferredHour: Number(e.target.value) })}
                      style={inputStyle}
                    >
                      {HOURS.map((h) => (
                        <option key={h.value} value={h.value}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <select aria-label={`نظام تشغيل الجهاز · ${item.name}`}
                      disabled={!canReboot || isBusy}
                      value={d.deviceOs}
                      onChange={(e) => updateDraft(item.id, { deviceOs: e.target.value as DeviceOs })}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: 'var(--muted)',
                        fontSize: '12px',
                        color: 'var(--muted-foreground)',
                      }}
                    >
                      <option value="airos">Ubiquiti airOS</option>
                      <option value="routeros">MikroTik RouterOS Wireless (v6 / v7)</option>
                    </select>

                    {canReboot && (
                      <button
                        type="button"
                        disabled={isBusy}
                        style={btnBlue}
                        onClick={() => void saveSchedule(item)}
                      >
                        {isBusy ? 'جارٍ الحفظ...' : 'حفظ المؤقت'}
                      </button>
                    )}
                  </div>

                  <div style={{ fontSize: '11px', color: 'var(--muted-foreground)', display: 'grid', gap: '2px' }}>
                    <span>
                      الموعد القادم:{' '}
                      <b style={{ color: 'var(--foreground)' }}>{item.schedule.enabled ? formatDateTime(item.schedule.nextRebootAt) : 'متوقف'}</b>
                    </span>
                    {item.schedule.lastRebootAt && (
                      <span>
                        آخر إعادة تشغيل: <b>{formatDateTime(item.schedule.lastRebootAt)}</b> (
                        {item.schedule.lastRebootStatus === 'SUCCESS' ? 'ناجحة' : 'فشلت'} ·{' '}
                        {triggerLabel(item.schedule.lastRebootTrigger)})
                      </span>
                    )}
                    {item.schedule.lastRebootError && (
                      <span style={{ color: 'var(--aq-error)' }}>السبب: {item.schedule.lastRebootError}</span>
                    )}
                  </div>

                  {showSnippetId === item.id && (
                    <div style={{ background: '#101b30', color: '#f1f6ff', borderRadius: '10px', padding: '10px', fontSize: '11px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <span>أمر الجدولة المعتمد</span>
                        <button
                          type="button"
                          onClick={() => void copyText(item.schedule.snippet, 'تم نسخ الأمر بنجاح.')}
                          style={{ fontSize: '11px', padding: '2px 8px', background: '#243854', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
                        >
                          <Copy size={11} style={{ display: 'inline', marginLeft: '3px' }} />
                          نسخ
                        </button>
                      </div>
                      <pre dir="ltr" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                        {item.schedule.snippet}
                      </pre>
                    </div>
                  )}

                  {liveOutput[item.id] && (
                    <div style={{ background: 'var(--muted)', border: '1px solid var(--border)', borderRadius: '10px', padding: '10px', fontSize: '11px' }}>
                      <div style={{ fontWeight: 600, marginBottom: '4px', color: 'var(--foreground)' }} dir="ltr">
                        $ {liveOutput[item.id].command}
                      </div>
                      <pre dir="ltr" style={{ margin: 0, maxHeight: '110px', overflow: 'auto', whiteSpace: 'pre-wrap', color: 'var(--foreground)' }}>
                        {liveOutput[item.id].output}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
