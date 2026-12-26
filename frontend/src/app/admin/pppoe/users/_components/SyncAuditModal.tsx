'use client';

import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCheck, GitCompareArrows, RefreshCcw, Search, XCircle } from 'lucide-react';
import {
  SimpleModal,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalBody,
  ModalFooter,
  ModalSelect,
  ModalLabel,
  ModalButton,
} from '@/components/cyberpunk';
import type { Router, SyncAuditFixResult, SyncAuditResult } from '../types';

export interface SyncAuditModalProps {
  isOpen: boolean;
  routers: Router[];
  routerId: string;
  loading: boolean;
  data: SyncAuditResult | null;
  fixing: boolean;
  fixResult: SyncAuditFixResult | null;
  selectedFixes: Set<string>;
  onRouterChange: (id: string) => void;
  onStartAudit: () => void;
  onSelectedFixesChange: (next: Set<string>) => void;
  onFixSelected: () => void;
  onClose: () => void;
}

export function SyncAuditModal({
  isOpen,
  routers,
  routerId,
  loading,
  data,
  fixing,
  fixResult,
  selectedFixes,
  onRouterChange,
  onStartAudit,
  onSelectedFixesChange,
  onFixSelected,
  onClose,
}: SyncAuditModalProps) {
  return (
    <SimpleModal isOpen={isOpen} onClose={onClose} size="xl">
      <ModalHeader>
        <ModalTitle className="flex items-center gap-2">
          <GitCompareArrows className="h-4 w-4 text-blue-500" />
          تدقيق المزامنة: قاعدة البيانات مقابل MikroTik
        </ModalTitle>
        <ModalDescription>
          مقارنة بيانات PPPoE في قاعدة البيانات مع MikroTik لاكتشاف فروقات كلمات المرور والباقات والحالات والحسابات المفقودة.
        </ModalDescription>
      </ModalHeader>
      <ModalBody className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <ModalLabel>اختر Router/NAS</ModalLabel>
            <ModalSelect value={routerId} onChange={(e) => onRouterChange(e.target.value)}>
              <option value="">- اختر الراوتر -</option>
              {routers.map((r) => (
                <option key={r.id} value={r.id} className="dark:bg-gray-800">
                  {r.name} ({r.ipAddress || r.nasname})
                </option>
              ))}
            </ModalSelect>
          </div>
          <div className="flex items-end">
            <button
              onClick={onStartAudit}
              disabled={!routerId || loading}
              className="w-full px-3 py-2 text-xs ao-gradient-primary text-white hover:brightness-110 rounded-xl shadow-md disabled:opacity-50 flex items-center justify-center gap-2 transition"
            >
              {loading ? (
                <>
                  <RefreshCcw className="h-3 w-3 animate-spin" />
                  جاري الفحص...
                </>
              ) : (
                <>
                  <Search className="h-3 w-3" />
                  بدء التدقيق
                </>
              )}
            </button>
          </div>
        </div>

        {data?.error && (
          <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-500/30 rounded-lg text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">فشل الاتصال بجهاز MikroTik</p>
              <p className="mt-0.5">{data.error}</p>
            </div>
          </div>
        )}

        {data && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="bg-card border border-border rounded-lg p-3 text-center">
              <p className="text-2xl font-bold text-foreground">{data.stats.dbCount}</p>
              <p className="text-[11px] text-muted-foreground mt-1">مستخدمو القاعدة</p>
            </div>
            <div className="bg-card border border-border rounded-lg p-3 text-center">
              <p className="text-2xl font-bold text-foreground">{data.stats.mtCount}</p>
              <p className="text-[11px] text-muted-foreground mt-1">حسابات MikroTik</p>
            </div>
            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-500/30 rounded-lg p-3 text-center">
              <p className="text-2xl font-bold text-green-600 dark:text-green-400">{data.stats.matched}</p>
              <p className="text-[11px] text-green-700 dark:text-green-300 mt-1">متطابق</p>
            </div>
            <div className="bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-500/30 rounded-lg p-3 text-center">
              <p className="text-2xl font-bold text-orange-600 dark:text-orange-400">{data.differences.length}</p>
              <p className="text-[11px] text-orange-700 dark:text-orange-300 mt-1">اختلافات</p>
            </div>
          </div>
        )}

        {data && data.differences.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-medium text-foreground flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-orange-500" />
                الاختلافات المكتشفة ({data.differences.length})
              </h4>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    const all = new Set<string>();
                    data.differences.forEach((d, i) => {
                      if (d.type !== 'missing_in_db') all.add(`${d.username}::${d.type}::${i}`);
                    });
                    onSelectedFixesChange(all);
                  }}
                  className="text-[11px] px-2 py-1 border border-border rounded hover:bg-muted"
                >
                  تحديد الكل (دون الحذف)
                </button>
                <button
                  onClick={() => onSelectedFixesChange(new Set())}
                  className="text-[11px] px-2 py-1 border border-border rounded hover:bg-muted"
                >
                  مسح التحديد
                </button>
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto space-y-1.5">
              {data.differences.map((diff, i) => {
                const fixKey = `${diff.username}::${diff.type}::${i}`;
                const isSelected = selectedFixes.has(fixKey);
                const typeColors: Record<string, string> = {
                  missing_in_mikrotik: 'border-l-red-500 bg-red-50 dark:bg-red-900/10',
                  missing_in_db: 'border-l-blue-500 bg-blue-50 dark:bg-blue-900/10',
                  password_mismatch: 'border-l-orange-500 bg-orange-50 dark:bg-orange-900/10',
                  profile_mismatch: 'border-l-yellow-500 bg-yellow-50 dark:bg-yellow-900/10',
                  status_mismatch: 'border-l-purple-500 bg-purple-50 dark:bg-purple-900/10',
                };
                const typeIcons: Record<string, ReactNode> = {
                  missing_in_mikrotik: <XCircle className="h-3.5 w-3.5 text-red-500" />,
                  missing_in_db: <AlertCircle className="h-3.5 w-3.5 text-blue-500" />,
                  password_mismatch: <AlertTriangle className="h-3.5 w-3.5 text-orange-500" />,
                  profile_mismatch: <AlertTriangle className="h-3.5 w-3.5 text-yellow-500" />,
                  status_mismatch: <AlertTriangle className="h-3.5 w-3.5 text-primary" />,
                };
                return (
                  <label
                    key={fixKey}
                    className={`flex items-start gap-2 p-2.5 border-l-4 rounded-r-lg cursor-pointer transition ${typeColors[diff.type] || 'border-l-gray-500'} ${isSelected ? 'ring-1 ring-primary' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={diff.type === 'missing_in_db' && !diff.deletable}
                      onChange={(e) => {
                        const next = new Set(selectedFixes);
                        if (e.target.checked) next.add(fixKey);
                        else next.delete(fixKey);
                        onSelectedFixesChange(next);
                      }}
                      className="mt-0.5 rounded border-gray-300"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {typeIcons[diff.type]}
                        <span className="text-xs font-mono font-medium text-foreground">{diff.username}</span>
                        <span className="text-[11px] px-1.5 py-0.5 bg-muted text-muted-foreground rounded">
                          {diff.type.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1">
                        {diff.type === 'password_mismatch'
                          ? 'كلمتا المرور في النظام والراوتر غير متطابقتين.'
                          : diff.message}
                      </p>
                      {diff.type === 'missing_in_db' && (
                        <p className="text-[11px] mt-1 text-amber-600">
                          {diff.deletable
                            ? 'أُنشئ بواسطة النظام. حدده يدويًا إذا رغبت في حذفه.'
                            : 'لم يُنشأ بواسطة النظام ولا يمكن حذفه من هنا.'}
                        </p>
                      )}
                      {(diff.db.profile || diff.mikrotik.profile) && diff.type === 'profile_mismatch' && (
                        <div className="text-[11px] mt-1 flex gap-3">
                          <span className="text-foreground">
                            DB: <code className="bg-muted px-1 rounded">{diff.db.profile || '(فارغ)'}</code>
                          </span>
                          <span className="text-foreground">
                            MT: <code className="bg-muted px-1 rounded">{diff.mikrotik.profile || '(فارغ)'}</code>
                          </span>
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {data && data.differences.length === 0 && !data.error && (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <CheckCheck className="h-10 w-10 sm:h-12 sm:w-12 text-green-500 mb-2" />
            <p className="text-sm font-medium text-foreground">جميع البيانات متزامنة بالكامل!</p>
            <p className="text-xs text-muted-foreground mt-1">لا توجد فروقات بين قاعدة البيانات وMikroTik</p>
          </div>
        )}

        {fixResult && (
          <div
            className={`p-3 rounded-lg border text-xs ${
              fixResult.stats.failed > 0
                ? 'bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-500/30 text-orange-700 dark:text-orange-300'
                : 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-500/30 text-green-700 dark:text-green-300'
            }`}
          >
            <p className="font-medium">{fixResult.message}</p>
            {fixResult.results.some((r) => !r.success) && (
              <div className="mt-2 space-y-1">
                <p className="font-medium">تفاصيل الإخفاقات:</p>
                {fixResult.results
                  .filter((r) => !r.success)
                  .map((r, i) => (
                    <p key={i} className="text-[11px]">
                      • {r.username}: {r.message}
                    </p>
                  ))}
              </div>
            )}
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          إغلاق
        </ModalButton>
        <ModalButton variant="primary" onClick={onFixSelected} disabled={selectedFixes.size === 0 || fixing}>
          {fixing ? (
            <>
              <RefreshCcw className="h-3 w-3 animate-spin mr-1" />
              جاري الإصلاح...
            </>
          ) : (
            <>
              <CheckCheck className="h-3 w-3 mr-1" />
              إصلاح المحدد ({selectedFixes.size})
            </>
          )}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
