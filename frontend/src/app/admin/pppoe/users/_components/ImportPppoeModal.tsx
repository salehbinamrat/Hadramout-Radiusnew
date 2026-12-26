'use client';

import { useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Info,
  RefreshCcw,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  SimpleModal,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalBody,
  ModalFooter,
  ModalLabel,
  ModalButton,
} from '@/components/cyberpunk';
import type { ImportResult } from '../types';

export interface ImportPppoeModalProps {
  isOpen: boolean;
  importFile: File | null;
  importPreview: Record<string, string>[];
  importPreviewLoading: boolean;
  importing: boolean;
  importResult: ImportResult | null;
  t: (key: string) => string;
  onFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onImport: () => void;
  onClose: () => void;
}

const REQUIRED_COLUMNS = [
  { col: 'Username', desc: 'اسم مستخدم فريد لتسجيل دخول PPPoE بدون مسافات', ex: '' },
  { col: 'Password', desc: 'كلمة مرور PPPoE (تركها فارغة يولّدها النظام تلقائيًا)', ex: '' },
  { col: 'الاسم الكامل', desc: 'الاسم الكامل للمشترك', ex: 'أحمد سالم' },
  { col: 'رقم الهاتف', desc: 'رقم هاتف المشترك', ex: '+967 7XX XXX XXX' },
] as const;

const RECOMMENDED_COLUMNS = [
  { col: 'Profile', desc: 'اسم باقة PPPoE مطابقًا للنظام (إذا لم توجد يُستورد المشترك بدون باقة)', ex: 'باقة 10 ميجابت' },
  { col: 'نوع الاشتراك', desc: 'POSTPAID (فوترة شهرية) أو PREPAID (دفع مسبق). الافتراضي POSTPAID', ex: 'POSTPAID' },
  { col: 'Router', desc: 'اسم الراوتر المسجل في النظام (فارغ = عام لجميع الراوترات)', ex: 'الراوتر الرئيسي' },
  { col: 'الفاتورة الأولى', desc: 'none = بدون فاتورة، prorate = احتساب نسبي، full = مبلغ كامل (للدفع المسبق فقط)', ex: 'prorate' },
] as const;

const OPTIONAL_COLUMNS = [
  { col: 'رقم المشترك', desc: 'اتركه فارغًا للتوليد التلقائي، أو أدخل رقمًا مخصصًا', ex: '(فارغ)' },
  { col: 'البريد الإلكتروني', desc: 'بريد المشترك لإشعارات الفواتير', ex: 'user@example.com' },
  { col: 'العنوان', desc: 'العنوان الكامل للمشترك', ex: 'تريم - حضرموت' },
  { col: 'المنطقة', desc: 'اسم المنطقة المسجلة في النظام (يُطابق بالاسم تلقائيًا)', ex: 'Cluster A' },
  { col: 'IP Address', desc: 'عنوان IP ثابت للمشترك (Framed-IP-Address). اتركه فارغاً لـ DHCP', ex: '10.10.10.2' },
  { col: 'MAC Address', desc: 'عنوان MAC لجهاز المشترك بصيغة AA:BB:CC:DD:EE:FF', ex: 'AA:BB:CC:DD:EE:FF' },
  { col: 'تاريخ الانتهاء', desc: 'بصيغة YYYY-MM-DD (خاص باشتراكات PREPAID)', ex: '2026-12-31' },
  { col: 'يوم الفوترة', desc: 'يوم إصدار الفاتورة الشهرية (1-31) لاشتراكات POSTPAID', ex: '1' },
  { col: 'Latitude', desc: 'إحداثي خط العرض GPS', ex: '15.979722' },
  { col: 'Longitude', desc: 'إحداثي خط الطول GPS', ex: '49.020000' },
  { col: 'العزل التلقائي', desc: 'true = عزل تلقائي عند الانتهاء، false = بدون عزل (الافتراضي true)', ex: 'true' },
  { col: 'ملاحظات', desc: 'ملاحظات داخلية للمشترك', ex: 'مشترك VIP' },
  { col: 'تاريخ التسجيل', desc: 'بصيغة YYYY-MM-DD (تركه فارغًا يعتمد تاريخ اليوم)', ex: '2026-01-15' },
] as const;

