'use client';

import { usePaymentStatus } from '../use-payment-status';

import { useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Clock, RefreshCw, Loader2, Info, AlertCircle } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';

function PaymentResult() {
  const params = useSearchParams();
  return <PaymentPendingContent key={params.toString()} />;
}

function PaymentPendingContent() {
  const router = useRouter();
  const { status, invoice, query, token, error, loading, checking, refresh } = usePaymentStatus();
  useEffect(() => {
    if (status === 'PAID') router.replace('/payment/success?' + query);
    if (status === 'FAILED') router.replace('/payment/failed?' + query + '&reason=failed');
  }, [status, query, router]);

  if (loading || status === 'PAID' || status === 'FAILED') return (
    <div className="min-h-dvh bg-muted relative overflow-hidden flex items-center justify-center p-4">
      <div className="text-center relative z-10">
        <Loader2 className="w-10 h-10 animate-spin mx-auto text-primary mb-3" />
        <p className="text-xs text-muted-foreground">جارٍ التحقق من الحالة…</p>
      </div>
    </div>
  );

  if (error || status !== 'PENDING') return (
    <div className="min-h-dvh bg-muted relative overflow-hidden flex items-center justify-center p-4">
      <div className="relative z-10 max-w-sm w-full bg-muted/80 rounded-2xl border border-red-500/50 p-6 text-center ">
        <div className="w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center mx-auto mb-3 border border-red-500/50">
          <AlertCircle className="w-6 h-6 text-red-500" aria-hidden="true" />
        </div>
        <h1 className="text-base font-bold text-foreground mb-1">تعذر تحميل بيانات الدفع</h1>
        <p className="text-xs text-muted-foreground mb-4">{error || 'لم يتأكد السداد'}</p>
        {query && <button onClick={refresh} disabled={checking} className="px-4 py-3 text-primary">تحديث الحالة</button>}
        <button onClick={() => router.push('/')} className="px-6 py-2.5 text-xs font-bold bg-primary text-white rounded-xl">رجوع</button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-muted relative py-6 px-4">
      <div className="max-w-md mx-auto space-y-4 relative z-10">
        <div className="text-center">
          <div className="inline-block relative mb-4">
            <div className="absolute inset-0 bg-primary/30 rounded-full animate-pulse"></div>
            <div className="relative w-20 h-20 bg-primary rounded-full flex items-center justify-center mx-auto ">
              <Clock className="w-10 h-10 text-white " />
            </div>
          </div>
          <h1 className="text-xl font-bold text-primary mb-1">بانتظار الدفع</h1>
          <p className="text-xs text-muted-foreground">تجري معالجة الدفعة</p>
        </div>

        <div className="bg-muted/80 rounded-2xl border border-primary/50 overflow-hidden ">
          {invoice && (
            <div className="bg-primary px-4 py-3">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] text-white">الفاتورة</span>
                <span className="px-2 py-0.5 bg-black/15 rounded-full text-[11px] font-bold text-white">قيد الانتظار</span>
              </div>
              <p className="text-sm font-bold text-white">#{invoice.invoiceNumber}</p>
            </div>
          )}
          <div className="p-5 space-y-4">
            {invoice && (
              <div className="text-center py-5 bg-primary/10 rounded-xl border border-primary/20">
                <p className="text-[11px] text-muted-foreground mb-1">إجمالي المبلغ</p>
                <p className="text-3xl font-bold text-primary">{formatCurrency(invoice.amount)}</p>
              </div>
            )}
            <div className="bg-primary/10 border border-primary/30 rounded-xl p-4">
              <div className="flex items-start gap-3">
                <Info className="w-5 h-5 text-primary mt-0.5 flex-shrink-0" />
                <div className="text-xs text-muted-foreground space-y-1.5">
                  <p className="font-bold text-primary">الخطوات التالية</p>
                  <ol className="list-decimal list-inside space-y-1 ml-1">
                    <li>إذا دفعت بالفعل، انتظر التأكيد قبل أي محاولة أخرى.</li>
                    <li>لا تغلق هذه الصفحة</li>
                    <li>سيتم تحديث الحالة تلقائيًا</li>
                  </ol>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
              <div className="w-2 h-2 bg-success rounded-full animate-pulse "></div>
              <span>تحديث تلقائي كل 5 ثوانٍ</span>
            </div>

          </div>
        </div>

        <div className="space-y-2">
          <button onClick={refresh} disabled={checking} className="w-full flex items-center justify-center gap-2 px-4 py-3 text-xs font-medium bg-card text-foreground rounded-xl border border-border hover:border-brand-500 disabled:opacity-50">
            <RefreshCw className={`w-4 h-4 text-primary ${checking ? 'animate-spin' : ''}`} />{checking ? 'جارٍ التحقق…' : 'فحص الحالة'}
          </button>
          <button
            onClick={() => {
              if (token?.startsWith('DEP-')) router.push('/agent/dashboard');
              else if (token) router.push(`/pay/${encodeURIComponent(token)}`);
              else router.push('/customer');
            }}
            className="w-full px-4 py-3 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {invoice ? 'العودة إلى الفاتورة' : 'العودة إلى الحساب'}
          </button>
        </div>

        <p className="text-center text-[11px] text-muted-foreground">سيتم تحويلك تلقائيًا فور نجاح الدفع</p>
      </div>
    </div>
  );
}

export default function PaymentPendingPage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh bg-muted flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    }>
      <PaymentResult />
    </Suspense>
  );
}
