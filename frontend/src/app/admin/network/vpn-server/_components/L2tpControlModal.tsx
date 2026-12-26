'use client';

import { CheckCircle, Terminal, XCircle } from 'lucide-react';
import { NumberInput } from '@/components/ui/number-input';

export interface L2tpSshFormState {
  host: string;
  port: string;
  username: string;
  password: string;
  vpnServerIp: string;
  l2tpUsername: string;
  l2tpPassword: string;
}

export interface L2tpControlStatus {
  connected?: boolean;
  vpnIp?: string;
  vpnPeer?: string;
  pppIface?: string;
}

export interface L2tpClientOption {
  id: string;
  name: string;
  username: string;
  password: string;
  vpnType: string;
  vpnServerHost: string;
  isRadiusServer: boolean;
}

export interface L2tpControlModalProps {
  isOpen: boolean;
  serverName: string;
  serverHost: string;
  savedSshCredentials: { host: string; username: string } | null;
  l2tpSshForm: L2tpSshFormState;
  vpnClients: L2tpClientOption[];
  clientsLoading: boolean;
  clientsError: boolean;
  l2tpLoading: boolean;
  l2tpStatus: L2tpControlStatus | null;
  l2tpLogs: string[];
  recentLogsLabel: string;
  onFormChange: (next: L2tpSshFormState) => void;
  onRefetchClients: () => void;
  onConnect: () => void;
  onResetCredentials: () => void;
  onAction: (action: string) => void;
  onClose: () => void;
}