export function ImportPppoeModal({
  isOpen,
  importFile,
  importPreview,
  importPreviewLoading,
  importing,
  importResult,
  t,
  onFileChange,
  onImport,
  onClose,
}: ImportPppoeModalProps) {
  const [showImportGuide, setShowImportGuide] = useState(false);

  return (
    <SimpleModal isOpen={isOpen} onClose={onClose} size="xl">
      <ModalHeader>
        <ModalTitle className="flex items-center gap-2">
          <Upload className="h-4 w-4 text-primary" />
          {t('pppoe.importCsv')}
        </ModalTitle>
        <ModalDescription>{t('pppoe.uploadCsvOrExcel')}</ModalDescription>
      </ModalHeader>
      <ModalBody className="space-y-4 max-h-[65vh] overflow-y-auto">
        <div className="p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-500/30 rounded-lg text-xs text-blue-700 dark:text-blue-300">
          سيتم جلب الباقة والراوتر تلقائيًا من عمودي <strong>Profile</strong> و<strong>Router</strong> في الملف. إذا لم تكن الباقة موجودة، سيتم استيراد المشترك ويمكن تعيين الباقة له يدويًا لاحقًا. استخدم الملف المصدّر لضمان صحة التنسيق.
        </div>

        <div className="border border-border dark:border-border rounded-lg overflow-hidden">
          <button
            onClick={() => setShowImportGuide((prev) => !prev)}
            className="w-full flex items-center justify-between px-3 py-2.5 bg-muted/50 dark:bg-card/50 hover:bg-muted transition-colors text-xs font-medium text-foreground"
          >
            <span className="flex items-center gap-2">
              <BookOpen className="h-3.5 w-3.5 text-primary" />
              دليل أعمدة القالب والمرجع
            </span>
            {showImportGuide ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
          {showImportGuide && (
            <div className="p-3 space-y-3 bg-card/50 dark:bg-card/30">
              <div>
                <h5 className="text-[11px] font-bold text-red-500 dark:text-red-400 mb-1.5 flex items-center gap-1">
                  <span className="inline-block w-1.5 h-1.5 bg-red-500 rounded-full" />
                  إلزامي
                </h5>
                <div className="space-y-1">
                  {REQUIRED_COLUMNS.map((item) => (
                    <div key={item.col} className="flex items-start gap-2 text-[11px] py-1 border-b border-border/50 last:border-0">
                      <code className="bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 px-1.5 py-0.5 rounded font-mono whitespace-nowrap truncate overflow-hidden flex-shrink-0 min-w-[110px]">
                        {item.col}
                      </code>
                      <div className="flex-1 min-w-0">
                        <span className="text-foreground">{item.desc}</span>
                        {item.ex && (
                          <span className="text-muted-foreground ml-1.5">
                            - مثال: <code className="bg-muted px-1 rounded text-[11px]">{item.ex}</code>
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h5 className="text-[11px] font-bold text-amber-500 dark:text-amber-400 mb-1.5 flex items-center gap-1">
                  <span className="inline-block w-1.5 h-1.5 bg-amber-500 rounded-full" />
                  موصى به
                </h5>
                <div className="space-y-1">
                  {RECOMMENDED_COLUMNS.map((item) => (
                    <div key={item.col} className="flex items-start gap-2 text-[11px] py-1 border-b border-border/50 last:border-0">
                      <code className="bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 rounded font-mono whitespace-nowrap truncate overflow-hidden flex-shrink-0 min-w-[110px]">
                        {item.col}
                      </code>
                      <div className="flex-1 min-w-0">
                        <span className="text-foreground">{item.desc}</span>
                        <span className="text-muted-foreground ml-1.5">
                          - مثال: <code className="bg-muted px-1 rounded text-[11px]">{item.ex}</code>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h5 className="text-[11px] font-bold text-blue-500 dark:text-blue-400 mb-1.5 flex items-center gap-1">
                  <span className="inline-block w-1.5 h-1.5 bg-blue-500 rounded-full" />
                  اختياري
                </h5>
                <div className="space-y-1">
                  {OPTIONAL_COLUMNS.map((item) => (
                    <div key={item.col} className="flex items-start gap-2 text-[11px] py-1 border-b border-border/50 last:border-0">
                      <code className="bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 px-1.5 py-0.5 rounded font-mono whitespace-nowrap truncate overflow-hidden flex-shrink-0 min-w-[110px]">
                        {item.col}
                      </code>
                      <div className="flex-1 min-w-0">
                        <span className="text-foreground">{item.desc}</span>
                        <span className="text-muted-foreground ml-1.5">
                          - مثال: <code className="bg-muted px-1 rounded text-[11px]">{item.ex}</code>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3 px-2 py-1.5 bg-muted/30 dark:bg-card/40 rounded text-[11px] border border-border/50">
                <span className="text-red-500 font-semibold">● إلزامي</span>
                <span className="text-amber-500 font-semibold">● موصى به</span>
                <span className="text-muted-foreground">● اختياري</span>
              </div>

              <div className="p-2.5 bg-amber-50 dark:bg-amber-900/15 border border-amber-200 dark:border-amber-500/25 rounded text-[11px] text-amber-700 dark:text-amber-300">
                <p className="font-medium flex items-center gap-1 mb-1">
                  <Info className="h-3 w-3" />
                  إرشادات الاستيراد
                </p>
                <ul className="space-y-0.5 ml-4 list-disc">
                  <li>قم بتنزيل قالب Excel/CSV أولًا لضمان التنسيق الصحيح</li>
                  <li>يجب أن يتطابق عمودا <strong>Profile</strong> و<strong>Router</strong> تمامًا مع الأسماء المسجلة في النظام</li>
                  <li>لنظام <strong>PREPAID</strong> أدخل تاريخ الانتهاء، ولنظام <strong>POSTPAID</strong> أدخل يوم الفاتورة</li>
                  <li>إذا كان اسم المستخدم موجودًا مسبقًا فسيتم تحديث بياناته تلقائيًا</li>
                  <li>كلمة المرور الفارغة تُولّد تلقائيًا، واسم المستخدم وكلمة المرور مطلوبان لـ PPPoE</li>
                  <li>إذا لم توجد الباقة، يُستورد المشترك ويمكن تعيين الباقة له يدويًا بعد الاستيراد</li>
                  <li>الحد الأقصى 1000 صف في كل عملية استيراد</li>
                </ul>
              </div>
            </div>
          )}
        </div>

        <div>
          <ModalLabel required>{t('pppoe.selectFile')}</ModalLabel>
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            onChange={onFileChange}
            className="w-full px-3 py-2 text-xs bg-background dark:bg-card border border-border dark:border-border rounded-lg text-foreground file:mr-4 file:py-1 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-primary/20 dark:file:bg-primary/10 file:text-foreground hover:file:bg-primary/30 dark:hover:file:bg-primary/10 focus:border-primary dark:focus:border-brand-500 focus:ring-1 focus:ring-primary/30 dark:focus:ring-brand-500/30 transition"
          />
          <p className="text-[11px] text-muted-foreground mt-1">{t('pppoe.csvExcelFormat')}</p>
        </div>

        {importFile && (
          <div className="p-3 border border-border dark:border-border rounded-lg bg-muted/30 dark:bg-card/50 text-xs space-y-3">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary flex-shrink-0" />
              <span className="font-medium text-foreground truncate">{importFile.name}</span>
              <span className="text-muted-foreground flex-shrink-0">({(importFile.size / 1024).toFixed(1)} KB)</span>
            </div>

            {importPreviewLoading && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <RefreshCcw className="h-3 w-3 animate-spin" />
                <span>جاري تحميل المعاينة...</span>
              </div>
            )}

            {!importPreviewLoading && importPreview.length > 0 && (() => {
              const validRows = importPreview.filter((r) => r.username && r.name && r.phone);
              const skipRows = importPreview.filter((r) => !r.username || !r.name || !r.phone);
              const noProfileRows = importPreview.filter((r) => r.username && r.name && r.phone && !r.profile);
              return (
                <div className="space-y-2">
                  <div className="flex gap-2 flex-wrap items-center">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 rounded text-[11px] font-semibold">
                      <CheckCircle2 className="h-3 w-3" />
                      {validRows.length} جاهز للاستيراد
                    </span>
                    {noProfileRows.length > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 rounded text-[11px] font-semibold">
                        <AlertTriangle className="h-3 w-3" />
                        {noProfileRows.length} بدون باقة
                      </span>
                    )}
                    {skipRows.length > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 rounded text-[11px] font-semibold">
                        <XCircle className="h-3 w-3" />
                        {skipRows.length} سيتم تخطيها (بيانات ناقصة)
                      </span>
                    )}
                  </div>

                  <div className="overflow-x-auto rounded border border-border/50">
                    <table className="ao-table w-full border-collapse text-[11px]">
                      <thead>
                        <tr className="bg-muted/50 dark:bg-card/60 text-left">
                          <th className="px-2 py-1 font-medium text-muted-foreground">#</th>
                          <th className="px-2 py-1 font-medium text-muted-foreground">Username</th>
                          <th className="px-2 py-1 font-medium text-muted-foreground">الاسم</th>
                          <th className="px-2 py-1 font-medium text-muted-foreground">الهاتف</th>
                          <th className="px-2 py-1 font-medium text-muted-foreground">Profile</th>
                          <th className="px-2 py-1 font-medium text-muted-foreground">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importPreview.slice(0, 8).map((row, i) => {
                          const isValid = row.username && row.name && row.phone;
                          const hasProfile = !!row.profile;
                          return (
                            <tr key={i} className={`border-t border-border/40 ${!isValid ? 'opacity-50' : ''}`}>
                              <td className="px-2 py-1 text-muted-foreground">{i + 1}</td>
                              <td className="px-2 py-1 font-medium text-foreground">
                                {row.username || <span className="text-red-500 italic">فارغ</span>}
                              </td>
                              <td className="px-2 py-1 text-foreground">
                                {row.name || <span className="text-muted-foreground">-</span>}
                              </td>
                              <td className="px-2 py-1 text-foreground">
                                {row.phone || <span className="text-muted-foreground">-</span>}
                              </td>
                              <td className="px-2 py-1 text-foreground">
                                {row.profile || <span className="text-amber-500 italic">بدون باقة</span>}
                              </td>
                              <td className="px-2 py-1">
                                {!isValid ? (
                                  <span className="text-red-500 font-semibold">✗ تم التخطي</span>
                                ) : !hasProfile ? (
                                  <span className="text-amber-500 font-semibold">بدون باقة</span>
                                ) : (
                                  <span className="text-green-600 dark:text-green-400">✓ OK</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {importPreview.length > 8 && (
                    <p className="text-[11px] text-muted-foreground italic text-center">
                      ... و {importPreview.length - 8} صفوف أخرى
                    </p>
                  )}
                </div>
              );
            })()}

            {!importPreviewLoading && importPreview.length === 0 && (
              <p className="text-[11px] text-muted-foreground">تم اختيار الملف. اضغط على زر الاستيراد لبدء الرفع.</p>
            )}
          </div>
        )}

        {importResult && (
          <div className="p-3 border border-border dark:border-border rounded-lg bg-muted/30 dark:bg-card/50 text-xs max-h-60 overflow-y-auto">
            <div className="flex items-center gap-1 text-green-600 dark:text-green-500 mb-2">
              <CheckCircle2 className="h-3 w-3" />
              {importResult.success} {t('common.create')}
              {importResult.updated > 0 && (
                <span className="ml-2 text-blue-500 dark:text-brand-500">· {importResult.updated} تم التحديث</span>
              )}
            </div>
            {importResult.failed > 0 && (
              <div className="text-red-500 dark:text-red-500">
                <div className="font-medium mb-1">
                  {importResult.failed} {t('notifications.failed')}
                </div>
                {importResult.errors && importResult.errors.length > 0 && (
                  <div className="space-y-1 mt-2 text-[11px]">
                    {importResult.errors.map((error, idx) => (
                      <div key={idx} className="p-1.5 bg-red-50 dark:bg-red-500/10 rounded border border-red-300 dark:border-red-500/30">
                        <div className="font-medium text-foreground">
                          الصف {error.line}: {error.username || 'N/A'}
                        </div>
                        <div className="text-red-500 dark:text-red-500">{error.error}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </ModalButton>
        <ModalButton variant="primary" onClick={onImport} disabled={!importFile || importing}>
          {importing ? t('notifications.processing') : t('common.import')}
        </ModalButton>
      </ModalFooter>
    </SimpleModal>
  );
}
