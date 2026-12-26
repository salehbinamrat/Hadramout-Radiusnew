'use client';

import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Loader2,
  FileText,
  CheckCircle,
  CheckCircle2,
  Copy,
  Check,
  ExternalLink,
  Search,
  Printer,
  PlusSquare,
  Users,
  User as UserIcon,
  AlertCircle,
} from 'lucide-react';
import { CashTopupCorrection } from '../CashTopupCorrection';
import type { Invoice } from '../types';

export interface CollectorOption {
  id: string;
  name?: string | null;
  username?: string | null;
}

export interface GenerateInvoiceResult {
  message: string;
  generated: number;
  skipped: number;
  errors: Array<{ username: string; error: string }>;
}

export interface GenerateUserCandidate {
  id: string;
  name: string;
  username: string;
  profile?: { name?: string | null } | null;
}

interface InvoiceDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedInvoice: Invoice | null;
  canReviewCashTopup?: boolean;
  copiedId: string | null;
  t: (key: string) => string;
  getStatusBadge: (status: string, activationStatus?: string | null, transferPending?: boolean) => ReactNode;
  formatCurrency: (amount: number) => string;
  formatDate: (date: string | Date) => string;
  onCopyPaymentLink: (invoice: Invoice) => void;
  onCashTopupComplete: (reference: string) => void;
}

