'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';

interface Invoice {
  invoiceNumber: string;
  amount: number;
  status: string;
  paidAt: string | null;
  customerName: string | null;
  customerPhone: string | null;
  user: { name: string; phone: string; expiredAt: string | null } | null;
}
interface AgentDeposit {
  amount: number;
  status: string;
  paidAt: string | null;
  agentName: string;
  newBalance: number;
}
interface Result {
  status: 'PAID' | 'PENDING' | 'FAILED' | 'UNCONFIRMED';
  invoice?: Invoice;
  deposit?: AgentDeposit;
}

export function usePaymentStatus() {
  const params = useSearchParams();
  const token = params.get('token');
  const order = params.get('order_id');
  const query = token ? 'token=' + encodeURIComponent(token) : order ? 'order_id=' + encodeURIComponent(order) : '';
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!query) {
      setError('رابط الدفع غير مكتمل');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const isDeposit = token?.startsWith('DEP-');
    let timer: ReturnType<typeof setTimeout>;
    let errors = 0;
    async function check() {
      setChecking(true);
      try {
        const response = !token
          ? await fetch(`/api/payment/check-order?orderId=${encodeURIComponent(order || '')}`, { signal, cache: 'no-store' })
          : isDeposit
            ? await fetch(`/api/agent/deposit/check?${query}`, { signal, cache: 'no-store' })
            : await fetch(`/api/invoices/check?${query}`, { signal, cache: 'no-store' });
        const data = await response.json();
        if (signal.aborted) return;
        const invoice: Invoice | undefined = token && !isDeposit ? data.invoice : undefined;
        const deposit: AgentDeposit | undefined = isDeposit ? data.deposit : undefined;
        const state = token ? (invoice || deposit)?.status : data.status;
        if (!response.ok || !state || (!token && data.success !== true)) {
          setError('تعذر التحقق من حالة الدفع. حاول مرة أخرى.');
          if ((response.status === 404 || response.status >= 500) && ++errors < 3) timer = setTimeout(check, 5000);
          return;
        }
        const status = state === (token ? 'PAID' : 'settlement') ? 'PAID'
          : ['FAILED', 'CANCELLED', 'EXPIRED', 'OVERDUE', 'cancel'].includes(state) ? 'FAILED'
          : state === (token ? 'PENDING' : 'pending') ? 'PENDING' : 'UNCONFIRMED';
        errors = 0;
        setError('');
        setResult({ status, invoice, deposit });
        if (status === 'PENDING') timer = setTimeout(check, 5000);
      } catch {
        if (!signal.aborted) {
          setError('تعذر التحقق من حالة الدفع. حاول مرة أخرى.');
          if (++errors < 3) timer = setTimeout(check, 5000);
        }
      } finally {
        if (!signal.aborted) setChecking(false);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [query, token, order, attempt]);

  return { ...result, query, token, checking, error, loading: !result && !error, refresh: () => retry(n => n + 1) };
}
