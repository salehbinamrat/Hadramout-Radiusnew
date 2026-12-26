'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Archive,
  Database,
  FileCode2,
  ScrollText,
  Server,
  ShieldCheck,
} from 'lucide-react';

const TABS = [
  { href: '/admin/freeradius/status', label: 'حالة الخدمة', icon: Server },
  { href: '/admin/freeradius/radtest', label: 'اختبار المصادقة', icon: ShieldCheck },
  { href: '/admin/freeradius/auth-log', label: 'سجل المصادقة', icon: ScrollText },
  { href: '/admin/freeradius/logs', label: 'السجلات المباشرة', icon: Activity },
  { href: '/admin/freeradius/radcheck', label: 'جدول RadCheck', icon: Database },
  { href: '/admin/freeradius/config', label: 'ملفات الإعدادات', icon: FileCode2 },
  { href: '/admin/freeradius/backup', label: 'النسخ الاحتياطي', icon: Archive },
] as const;

export default function FreeRadiusNavTabs() {
  const pathname = usePathname();

  return (
    <nav
      dir="rtl"
      aria-label="التنقل بين أدوات FreeRADIUS"
      className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card p-1.5 shadow-sm"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname?.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
              active
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
