'use client';

import { usePaymentStatus } from '../use-payment-status';

import { Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { CheckCircle2, Download, ArrowRight, Loader2, Calendar, User, CreditCard, Wallet, AlertCircle } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { formatWIB } from '@/lib/timezone';

function PaymentResult() {
  const params = useSearchParams();
  return <PaymentSuccessContent key={params.toString()} />;
}

function PaymentSuccessContent() {
  const { t } = useTranslation();
  const router = useRouter();
  const { error, loading, token, invoice, deposit, status: currentStatus, query, checking, refresh } = usePaymentStatus();

  if (loading) return (
    <div className="min-h-dvh bg-muted relative overflow-hidden flex items-center justify-center p-4">
      <div className="text-center relative z-10">
        <Loader2 className="w-10 h-10 animate-spin text-success mx-auto mb-3" />
        <p className="text-xs text-muted-foreground">{t('payment.checkingStatus')}</p>
      </div>
    </div>
  );

  if (error) return (
    <div className="min-h-dvh bg-muted relative overflow-hidden flex items-center justify-center p-4">
      <div className="relative z-10 max-w-sm w-full bg-muted/80 rounded-2xl border border-red-500/50 p-6 text-center ">
        <div className="w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-3 border border-red-500/50">
          <AlertCircle className="w-6 h-6 text-red-500" aria-hidden="true" />
        </div>
        <h1 className="text-base font-bold text-foreground mb-1">تعذر تحميل بيانات الدفع</h1>
        <p className="text-xs text-muted-foreground mb-4">{error || t('payment.dataNotFound')}</p>
        {query && <button onClick={refresh} disabled={checking} className="px-4 py-3 text-primary">تحديث الحالة</button>}
        <button onClick={() => router.push('/')} className="px-6 py-2.5 text-xs font-bold bg-primary text-white rounded-xl ">{t('common.back')}</button>
      </div>
    </div>
  );

  if (currentStatus !== 'PAID') {
    return (
      <main className="min-h-dvh bg-background grid place-items-center p-4">
        <div className="ao-card max-w-md space-y-4 p-6 text-center">
          <h1 className="text-xl font-bold">لم يتأكد السداد</h1>
          <p role="status" className="text-muted-foreground">
            {currentStatus === 'PENDING' ? 'الدفعة قيد المعالجة.' : 'تعذّر تأكيد نجاح العملية.'}
            {' '}تحقق من الحالة قبل إجراء دفعة أخرى.
          </p>
          <button type="button" className="rounded-xl bg-primary px-5 py-3 text-primary-foreground"
            onClick={refresh} disabled={checking}>تحديث الحالة</button>
        </div>
      </main>
    );
  }

  // Agent Deposit Success View
  if (deposit) {
    const isPaid = deposit.status === 'PAID';
    return (
      <div className="min-h-dvh bg-muted relative py-6 px-4">
        <div className="max-w-md mx-auto space-y-4 relative z-10">
          <div className="text-center">
            <div className="inline-block relative mb-4">
              <div className="relative w-20 h-20 bg-success rounded-full flex items-center justify-center mx-auto ">
                <CheckCircle2 className="w-10 h-10 text-white " />
              </div>
            </div>
            <h1 className="text-xl font-bold text-success mb-1">{t('payment.depositSuccess')}</h1>
            <p className="text-xs text-muted-foreground">{isPaid ? t('payment.balanceAdded') : t('payment.processing')}</p>
          </div>

          <div className="bg-muted/80 rounded-2xl border border-green-500/50 overflow-hidden ">
            <div className="bg-success px-4 py-3">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] text-white">{t('payment.agentDepositBalance')}</span>
                {isPaid && <span className="px-2 py-0.5 bg-black/15 rounded-full text-[11px] font-bold text-white">{t('payment.depositSuccessStatus')}</span>}
              </div>
              <p className="text-sm font-bold text-white">{deposit.agentName}</p>
            </div>
            <div className="p-5 space-y-4">
              <div className="text-center py-5 bg-green-500/10 rounded-xl border border-green-500/20">
                <p className="text-[11px] text-muted-foreground mb-1">{t('payment.depositAmount')}</p>
                <p className="text-3xl font-bold text-success">{formatCurrency(deposit.amount)}</p>
              </div>
              <div className="space-y-3">
                <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                  <User className="w-4 h-4 text-primary mt-0.5" />
                  <div>
                    <p className="text-[11px] text-muted-foreground">{t('payment.agent')}</p>
                    <p className="text-xs font-bold text-foreground">{deposit.agentName}</p>
                  </div>
                </div>
                {deposit.paidAt && (
                  <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                    <CreditCard className="w-4 h-4 text-primary mt-0.5" />
                    <div>
                      <p className="text-[11px] text-muted-foreground">{t('payment.paymentDate')}</p>
                      <p className="text-xs font-bold text-foreground">{formatWIB(deposit.paidAt)}</p>
                    </div>
                  </div>
                )}
                {isPaid && (
                  <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                    <Wallet className="w-4 h-4 text-success mt-0.5" />
                    <div>
                      <p className="text-[11px] text-muted-foreground">{t('payment.currentBalanceNow')}</p>
                      <p className="text-xs font-bold text-success">{formatCurrency(deposit.newBalance)}</p>
                    </div>
                  </div>
                )}
              </div>
              {isPaid && (
                <div className="bg-green-500/10 border border-green-500/30 rounded-xl p-3">
                  <p className="text-xs text-success text-center font-medium">{t('payment.balanceAddedToAccount')}</p>
                </div>
              )}
            </div>
          </div>

          <button onClick={() => router.push('/agent/dashboard')} className="w-full flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold text-white bg-primary rounded-xl ">
            {t('payment.toDashboard')}<ArrowRight className="w-4 h-4" />
          </button>

          <p className="text-center text-[11px] text-muted-foreground">{t('payment.thankYouDeposit')}</p>
        </div>
      </div>
    );
  }

  if (!invoice) return (
    <main className="min-h-dvh bg-background grid place-items-center p-4">
      <div className="ao-card max-w-md space-y-4 p-6 text-center">
        <h1 className="text-xl font-bold text-success">تم تأكيد السداد</h1>
        <p className="text-muted-foreground">استخدم رابط الدفع الأصلي لعرض تفاصيل الإيصال.</p>
        <button type="button" onClick={() => router.push('/')} className="rounded-xl bg-primary px-5 py-3 text-primary-foreground">العودة للرئيسية</button>
      </div>
    </main>
  );

  // Invoice Success View
  const isPaid = invoice?.status === 'PAID';
  const invoiceToken = token;
  const customerName = invoice?.user?.name || invoice?.customerName || 'مشترك';
  const customerPhone = invoice?.user?.phone || invoice?.customerPhone || '-';
  const expiryDate = invoice?.user?.expiredAt;

  return (
    <div className="min-h-dvh bg-muted relative py-6 px-4">
      <div className="max-w-md mx-auto space-y-4 relative z-10">
        <div className="text-center">
          <div className="inline-block relative mb-4">
            <div className="relative w-20 h-20 bg-success rounded-full flex items-center justify-center mx-auto ">
              <CheckCircle2 className="w-10 h-10 text-white " />
            </div>
          </div>
          <h1 className="text-xl font-bold text-success mb-1">{t('payment.paymentSuccess')}</h1>
          <p className="text-xs text-muted-foreground">{isPaid ? t('payment.invoicePaid') : t('payment.processing')}</p>
        </div>

        <div className="bg-muted/80 rounded-2xl border border-green-500/50 overflow-hidden ">
          <div className="bg-success px-4 py-3">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] text-white">{t('common.invoice')}</span>
              {isPaid && <span className="px-2 py-0.5 bg-black/15 rounded-full text-[11px] font-bold text-white">{t('customer.paid').toUpperCase()}</span>}
            </div>
            <p className="text-sm font-bold text-white">#{invoice?.invoiceNumber}</p>
          </div>
          <div className="p-5 space-y-4">
            <div className="text-center py-5 bg-green-500/10 rounded-xl border border-green-500/20">
              <p className="text-[11px] text-muted-foreground mb-1">{t('payment.totalPayment')}</p>
              <p className="text-3xl font-bold text-success">{formatCurrency(invoice?.amount || 0)}</p>
            </div>
            <div className="space-y-3">
              <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                <User className="w-4 h-4 text-primary mt-0.5" />
                <div>
                  <p className="text-[11px] text-muted-foreground">{t('payment.customer')}</p>
                  <p className="text-xs font-bold text-foreground">{customerName}</p>
                  <p className="text-[11px] text-muted-foreground">{customerPhone}</p>
                </div>
              </div>
              {invoice?.paidAt && (
                <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                  <CreditCard className="w-4 h-4 text-primary mt-0.5" />
                  <div>
                    <p className="text-[11px] text-muted-foreground">{t('payment.paymentDate')}</p>
                    <p className="text-xs font-bold text-foreground">{formatWIB(invoice.paidAt)}</p>
                  </div>
                </div>
              )}
              {expiryDate && (
                <div className="flex items-start gap-3 p-3 bg-card/50 rounded-xl">
                  <Calendar className="w-4 h-4 text-primary mt-0.5" />
                  <div>
                    <p className="text-[11px] text-muted-foreground">{t('payment.activeUntil')}</p>
                    <p className="text-xs font-bold text-success">{formatWIB(expiryDate, 'd MMMM yyyy')}</p>
                  </div>
                </div>
              )}
            </div>
            {isPaid && (
              <div className="bg-green-500/10 border border-green-500/30 rounded-xl p-3">
                <p className="text-xs text-success text-center font-medium">تم تسجيل السداد. راجع حالة الخدمة في حسابك.</p>
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-3">
          {invoiceToken && <button onClick={() => router.push(`/pay/${encodeURIComponent(invoiceToken)}`)} className="flex-1 flex items-center justify-center gap-2 px-4 py-3 text-xs font-medium bg-card text-foreground rounded-xl border border-border hover:border-green-500">
            <Download className="w-4 h-4 text-primary" />{t('payment.viewInvoice')}
          </button>}
          <button onClick={() => router.push('/')} className="flex-1 flex items-center justify-center gap-2 px-4 py-3 text-xs font-bold text-white bg-success rounded-xl ">
            {t('common.done')}<ArrowRight className="w-4 h-4" />
          </button>
        </div>

        <p className="text-center text-[11px] text-muted-foreground">{t('payment.thankYouPayment')}</p>
      </div>
    </div>
  );
}

export default function PaymentSuccessPage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh bg-muted flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-success" />
      </div>
    }>
      <PaymentResult />
    </Suspense>
  );
}