export function L2tpControlModal({
  isOpen,
  serverName,
  serverHost,
  savedSshCredentials,
  l2tpSshForm,
  vpnClients,
  clientsLoading,
  clientsError,
  l2tpLoading,
  l2tpStatus,
  l2tpLogs,
  recentLogsLabel,
  onFormChange,
  onRefetchClients,
  onConnect,
  onResetCredentials,
  onAction,
  onClose,
}: L2tpControlModalProps) {
  if (!isOpen) return null;

  const radiusClients = vpnClients.filter((c) => c.vpnType === 'l2tp' && c.isRadiusServer);
  const allL2tp = vpnClients.filter((c) => c.vpnType === 'l2tp');

  return (
    <div className="fixed inset-0 bg-slate-950/45 dark:bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-2.5 sm:p-4">
      <div className="ao-card border border-border rounded-2xl max-w-[calc(100%-2rem)] sm:max-w-2xl w-full p-4 sm:p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-primary rounded-lg flex items-center justify-center">
              <Terminal className="w-5 h-5 text-white" />
            </div>
            <h2 className="text-xl font-bold text-foreground">التحكم في L2TP - {serverName}</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="إغلاق"
          >
            <XCircle className="w-6 h-6" />
          </button>
        </div>

        {!savedSshCredentials ? (
          <div className="mb-6 p-4 rounded-xl border border-border bg-muted/50 dark:bg-slate-900/60">
            <p className="text-xs font-bold text-brand-500 mb-1">اتصال SSH بخادم RADIUS</p>
            <p className="text-xs text-muted-foreground mb-3">
              Target: <span className="text-primary font-medium">{serverName}</span> ({serverHost})
            </p>
            <input
              className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm mb-2"
              placeholder="عنوان الخادم أو اسمه"
              value={l2tpSshForm.host}
              onChange={(e) => onFormChange({ ...l2tpSshForm, host: e.target.value })}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
              <NumberInput
                className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                placeholder="منفذ SSH"
                type="number"
                value={l2tpSshForm.port}
                onChange={(e) => onFormChange({ ...l2tpSshForm, port: e.target.value })}
              />
              <input
                className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                placeholder="اسم مستخدم SSH"
                value={l2tpSshForm.username}
                onChange={(e) => onFormChange({ ...l2tpSshForm, username: e.target.value })}
              />
            </div>
            <input
              className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm mb-3"
              placeholder="كلمة مرور SSH"
              type="password"
              value={l2tpSshForm.password}
              onChange={(e) => onFormChange({ ...l2tpSshForm, password: e.target.value })}
            />
            <div className="border-t border-border pt-3">
              <p className="text-xs font-bold text-brand-500 mb-2">بيانات اتصال L2TP</p>
              {clientsLoading && <p role="status">جارٍ تحميل عملاء L2TP…</p>}
              {clientsError && (
                <p role="alert" className="text-destructive">
                  تعذّر تحميل عملاء L2TP. راجع صلاحيات الإدارة أو{' '}
                  <button type="button" className="underline" onClick={onRefetchClients}>
                    أعد المحاولة
                  </button>
                  .
                </p>
              )}
              <div className="mb-2">
                {allL2tp.length > 0 && radiusClients.length === 0 && (
                  <p className="text-xs text-amber-400 mb-2 p-2 bg-amber-500/10 rounded-lg border border-amber-500/30">
                    لا يوجد عميل VPN (L2TP) مهيأ كخادم RADIUS. افتح قائمة عملاء VPN وفعّل خيار &ldquo;تعيين كخادم RADIUS&rdquo;.
                  </p>
                )}
                {radiusClients.length > 0 && (
                  <select
                    className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                    defaultValue=""
                    onChange={(e) => {
                      const client = radiusClients.find((c) => c.id === e.target.value);
                      if (client) {
                        onFormChange({
                          ...l2tpSshForm,
                          l2tpUsername: client.username,
                          l2tpPassword: client.password,
                          vpnServerIp: client.vpnServerHost || l2tpSshForm.vpnServerIp,
                        });
                      }
                    }}
                  >
                    <option value="" disabled>
                      اختر حساب عميل VPN (خادم RADIUS)...
                    </option>
                    {radiusClients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} - {c.username} ({c.vpnServerHost || 'no host'})
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <input
                className="w-full px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm mb-2"
                placeholder="VPN Server IP (CHR/MikroTik)"
                value={l2tpSshForm.vpnServerIp}
                onChange={(e) => onFormChange({ ...l2tpSshForm, vpnServerIp: e.target.value })}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
                <input
                  className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                  placeholder="L2TP Username"
                  value={l2tpSshForm.l2tpUsername}
                  onChange={(e) => onFormChange({ ...l2tpSshForm, l2tpUsername: e.target.value })}
                />
                <input
                  className="px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                  placeholder="L2TP Password"
                  type="password"
                  value={l2tpSshForm.l2tpPassword}
                  onChange={(e) => onFormChange({ ...l2tpSshForm, l2tpPassword: e.target.value })}
                />
              </div>
            </div>
            <button
              onClick={onConnect}
              disabled={l2tpLoading}
              className="w-full px-4 py-2.5 text-sm font-bold bg-brand-500 text-muted rounded-lg hover:bg-cyber-teal transition-colors disabled:opacity-50"
            >
              {l2tpLoading ? 'جارٍ الاتصال…' : 'الاتصال وفحص الحالة'}
            </button>
          </div>
        ) : (
          <div className="mb-4 flex items-center justify-between p-3 rounded-xl bg-green-500/10 border border-green-500/30">
            <p className="text-sm text-green-600 dark:text-green-400">
              SSH: <span className="font-mono text-foreground">{savedSshCredentials.username}@{savedSshCredentials.host}</span>
            </p>
            <button
              onClick={onResetCredentials}
              className="text-xs text-muted-foreground hover:text-foreground px-2 py-1 bg-muted dark:bg-slate-700 rounded-lg transition-colors"
            >
              تعديل
            </button>
          </div>
        )}

        {l2tpStatus && (
          <div className="mb-6">
            <div
              className={`p-4 rounded-xl border ${l2tpStatus.connected ? 'bg-green-500/10 border-green-500/40' : 'bg-muted/80 dark:bg-slate-900/80 border-border/40 dark:border-slate-600/40'}`}
            >
              <div className="flex items-center gap-3">
                {l2tpStatus.connected ? (
                  <CheckCircle className="w-6 h-6 text-green-600 dark:text-green-400" />
                ) : (
                  <XCircle className="w-6 h-6 text-red-600 dark:text-red-400" />
                )}
                <div>
                  <p className="text-xs text-muted-foreground mb-0.5">نفق VPN</p>
                  <p className={`font-semibold ${l2tpStatus.connected ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    {l2tpStatus.connected ? 'Connected' : 'Disconnected'}
                  </p>
                </div>
              </div>
              {l2tpStatus.connected && (
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-muted/50 dark:bg-slate-900/60 rounded-lg p-2">
                    <p className="text-[11px] text-gray-500 mb-0.5">عنوان الخادم في نفق VPN</p>
                    <p className="text-sm font-mono text-foreground">{l2tpStatus.vpnIp ?? '-'}</p>
                  </div>
                  <div className="bg-muted/50 dark:bg-slate-900/60 rounded-lg p-2">
                    <p className="text-[11px] text-gray-500 mb-0.5">Remote (CHR)</p>
                    <p className="text-sm font-mono text-foreground">{l2tpStatus.vpnPeer ?? '-'}</p>
                  </div>
                  <div className="bg-muted/50 dark:bg-slate-900/60 rounded-lg p-2">
                    <p className="text-[11px] text-gray-500 mb-0.5">Interface</p>
                    <p className="text-sm font-mono text-foreground">{l2tpStatus.pppIface ?? '-'}</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3 mb-6">
          <button
            onClick={() => onAction('status')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-muted border border-border text-foreground rounded-xl hover:bg-accent transition disabled:opacity-50"
          >
            {l2tpLoading ? 'Loading...' : 'Refresh Status'}
          </button>
          <button
            onClick={() => onAction('start')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-green-500/20 border border-green-500/40 text-green-600 dark:text-green-400 rounded-xl hover:bg-green-500/30 transition disabled:opacity-50"
          >
            Start Services
          </button>
          <button
            onClick={() => onAction('stop')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-red-500/20 border border-red-500/40 text-red-600 dark:text-red-400 rounded-xl hover:bg-red-500/30 transition disabled:opacity-50"
          >
            Stop Services
          </button>
          <button
            onClick={() => onAction('restart')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-amber-500/20 border border-amber-500/40 text-amber-400 rounded-xl hover:bg-amber-500/30 transition disabled:opacity-50"
          >
            Restart
          </button>
          <button
            onClick={() => onAction('configure')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-primary/10 border border-border text-primary rounded-xl hover:bg-primary/10 transition disabled:opacity-50"
          >
            Configure
          </button>
          <button
            onClick={() => onAction('logs')}
            disabled={l2tpLoading}
            className="px-4 py-2 bg-muted border border-border text-foreground rounded-xl hover:bg-accent transition disabled:opacity-50"
          >
            Logs
          </button>
        </div>

        {l2tpLogs.length > 0 && (
          <div className="p-4 bg-slate-950 rounded-xl border border-border max-h-60 overflow-y-auto">
            <p className="text-brand-500 text-xs mb-2">{recentLogsLabel}</p>
            <pre className="text-xs text-muted-foreground font-mono whitespace-pre-wrap">{l2tpLogs.join('\n')}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
