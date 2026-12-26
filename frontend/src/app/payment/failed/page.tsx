'use client';

import { usePaymentStatus } from '../use-payment-status';

import { yemenMobile } from '@/lib/yemen-phone';
import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { XCircle, RefreshCw, Home, Loader2, AlertTriangle, MessageCircle } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';

function paymentReason(reason: string) {
  switch (reason.toLowerCase()) {
    case 'cancel': case 'payment_cancelled': return 'أُلغي الدفع.';
    case 'expire': return 'انتهت مهلة الدفع.';
    case 'deny': return 'رُفضت عملية الدفع.';
    default: return 'لم تكتمل عملية الدفع.';
  }
}

function PaymentResult() {
  const params = useSearchParams();
  return <PaymentFailedContent key={params.toString()} />;
}

function PaymentFailedContent() {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { status, invoice, token, query, loading } = usePaymentStatus();
  const reason = searchParams.get('reason');
  const invoiceNumber = invoice?.invoiceNumber;
  const [companyPhone, setCompanyPhone] = useState('');
  useEffect(() => {
    if (status === 'PAID') router.replace('/payment/success?' + query);
    if (status === 'PENDING') router.replace('/payment/pending?' + query);
  }, [status, query, router]);
  useEffect(() => {
    fetch('/api/company/info').then(res => res.json()).then(data => {
      const c = data.data || data;
      setCompanyPhone(yemenMobile(c?.phone) ?? '');
    }).catch(() => setCompanyPhone(''));
  }, []);

  if (loading || status === 'PAID' || status === 'PENDING') return (
    <div className="min-h-dvh bg-muted relative overflow-hidden flex items-center justify-center p-4">
      <div className="text-center relative z-10">
        <Loader2 className="w-10 h-10 animate-spin mx-auto text-destructive mb-3" />
        <p className="text-xs text-muted-foreground">{t('payment.loadingInfo')}</p>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-muted relative py-6 px-4">
      <div className="max-w-md mx-auto space-y-4 relative z-10">
        <div className="text-center">
          <div className="inline-block relative mb-4">
            <div className="absolute inset-0 bg-red-500/30 rounded-full animate-pulse"></div>
            <div className="relative w-20 h-20 bg-destructive rounded-full flex items-center justify-center mx-auto ">
              <XCircle className="w-10 h-10 text-white " />
            </div>
          </div>
          <h1 className="text-xl font-bold text-destructive mb-1">{!query || status === 'FAILED' ? t('payment.paymentFailed') : 'لم يتأكد السداد'}</h1>
          <p className="text-xs text-muted-foreground">{t('payment.transactionNotCompleted')}</p>
        </div>

        <div className="bg-muted/80 rounded-2xl border border-red-500/50 overflow-hidden ">
          <div className="p-5 space-y-4">
            <div className="flex justify-center">
              <div className="w-14 h-14 bg-primary/20 rounded-full flex items-center justify-center border border-primary/30">
                <AlertTriangle className="w-7 h-7 text-primary" />
              </div>
            </div>

            {invoiceNumber && (
              <div className="text-center">
                <p className="text-[11px] text-muted-foreground mb-0.5">الفاتورة</p>
                <p className="text-sm font-bold text-foreground">#{invoiceNumber}</p>
              </div>
            )}

            {reason && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3">
                <p className="text-xs font-medium text-destructive text-center">{paymentReason(reason)}</p>
              </div>
            )}

            <div className="bg-card/50 rounded-xl p-4">
              <p className="text-xs font-bold text-muted-foreground mb-2">{t('payment.possibleCauses')}</p>
              <ul className="text-[11px] text-muted-foreground space-y-1.5 list-disc list-inside">
                <li>{t('payment.cause1')}</li>
                <li>{t('payment.cause2')}</li>
                <li>{t('payment.cause3')}</li>
                <li>{t('payment.cause4')}</li>
                <li>{t('payment.cause5')}</li>
              </ul>
            </div>

            <div className="text-center">
              <p className="text-[11px] text-muted-foreground">تحقّق من حالة الفاتورة قبل تكرار الدفع.</p>
              <p className="text-[11px] text-muted-foreground">{t('payment.tryAgainOrContact')}</p>
            </div>
          </div>
        </div>

        <div className="flex gap-3">
          <button onClick={() => router.push('/')} className="flex-1 flex items-center justify-center gap-2 px-4 py-3 text-xs font-medium bg-card text-foreground rounded-xl border border-border hover:border-red-500">
            <Home className="w-4 h-4 text-destructive" />{t('common.back')}
          </button>
          {token && invoice && status === 'FAILED' && (
            <button onClick={() => router.push(`/pay/${encodeURIComponent(token)}`)} className="flex-1 flex items-center justify-center gap-2 px-4 py-3 text-xs font-bold text-white bg-destructive rounded-xl ">
              <RefreshCw className="w-4 h-4" />{t('payment.tryAgain')}
            </button>
          )}
        </div>

        {companyPhone && <div className="text-center space-y-2">
          <p className="text-[11px] text-muted-foreground">{t('payment.needHelp')}</p>
          <a href={`https://wa.me/${companyPhone}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-success hover:text-primary font-medium transition-colors">
            <MessageCircle className="w-4 h-4" />
            {t('payment.contactCS')}
          </a>
        </div>}
      </div>
    </div>
  );
}

export default function PaymentFailedPage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh bg-muted flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-destructive" />
      </div>
    }>
      <PaymentResult />
    </Suspense>
  );
}
