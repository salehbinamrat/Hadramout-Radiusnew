'use client';

import { Trash2, Wifi, XCircle } from 'lucide-react';
import { formatWIB } from '@/lib/timezone';

export interface WireGuardPeerItem {
  publicKey: string;
  endpoint?: string;
  allowedIps?: string;
  lastHandshake?: string;
  transfer?: string;
}

export interface WireGuardServerInfo {
  installed: boolean;
  message?: string;
  publicIp?: string;
  publicKey?: string;
  listenPort?: number;
  subnet?: string;
  peersAvailable?: boolean;
  peers?: WireGuardPeerItem[];
}

export interface WireGuardPanelServerRef {
  id: string;
  name: string;
  wgEnabled: boolean;
  wgPublicKey?: string | null;
  wgPort?: number | null;
}

export interface WireGuardPanelModalProps {
  isOpen: boolean;
  server: WireGuardPanelServerRef | null;
  loading: boolean;
  serverInfo: WireGuardServerInfo | null;
  peers: WireGuardPeerItem[];
  savingWg: boolean;
  newPeerName: string;
  addingPeer: boolean;
  generatedScript: string | null;
  onRetry: () => void;
  onCopyText: (text: string, title: string) => void;
  onSaveAssociation: () => void;
  onRemovePeer: (publicKey: string) => void;
  onNewPeerNameChange: (value: string) => void;
  onAddPeer: () => void;
  onClose: () => void;
}

