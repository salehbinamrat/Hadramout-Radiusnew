'use client';

import { CheckCircle, Copy, Key, Shield } from 'lucide-react';
import type { Credentials } from '../types';

export type VpnProtocolType = 'l2tp' | 'pptp' | 'sstp' | 'wireguard';

export interface VpnCredentialsModalProps {
  isOpen: boolean;
  credentials: Credentials | null;
  selectedVpnType: VpnProtocolType;
  mikrotikScript: string;
  t: (key: string) => string;
  onSelectVpnType: (type: VpnProtocolType) => void;
  onCopy: (text: string) => void;
  onClose: () => void;
}

export function VpnCredentialsModal({
  isOpen,
  credentials,
  selectedVpnType,
  mikrotikScript,
  t,
  onSelectVpnType,
  onCopy,
  onClose,
}: VpnCredentialsModalProps) {
  if (!isOpen || !credentials) return null;

  return (
    <div className="fixed inset-0 bg-slate-950/45 dark:bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-2.5 sm:p-4">
      <div className="ao-card border border-border rounded-2xl max-w-[calc(100%-2rem)] sm:max-w-4xl w-full p-4 sm:p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2 bg-brand-500 rounded-lg flex items-center justify-center">
            <Shield className="w-5 h-5 text-white" />
          </div>
          <h2 className="text-xl font-bold text-foreground">{t('network.vpnClientCredentials')}</h2>
        </div>

        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 p-5 bg-primary/10 border border-border rounded-xl">
            <div>
              <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.vpnServer')}</p>
              <p className="font-mono text-sm text-foreground">{credentials.server}</p>
            </div>
            <div>
              <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.vpnIp')}</p>
              <p className="font-mono text-sm text-foreground">{credentials.vpnIp}</p>
            </div>
            <div>
              <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.username')}</p>
              <p className="font-mono text-sm text-foreground">{credentials.username}</p>
            </div>
            <div>
              <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.password')}</p>
              <p className="font-mono text-sm text-foreground">{credentials.password}</p>
            </div>
            {credentials.winboxRemote && (
              <div>
                <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.winboxRemote')}</p>
                <p className="font-mono text-sm text-brand-500">{credentials.winboxRemote}</p>
              </div>
            )}
            {credentials.apiUsername && (
              <div>
                <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.apiUsername')}</p>
                <p className="font-mono text-sm text-green-600 dark:text-green-400">{credentials.apiUsername}</p>
              </div>
            )}
            {credentials.apiPassword && (
              <div>
                <p className="text-[13px] font-medium text-muted-foreground mb-1">{t('network.apiPassword')}</p>
                <p className="font-mono text-sm text-green-600 dark:text-green-400">{credentials.apiPassword}</p>
              </div>
            )}
            {credentials.radiusServerIp && (
              <div className="col-span-2 mt-1 p-3 bg-primary/10 border border-border rounded-lg">
                <p className="text-primary text-xs mb-2 font-bold">RADIUS Configuration</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <p className="text-primary text-xs mb-1">RADIUS Server IP</p>
                    <p className="font-mono text-sm text-amber-300">{credentials.radiusServerIp}</p>
                  </div>
                  <div>
                    <p className="text-primary text-xs mb-1">NAS Secret</p>
                    <p className="font-mono text-sm text-amber-300">{credentials.nasSecret}</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="p-5 bg-brand-500/10 border border-brand-500/30 rounded-xl">
            <p className="text-sm font-medium text-brand-500 mb-3">
              {t('network.selectVpnType')}
            </p>
            <div className="flex gap-2 flex-wrap">
              {(['wireguard', 'l2tp', 'sstp'] as const).map((type) => (
                <button
                  key={type}
                  onClick={() => onSelectVpnType(type)}
                  className={`flex-1 min-w-[80px] px-4 py-2.5 rounded-xl text-sm font-bold transition ${selectedVpnType === type
                    ? 'bg-brand-500 text-black'
                    : 'bg-muted/60 dark:bg-slate-800/60 border border-border text-foreground hover:bg-primary/10'
                    }`}
                >
                  {type === 'l2tp' ? 'L2TP/IPSec' : type === 'wireguard' ? 'WireGuard' : type.toUpperCase()}
                </button>
              ))}
            </div>
            {selectedVpnType === 'wireguard' && (
              <div className="mt-3 p-3 bg-primary/10 border border-border rounded-xl">
                <div className="flex items-start gap-2">
                  <Key className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-xs font-bold text-primary mb-1">WireGuard Keys</p>
                    {credentials.clientPrivateKey ? (
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground w-20 shrink-0">Private Key:</span>
                          <code className="text-xs font-mono text-green-600 dark:text-green-400 truncate">
                            {credentials.clientPrivateKey.substring(0, 20)}...
                          </code>
                          <button
                            onClick={() => onCopy(credentials.clientPrivateKey!)}
                            className="text-xs text-brand-500 hover:underline shrink-0"
                            aria-label="نسخ"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        </div>
                        {credentials.serverPublicKey && (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground w-20 shrink-0">Server PubKey:</span>
                            <code className="text-xs font-mono text-amber-400 truncate">
                              {credentials.serverPublicKey.substring(0, 20)}...
                            </code>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        يُنشأ المفتاح تلقائيًا عند إنشاء العميل. استخدم زر «عرض» في سجل عميل WireGuard.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-3 min-w-0">
              <p className="text-sm font-medium text-brand-500">
                {t('network.mikrotikConfigScript')}
              </p>
              <button
                onClick={() => onCopy(mikrotikScript)}
                className="flex items-center gap-2 px-4 py-2 bg-primary text-white font-bold rounded-lg transition text-sm"
              >
                <Copy className="w-4 h-4" />
                {t('network.copyScript')}
              </button>
            </div>
            <pre className="p-5 bg-gray-100 dark:bg-slate-950 text-green-700 dark:text-green-400 border border-border rounded-xl text-xs overflow-auto max-h-80 whitespace-pre font-mono">
              {mikrotikScript}
            </pre>
          </div>

          <div className="p-5 bg-amber-500/10 border border-amber-500/30 rounded-xl">
            <h4 className="text-sm font-bold text-amber-400 mb-3 flex items-center gap-2">
              {t('network.importantNotes')}
            </h4>
            <ul className="text-xs sm:text-sm text-foreground space-y-2">
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 mt-0.5 flex-shrink-0" />
                <span><strong className="text-amber-300">{t('network.apiUserGroup')}:</strong> {t('network.limitedPermissions')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 mt-0.5 flex-shrink-0" />
                <span><strong className="text-amber-300">{t('network.vpnConnection')}:</strong> {t('network.noDefaultRoute')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 mt-0.5 flex-shrink-0" />
                <span>
                  <strong className="text-amber-600 dark:text-amber-300">{t('network.remoteAccess')}:</strong>{' '}
                  {t('network.useWinboxVia')}{' '}
                  <code className="px-1.5 py-0.5 bg-muted dark:bg-slate-800 border border-brand-500/30 rounded text-brand-500">
                    {credentials.winboxRemote}
                  </code>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 mt-0.5 flex-shrink-0" />
                <span><strong className="text-amber-300">{t('network.apiCredentials')}:</strong> {t('network.forRemoteManagement')}</span>
              </li>
            </ul>
          </div>
        </div>

        <button
          onClick={onClose}
          className="w-full mt-6 px-4 py-4 bg-primary hover:bg-primary/90 rounded-xl transition font-bold text-white"
        >
          {t('common.close')}
        </button>
      </div>
    </div>
  );
}
