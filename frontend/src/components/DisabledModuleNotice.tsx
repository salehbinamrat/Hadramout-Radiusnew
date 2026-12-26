'use client';

import Link from 'next/link';
import { ShieldOff, ArrowRight, Database } from 'lucide-react';

export interface DisabledModuleNoticeProps {
  title: string;
  moduleKey: string;
  reason?: string;
  backHref?: string;
  backLabel?: string;
}

/**
 * Clean enterprise status view for modules intentionally disabled via HTTP 410 policy.
 * Prevents dead API calls and red 410 console errors while confirming historical data safety.
 */
export function DisabledModuleNotice({
  title,
  moduleKey,
  reason = 'تم تعطيل هذه الوحدة واستبعادها من التشغيل وفق سياسة حضرموت RADIUS الحالية.',
  backHref = '/admin/dashboard',
  backLabel = 'العودة إلى لوحة القيادة',
}: DisabledModuleNoticeProps) {
  return (
    <div
      dir="rtl"
      className="min-h-[60vh] flex items-center justify-center px-4 py-12"
    >
      <div className="w-full max-w-xl rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <ShieldOff className="h-7 w-7" aria-hidden="true" />
        </div>

        <h1 className="text-xl font-bold text-foreground mb-2">{title}</h1>
        <p className="text-sm leading-7 text-muted-foreground mb-6">{reason}</p>

        <div className="mb-6 flex items-center justify-center gap-2 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
          <Database className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>جميع البيانات التاريخية محفوظة بأمان في قاعدة البيانات دون حذف.</span>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <Link
            href={backHref}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            <span>{backLabel}</span>
          </Link>
          <span className="rounded-lg border border-border px-3 py-2 font-mono text-xs text-muted-foreground" dir="ltr">
            policy:{moduleKey} · HTTP 410
          </span>
        </div>
      </div>
    </div>
  );
}