export function WireGuardPanelModal({
  isOpen,
  server,
  loading,
  serverInfo,
  peers,
  savingWg,
  newPeerName,
  addingPeer,
  generatedScript,
  onRetry,
  onCopyText,
  onSaveAssociation,
  onRemovePeer,
  onNewPeerNameChange,
  onAddPeer,
  onClose,
}: WireGuardPanelModalProps) {
  if (!isOpen || !server) return null;

  return (
    <div
      className="fixed inset-0 bg-slate-950/45 dark:bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-2.5 sm:p-4"
      onClick={onClose}
    >
      <div
        className="ao-card border border-teal-500/50 rounded-2xl max-w-[calc(100%-2rem)] sm:max-w-3xl w-full p-4 sm:p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-teal-500 rounded-lg flex items-center justify-center">
              <Wifi className="w-5 h-5 text-white" />
            </div>
            <h2 className="text-xl font-bold text-foreground">WireGuard على الخادم المحلي</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="إغلاق"
          >
            <XCircle className="w-6 h-6" />
          </button>
        </div>

        {loading && <p className="text-sm text-teal-400 animate-pulse">جاري قراءة حالة WireGuard من الخادم...</p>}

        {!loading && !serverInfo && (
          <div role="alert">
            تعذّرت قراءة الحالة.{' '}
            <button type="button" className="underline" onClick={onRetry}>
              إعادة المحاولة
            </button>
          </div>
        )}

        {!loading && serverInfo && !serverInfo.installed && (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 mb-4">
            <p className="text-sm text-amber-400 font-bold mb-1">خادم WireGuard غير مثبت بعد</p>
            <p className="text-xs text-muted-foreground mb-3">{serverInfo.message}</p>
            <p className="text-xs text-muted-foreground">التشغيل على الخادم الافتراضي</p>
            <pre className="text-xs font-mono bg-slate-900 text-green-700 dark:text-green-300 p-3 rounded-lg mt-1 overflow-x-auto">
              bash /var/www/salfanet-radius/frontend/vps-install/install-wg-server.sh
            </pre>
          </div>
        )}

        {!loading && serverInfo?.installed && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
              {[
                { label: 'عنوان IP العام', value: serverInfo.publicIp },
                { label: 'منفذ الاستماع', value: `${serverInfo.listenPort}/UDP` },
                { label: 'الشبكة الفرعية', value: serverInfo.subnet },
                { label: 'النظراء المهيّأون', value: serverInfo.peersAvailable === false ? 'غير متاح' : peers.length.toString() },
              ].map(({ label, value }) => (
                <div key={label} className="bg-teal-500/10 border border-teal-500/20 rounded-xl p-3">
                  <p className="text-teal-400 text-xs mb-1">{label}</p>
                  <p className="font-mono text-sm text-foreground">{value}</p>
                </div>
              ))}
            </div>

            <div className="mb-5 p-3 rounded-xl bg-slate-900 border border-teal-500/20">
              <p className="text-xs text-teal-400 mb-1">المفتاح العام للخادم (لإعدادات الراوتر)</p>
              <div className="flex items-center gap-2">
                <code className="text-xs font-mono text-green-700 dark:text-green-300 flex-1 break-all">
                  {serverInfo.publicKey}
                </code>
                <button
                  onClick={() => onCopyText(serverInfo.publicKey || '', 'نُسخ المفتاح العام')}
                  className="text-xs text-brand-500 bg-muted px-2 py-1 rounded shrink-0"
                >
                  نسخ
                </button>
              </div>
            </div>

            {serverInfo.publicKey &&
              !!serverInfo.listenPort &&
              (!server.wgEnabled || server.wgPublicKey !== serverInfo.publicKey || server.wgPort !== serverInfo.listenPort) && (
                <button
                  type="button"
                  className="mb-4 rounded-lg border border-border px-3 py-2 text-sm"
                  disabled={savingWg}
                  onClick={onSaveAssociation}
                >
                  {savingWg ? 'جارٍ الحفظ…' : `ربط المفتاح والمنفذ بسجل ${server.name}`}
                </button>
              )}

            <div className="mb-5">
              <p className="text-sm font-bold text-teal-300 mb-2">أجهزة NAS النظيرة</p>
              {serverInfo.peersAvailable === false ? (
                <p role="alert">
                  تعذّر جلب النظراء.{' '}
                  <button type="button" className="underline" onClick={onRetry}>
                    إعادة المحاولة
                  </button>
                </p>
              ) : peers.length === 0 ? (
                <p className="text-xs text-muted-foreground p-3 bg-muted/30 rounded-xl">لا يوجد نظراء مهيّأون حاليًا.</p>
              ) : (
                <div className="space-y-2">
                  {peers.map((peer) => (
                    <div key={peer.publicKey} className="flex items-center justify-between p-3 rounded-xl bg-slate-900/60 border border-teal-500/20">
                      <div>
                        <p className="text-xs font-mono text-foreground">{peer.allowedIps || '-'}</p>
                        <p className="text-xs text-muted-foreground">
                          {peer.endpoint || 'العنوان غير متاح'} • {peer.transfer || '-'}
                        </p>
                        <p className="text-xs text-muted-foreground truncate max-w-[200px]">{peer.publicKey}</p>
                        {peer.lastHandshake && (
                          <p className="text-xs text-teal-400">آخر مصافحة {formatWIB(peer.lastHandshake, 'dd MMM HH:mm')}</p>
                        )}
                      </div>
                      <button
                        onClick={() => onRemovePeer(peer.publicKey)}
                        className="p-1.5 text-red-600 dark:text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors"
                        title="حذف النظير"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-teal-500/30 bg-teal-500/5">
              <p className="text-sm font-bold text-teal-300 mb-2">إضافة راوتر NAS جديد عبر WireGuard</p>
              <div className="flex gap-2">
                <input
                  className="flex-1 px-3 py-2 bg-input border border-border rounded-lg text-foreground text-sm"
                  placeholder="اسم جهاز NAS / الراوتر (مثال: NAS-Mukalla-01)"
                  value={newPeerName}
                  onChange={(e) => onNewPeerNameChange(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && onAddPeer()}
                />
                <button
                  onClick={onAddPeer}
                  disabled={serverInfo.peersAvailable === false || addingPeer || !newPeerName.trim()}
                  className="px-4 py-2 ao-gradient-primary text-white text-sm font-bold rounded-xl hover:brightness-110 transition-colors disabled:opacity-50"
                >
                  {addingPeer ? '...' : '+ إضافة'}
                </button>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                سيولّد الخادم زوج المفاتيح ويخصص عنوان VPN، ثم يظهر سكربت RouterOS 7 تلقائيًا.
              </p>
            </div>

            {generatedScript && (
              <div className="mt-4 p-4 rounded-xl bg-slate-900 border border-teal-500/30">
                <div className="flex items-center justify-between mb-2 min-w-0">
                  <p className="text-sm font-bold text-teal-300">أوامر RouterOS 7 للنسخ إلى طرفية Winbox</p>
                  <button
                    onClick={() => onCopyText(generatedScript, 'نُسخت الأوامر')}
                    className="text-xs text-brand-500 bg-muted px-2 py-1 rounded"
                  >
                    نسخ
                  </button>
                </div>
                <pre className="text-xs font-mono text-green-700 dark:text-green-300 whitespace-pre overflow-x-auto max-h-64">
                  {generatedScript}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