export function InvoiceDetailDialog({
  open,
  onOpenChange,
  selectedInvoice,
  canReviewCashTopup,
  copiedId,
  t,
  getStatusBadge,
  formatCurrency,
  formatDate,
  onCopyPaymentLink,
  onCashTopupComplete,
}: InvoiceDetailDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">{t('common.details')}</DialogTitle>
          <DialogDescription className="text-xs">{selectedInvoice?.invoiceNumber}</DialogDescription>
        </DialogHeader>
        {selectedInvoice && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[11px] text-muted-foreground">{t('invoices.invoiceNumber')}</p>
                <p className="font-mono font-medium">{selectedInvoice.invoiceNumber}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">{t('invoices.status')}</p>
                <div className="mt-0.5">{getStatusBadge(selectedInvoice.status, selectedInvoice.activationStatus, selectedInvoice.transferPending)}</div>
              </div>
            </div>
            <div className="border-t pt-3 border-border">
              <p className="text-[11px] text-muted-foreground">{t('invoices.customer')}</p>
              <p className="font-medium">{selectedInvoice.user?.name || selectedInvoice.customerName || t('invoices.deleted')}</p>
              <p className="text-muted-foreground">{selectedInvoice.user?.phone || selectedInvoice.customerPhone || '-'}</p>
              {(selectedInvoice.user?.email || selectedInvoice.customerEmail) && (
                <p className="text-muted-foreground text-[11px]">{selectedInvoice.user?.email || selectedInvoice.customerEmail}</p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[11px] text-muted-foreground">{t('nav.profile')}</p>
                <p>{selectedInvoice.user?.profile?.name || '-'}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">{t('invoices.amount')}</p>
                <p className="text-base font-bold text-success">{formatCurrency(Number(selectedInvoice.amount))}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[11px] text-muted-foreground">{t('invoices.createdAt')}</p>
                <p>{formatDate(selectedInvoice.createdAt)}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">{t('invoices.dueDate')}</p>
                <p>{formatDate(selectedInvoice.dueDate)}</p>
              </div>
            </div>
            {canReviewCashTopup && selectedInvoice.invoiceType === 'TOPUP' &&
             selectedInvoice.status === 'PAID' && selectedInvoice.paymentMethod === 'cash' && !selectedInvoice.settlementConfirmedAt && (
              <CashTopupCorrection key={selectedInvoice.id} invoice={selectedInvoice} onComplete={onCashTopupComplete} />
            )}
            {!selectedInvoice.transferPending && ['PENDING', 'OVERDUE'].includes(selectedInvoice.status) && selectedInvoice.paymentLink && (
              <div className="border-t pt-3 border-border">
                <p className="text-[11px] text-muted-foreground mb-1.5">{t('invoices.paymentLink')}</p>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={selectedInvoice.paymentLink}
                    readOnly
                    className="flex-1 px-2 py-1.5 text-[11px] bg-muted border border-border rounded font-mono truncate"
                  />
                  <button onClick={() => onCopyPaymentLink(selectedInvoice)} className="p-1.5 hover:bg-muted rounded">
                    {copiedId === selectedInvoice.id ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                  <button onClick={() => window.open(selectedInvoice.paymentLink!, '_blank')} className="p-1.5 hover:bg-muted rounded" aria-label="فتح في تبويب جديد">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" className="h-8 text-xs">{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface InvoicePrintDialogProps {
  invoice: Invoice | null;
  onClose: () => void;
  onPrintStandard: (invoice: Invoice) => void;
  onPrintThermal: (invoice: Invoice) => void;
  t: (key: string) => string;
}

export function InvoicePrintDialog({
  invoice,
  onClose,
  onPrintStandard,
  onPrintThermal,
  t,
}: InvoicePrintDialogProps) {
  return (
    <Dialog open={invoice !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-xs p-0 overflow-y-auto gap-0">
        <div className="h-1 w-full bg-primary" />
        <div className="p-5">
          <DialogHeader className="mb-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-full bg-primary/15 border border-primary/30">
                <Printer className="w-4 h-4 text-primary" />
              </div>
              <div>
                <DialogTitle className="text-sm font-bold">اختيار نوع الطابعة</DialogTitle>
                <DialogDescription className="text-[11px] font-mono mt-0.5">
                  {invoice?.invoiceNumber}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <button
              onClick={() => { if (invoice) { onClose(); onPrintStandard(invoice); } }}
              className="flex items-center gap-3 w-full px-4 py-3 rounded-xl ao-gradient-primary text-white hover:brightness-110 transition-colors"
            >
              <FileText className="w-5 h-5 flex-shrink-0" />
              <div className="text-start">
                <div className="text-sm font-bold">طابعة عادية</div>
                <div className="text-[11px] opacity-80">A4 / Letter &mdash; فاتورة كاملة</div>
              </div>
            </button>
            <button
              onClick={() => { if (invoice) { onClose(); onPrintThermal(invoice); } }}
              className="flex items-center gap-3 w-full px-4 py-3 rounded-xl bg-card text-foreground border border-border hover:bg-muted transition-colors"
            >
              <Printer className="w-5 h-5 flex-shrink-0" />
              <div className="text-start">
                <div className="text-sm font-bold">طابعة حرارية</div>
                <div className="text-[11px] opacity-80">58mm / 80mm &mdash; إيصال</div>
              </div>
            </button>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              size="sm"
              className="h-8 text-xs"
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface InvoicePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedInvoice: Invoice | null;
  collectors: CollectorOption[];
  payCollectorId: string;
  onPayCollectorIdChange: (id: string) => void;
  isPending: boolean;
  onConfirmPayment: (e: FormEvent) => void;
  formatCurrency: (amount: number) => string;
  t: (key: string) => string;
}

export function InvoicePaymentDialog({
  open,
  onOpenChange,
  selectedInvoice,
  collectors,
  payCollectorId,
  onPayCollectorIdChange,
  isPending,
  onConfirmPayment,
  formatCurrency,
  t,
}: InvoicePaymentDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-xs p-0 overflow-y-auto gap-0">
        <div className="h-1 w-full bg-success" />
        <div className="p-5">
          <DialogHeader className="mb-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-full bg-success/15 border border-success/30">
                <CheckCircle2 className="w-4 h-4 text-success" />
              </div>
              <div>
                <DialogTitle className="text-sm font-bold">{t('invoices.markAsPaid')}</DialogTitle>
                <DialogDescription className="text-[11px] font-mono mt-0.5">
                  {selectedInvoice?.invoiceNumber}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <form onSubmit={onConfirmPayment} className="space-y-3">
            <p className="text-sm font-semibold">تحصيل نقدي · {selectedInvoice?.collectionLabel || 'سداد فاتورة'}</p>
            <div className="rounded-xl border border-border/60 bg-muted/30 divide-y divide-border/40">
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <span className="text-[11px] text-muted-foreground">{t('invoices.customer')}</span>
                <span className="text-xs font-semibold">{selectedInvoice?.user?.name || selectedInvoice?.customerName || t('invoices.deleted')}</span>
              </div>
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <span className="text-[11px] text-muted-foreground">{t('invoices.amount')}</span>
                <span className="text-sm font-bold text-success">{formatCurrency(Number(selectedInvoice?.amount || 0))}</span>
              </div>
            </div>

            {collectors.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor="pay-collector" className="text-[11px] font-medium text-muted-foreground">{t('invoices.receivedBy')}</label>
                <select
                  id="pay-collector"
                  value={payCollectorId}
                  onChange={(e) => onPayCollectorIdChange(e.target.value)}
                  className="w-full h-9 rounded-lg border border-input bg-background px-3 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{t('invoices.receivedByNone')}</option>
                  {collectors.map((c) => <option key={c.id} value={c.id}>{c.name || c.username}</option>)}
                </select>
                <p className="text-[11px] text-muted-foreground leading-snug">للتحويل البنكي، اعتمد الإثبات من شاشة المراجعة.</p>
              </div>
            )}

            <div className="flex items-start gap-2 bg-info/10 border border-info/20 rounded-xl px-3 py-2.5">
              <CheckCircle className="w-3.5 h-3.5 text-info flex-shrink-0 mt-0.5" />
              <p className="text-[11px] text-info leading-snug">{selectedInvoice?.collectionKind === 'TOPUP'
                ? 'سيُضاف المبلغ إلى الرصيد مرة واحدة دون تغيير صلاحية الاشتراك.'
                : selectedInvoice?.collectionKind === 'PACKAGE'
                  ? 'ستتغيّر الباقة مع بقاء تاريخ الانتهاء كما هو.'
                  : selectedInvoice?.collectionKind === 'INSTALLATION'
                    ? 'تُحتسب رسوم التركيب حسب فترة الاشتراك الأولى.'
                    : selectedInvoice?.collectionKind === null
                      ? 'تحتاج هذه الفاتورة إلى مراجعة الإدارة قبل السداد.'
                      : 'تُحتسب الصلاحية حسب دورة الفوترة. يظهر تأخر تفعيل الخدمة في حالة الفاتورة.'}</p>
            </div>

            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isPending} size="sm" className="flex-1 h-9 text-xs">
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={isPending || selectedInvoice?.collectionKind === null} size="sm" className="flex-1 h-9 text-xs bg-success hover:bg-success/90 text-white">
                {isPending ? <Loader2 className="h-3.5 w-3.5 me-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 me-1.5" />}
                {t('common.confirm')}
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface GenerateInvoiceDialogProps {
  open: boolean;
  onClose: () => void;
  genResult: GenerateInvoiceResult | null;
  onResetResult: () => void;
  genScope: 'all' | 'single';
  onScopeChange: (scope: 'all' | 'single') => void;
  genUserId: string;
  genUserSearch: string;
  genUsers: GenerateUserCandidate[];
  genLoadingUsers: boolean;
  onUserSearchChange: (val: string) => void;
  onSelectUser: (user: GenerateUserCandidate) => void;
  genMonth: string;
  onGenMonthChange: (val: string) => void;
  genSkipExisting: boolean;
  onGenSkipExistingChange: (val: boolean) => void;
  genSendWa: boolean;
  onGenSendWaChange: (val: boolean) => void;
  isPending: boolean;
  onGenerate: () => void;
}

export function GenerateInvoiceDialog({
  open,
  onClose,
  genResult,
  onResetResult,
  genScope,
  onScopeChange,
  genUserId,
  genUserSearch,
  genUsers,
  genLoadingUsers,
  onUserSearchChange,
  onSelectUser,
  genMonth,
  onGenMonthChange,
  genSkipExisting,
  onGenSkipExistingChange,
  genSendWa,
  onGenSendWaChange,
  isPending,
  onGenerate,
}: GenerateInvoiceDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-sm p-0 overflow-y-auto gap-0">
        <div className="h-1 w-full bg-primary" />
        <div className="p-5">
          <DialogHeader className="mb-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-full bg-primary/15 border border-primary/30">
                <PlusSquare className="w-4 h-4 text-primary" />
              </div>
              <div>
                <DialogTitle className="text-sm font-bold">إنشاء الفواتير يدويًا</DialogTitle>
                <DialogDescription className="text-[11px] mt-0.5">
                  إنشاء الفواتير للمشتركين بالدفع الآجل والمسبق
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {genResult ? (
            <div className="space-y-3">
              <div className={`rounded-xl border p-3 ${genResult.errors.length === 0 ? 'border-success/30 bg-success/10' : 'border-warning/30 bg-warning/10'}`}>
                <p className="text-xs font-semibold mb-2">{genResult.message}</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="text-center">
                    <p className="text-lg font-bold text-success">{genResult.generated}</p>
                    <p className="text-[11px] text-muted-foreground">تم الإنشاء</p>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-bold text-muted-foreground">{genResult.skipped}</p>
                    <p className="text-[11px] text-muted-foreground">تم التجاوز</p>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-bold text-destructive">{genResult.errors.length}</p>
                    <p className="text-[11px] text-muted-foreground">فشل</p>
                  </div>
                </div>
              </div>
              {genResult.errors.length > 0 && (
                <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 max-h-32 overflow-y-auto">
                  <p className="text-[11px] font-semibold text-destructive mb-1.5">تفاصيل الأخطاء:</p>
                  {genResult.errors.map((e, i) => (
                    <p key={i} className="text-[11px] text-muted-foreground"><span className="font-mono text-foreground">{e.username}</span>: {e.error}</p>
                  ))}
                </div>
              )}
              <div className="flex gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" className="flex-1 h-9 text-xs" onClick={onResetResult}>
                  توليد مجددًا
                </Button>
                <Button type="button" size="sm" className="flex-1 h-9 text-xs" onClick={onClose}>
                  تم
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="text-[11px] font-medium text-muted-foreground mb-1.5 block">النطاق</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onScopeChange('all')}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${genScope === 'all' ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:border-border/80'}`}
                  >
                    <Users className="w-3.5 h-3.5 flex-shrink-0" />جميع المشتركين
                  </button>
                  <button
                    type="button"
                    onClick={() => onScopeChange('single')}
                    className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${genScope === 'single' ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-muted-foreground hover:border-border/80'}`}
                  >
                    <UserIcon className="w-3.5 h-3.5 flex-shrink-0" />مشترك واحد
                  </button>
                </div>
              </div>

              {genScope === 'single' && (
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground mb-1 block">بحث عن مشترك</label>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                      type="text"
                      placeholder="الاسم / اسم المستخدم / رقم الهاتف…"
                      value={genUserSearch}
                      onChange={e => onUserSearchChange(e.target.value)}
                      className="w-full pl-8 pr-3 py-2 text-xs bg-muted/50 border border-border rounded-xl focus:outline-none focus:border-primary/60"
                    />
                  </div>
                  {genLoadingUsers && <p className="text-[11px] text-muted-foreground mt-1">جارٍ البحث…</p>}
                  {genUsers.length > 0 && !genUserId && (
                    <div className="mt-1 rounded-xl border border-border bg-card shadow-lg max-h-36 overflow-y-auto">
                      {genUsers.map(u => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => onSelectUser(u)}
                          className="w-full flex items-start gap-2 px-3 py-2 hover:bg-muted/50 text-start border-b border-border/40 last:border-0"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-medium truncate">{u.name}</p>
                            <p className="text-[11px] text-muted-foreground font-mono">{u.username} · {u.profile?.name || '-'}</p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {genUserId && (
                    <p className="text-[11px] text-success mt-1">✓ تم اختيار المشترك</p>
                  )}
                </div>
              )}

              <div>
                <label className="text-[11px] font-medium text-muted-foreground mb-1 block">شهر الفوترة</label>
                <input
                  type="month"
                  value={genMonth}
                  onChange={e => onGenMonthChange(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-muted/50 border border-border rounded-xl focus:outline-none focus:border-primary/60"
                />
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={genSkipExisting}
                    onChange={e => onGenSkipExistingChange(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span className="text-xs">تجاوز الفاتورة الموجودة لهذا الشهر</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={genSendWa}
                    onChange={e => onGenSendWaChange(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span className="text-xs">إرسال إشعار واتساب بعد الإنشاء</span>
                </label>
              </div>

              {genScope === 'all' && (
                <div className="flex items-start gap-2 bg-primary/10 border border-primary/20 rounded-xl px-3 py-2.5">
                  <AlertCircle className="w-3.5 h-3.5 text-primary flex-shrink-0 mt-0.5" />
                  <p className="text-[11px] text-primary leading-snug">
                    إنشاء الفواتير <strong>لجميع المشتركين النشطين (الدفع الآجل والمسبق)</strong>. يتم تجاوز المشتركين الذين لديهم فاتورة للشهر المحدد وفق الإعداد أعلاه.
                  </p>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" className="flex-1 h-9 text-xs" onClick={onClose} disabled={isPending}>
                  إلغاء
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="flex-1 h-9 text-xs"
                  onClick={onGenerate}
                  disabled={isPending || (genScope === 'single' && !genUserId)}
                >
                  {isPending ? <><Loader2 className="h-3.5 w-3.5 me-1.5 animate-spin" />جارٍ الإنشاء…</> : <><PlusSquare className="h-3.5 w-3.5 me-1.5" />إنشاء الفواتير</>}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
