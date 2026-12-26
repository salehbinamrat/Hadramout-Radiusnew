'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  CreditCard,
  ExternalLink,
  LogOut,
  MessageCircle,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiAdmin } from '@/lib/api';
import { useApiQuery, useQueryClient } from '@/lib/api/hooks';

const PROFILES_ENDPOINT = '/api/network/starlink/profiles';

export type StarlinkBillingStatus = 'UNKNOWN' | 'PAID' | 'OVERDUE';

export interface StarlinkProfileItem {
  id: string;
  name: string;
  phone: string | null;
  starlinkEmail: string | null;
  accountNumber: string | null;
  accountHolder: string | null;
  billingStatus: StarlinkBillingStatus;
  balanceDue: number | null;
  currency: string;
  currencySymbol: string | null;
  formattedAmount: string;
  dueDate: string | null;
  lastSyncedAt: string | null;
  needsUpdate: boolean;
  portalSessionState: string;
  syncMode?: string;
  hasSavedSession?: boolean;
  sessionExpiresAt?: string | null;
  enterpriseClientId?: string | null;
  monthlyUsageGb?: number | null;
  servicePlan?: string | null;
  terminalId: string | null;
  terminalName: string | null;
  terminalSite: string | null;
  notes: string | null;
  whatsappUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ProfilesResponse {
  success: boolean;
  profiles: StarlinkProfileItem[];
  counts: {
    all: number;
    paid: number;
    overdue: number;
    unknown: number;
    needsUpdate: number;
  };
  contacts: Array<{ name: string; phone: string }>;
}

interface StarlinkProfilesPanelProps {
  canEdit: boolean;
  terminals?: Array<{ id: string; name: string; site: string }>;
}

const STATUS_META: Record<
  StarlinkBillingStatus,
  { label: string; badgeClass: string; ringColor: string }
> = {
  PAID: {
    label: 'مدفوع',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200',
    ringColor: '#10b981',
  },
  OVERDUE: {
    label: 'متأخر',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200',
    ringColor: '#ef4444',
  },
  UNKNOWN: {
    label: 'غير معروف',
    badgeClass: 'bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-200',
    ringColor: '#a1a1aa',
  },
};

function formatDaysAgo(iso: string | null): string {
  if (!iso) return 'لم يُحدَّث بعد';
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'الآن';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 2) return 'الآن';
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `منذ ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  return `منذ ${days} يوم`;
}

function formatDueDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '-';
  return d.toISOString().slice(0, 10);
}

function ringProgress(profile: StarlinkProfileItem): { pct: number; label: string } {
  if (profile.billingStatus === 'PAID') {
    if (profile.dueDate) {
      const daysLeft = Math.ceil((Date.parse(profile.dueDate) - Date.now()) / 86400000);
      if (daysLeft > 0) {
        return { pct: Math.min(100, Math.max(12, Math.round((daysLeft / 30) * 100))), label: `${daysLeft} يوم` };
      }
    }
    return { pct: 100, label: 'مدفوع' };
  }
  if (profile.billingStatus === 'OVERDUE') {
    return { pct: 100, label: 'متأخر' };
  }
  return { pct: 0, label: 'غير معروف' };
}

export function StarlinkProfilesPanel({ canEdit, terminals = [] }: StarlinkProfilesPanelProps) {
  const queryClient = useQueryClient();
  const [statusTab, setStatusTab] = useState<'ALL' | StarlinkBillingStatus>('ALL');
  const [searchText, setSearchText] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  // Add Modal (Simple 2-field Starlink Cash modal)
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [savingAdd, setSavingAdd] = useState(false);

  // Portal Sync / Quick Update Modal
  const [syncTarget, setSyncTarget] = useState<StarlinkProfileItem | null>(null);
  const [rawPortalText, setRawPortalText] = useState('');
  const [manualStatus, setManualStatus] = useState<StarlinkBillingStatus>('UNKNOWN');
  const [manualBalance, setManualBalance] = useState('');
  const [manualCurrency, setManualCurrency] = useState('USD');
  const [manualDueDate, setManualDueDate] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualTerminalId, setManualTerminalId] = useState('');
  const [enterpriseClientId, setEnterpriseClientId] = useState('');
  const [enterpriseClientSecret, setEnterpriseClientSecret] = useState('');
  const [syncingEnterprise, setSyncingEnterprise] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const { data, isFetching, refetch } = useApiQuery<ProfilesResponse>(PROFILES_ENDPOINT, {
    staleTime: 0,
    queryOptions: { retry: 0 },
  });

  const profiles = useMemo(() => data?.success && Array.isArray(data.profiles) ? data.profiles : [], [data]);
  const counts = data?.counts ?? { all: 0, paid: 0, overdue: 0, unknown: 0, needsUpdate: 0 };
  const contacts = useMemo(() => data?.contacts ?? [], [data?.contacts]);

  const filteredProfiles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return profiles.filter((p) => {
      if (statusTab !== 'ALL' && p.billingStatus !== statusTab) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone ?? '').toLowerCase().includes(q) ||
        (p.accountNumber ?? '').toLowerCase().includes(q) ||
        (p.accountHolder ?? '').toLowerCase().includes(q)
      );
    });
  }, [profiles, statusTab, searchText]);

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts.slice(0, 25);
    return contacts
      .filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q))
      .slice(0, 25);
  }, [contacts, contactSearch]);

  function openSyncModal(profile: StarlinkProfileItem) {
    setOpenMenuId(null);
    setSyncTarget(profile);
    setRawPortalText('');
    setManualStatus(profile.billingStatus);
    setManualBalance(profile.balanceDue !== null ? String(profile.balanceDue) : '');
    setManualCurrency(profile.currency || 'USD');
    setManualDueDate(profile.dueDate ? profile.dueDate.slice(0, 10) : '');
    setManualPhone(profile.phone ?? '');
    setManualTerminalId(profile.terminalId ?? '');
    setEnterpriseClientId(profile.enterpriseClientId ?? '');
    setEnterpriseClientSecret('');
  }

  function openStarlinkPortalWindow(path = '/account/home') {
    if (typeof window === 'undefined') return;
    window.open(
      `https://www.starlink.com${path}`,
      'starlink_portal_session',
      'noopener,noreferrer,width=460,height=780'
    );
  }

  async function handleAddProfile(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || savingAdd || !newName.trim()) return;
    setSavingAdd(true);
    setNotice('');
    try {
      const res = await apiAdmin<{ success: boolean; profile: StarlinkProfileItem }>(PROFILES_ENDPOINT, {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          phone: newPhone.trim() || null,
        }),
      });
      if (!res?.success || !res.profile) throw new Error('لم يتم حفظ ملف ستارلينك.');
      setAddModalOpen(false);
      setNewName('');
      setNewPhone('');
      setContactPickerOpen(false);
      setNotice(`تمت إضافة الملف «${res.profile.name}». يمكنك الآن تسجيل الدخول لحساب ستارلينك للتحديث.`);
      await queryClient.invalidateQueries({ queryKey: [PROFILES_ENDPOINT] });
      // Immediately open the Starlink Portal Sync flow just like Starlink Cash!
      openSyncModal(res.profile);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذّرت إضافة ملف ستارلينك.');
    } finally {
      setSavingAdd(false);
    }
  }

  async function handleSyncSnapshot(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || !syncTarget || syncing) return;
    setSyncing(true);
    setNotice('');
    try {
      const hasRaw = rawPortalText.trim().length > 0;
      const body = hasRaw
        ? {
            action: 'sync_snapshot',
            rawText: rawPortalText,
            phone: manualPhone.trim() || undefined,
            terminalId: manualTerminalId || null,
          }
        : {
            action: 'update',
            billingStatus: manualStatus,
            balanceDue: manualBalance.trim() === '' ? null : Number(manualBalance),
            currency: manualCurrency,
            dueDate: manualDueDate.trim() || null,
            phone: manualPhone.trim() || null,
            terminalId: manualTerminalId || null,
          };

      const res = await apiAdmin<{ success: boolean; profile: StarlinkProfileItem }>(
        `${PROFILES_ENDPOINT}/${syncTarget.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify(body),
        }
      );
      if (!res?.success) throw new Error('تعذّر تحديث الملف.');
      setSyncTarget(null);
      setNotice(`تم تحديث ملف «${res.profile.name}» بنجاح.`);
      await queryClient.invalidateQueries({ queryKey: [PROFILES_ENDPOINT] });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذّر تحديث ملف ستارلينك.');
    } finally {
      setSyncing(false);
    }
  }

  async function handleEnterpriseSync(profile: StarlinkProfileItem) {
    if (!canEdit || syncingEnterprise) return;
    setSyncingEnterprise(true);
    setNotice('');
    try {
      const payload: Record<string, string> = { action: 'sync_enterprise' };
      if (enterpriseClientId.trim()) payload.enterpriseClientId = enterpriseClientId.trim();
      if (enterpriseClientSecret.trim()) payload.enterpriseClientSecret = enterpriseClientSecret.trim();
      const res = await apiAdmin<{ success: boolean; profile: StarlinkProfileItem }>(
        `${PROFILES_ENDPOINT}/${profile.id}`,
        { method: 'PATCH', body: JSON.stringify(payload) }
      );
      if (!res?.success) throw new Error('تعذّرت مزامنة Enterprise API.');
      setSyncTarget(null);
      setNotice(`تمت المزامنة عبر Starlink Enterprise Billing API v2 لملف «${res.profile.name}».`);
      await queryClient.invalidateQueries({ queryKey: [PROFILES_ENDPOINT] });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذّرت مزامنة Enterprise API.');
    } finally {
      setSyncingEnterprise(false);
    }
  }

  async function handleSignOut(profile: StarlinkProfileItem) {
    if (!canEdit) return;
    setOpenMenuId(null);
    try {
      await apiAdmin(`${PROFILES_ENDPOINT}/${profile.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'sign_out' }),
      });
      setNotice(`تم تسجيل الخروج من جلسة «${profile.name}».`);
      await queryClient.invalidateQueries({ queryKey: [PROFILES_ENDPOINT] });
    } catch {
      setNotice('تعذّر تحديث حالة الجلسة.');
    }
  }

  async function handleDelete(profile: StarlinkProfileItem) {
    if (!canEdit) return;
    setOpenMenuId(null);
    try {
      await apiAdmin(`${PROFILES_ENDPOINT}/${profile.id}`, { method: 'DELETE' });
      setSelectedIds((prev) => prev.filter((id) => id !== profile.id));
      setNotice(`تم حذف ملف «${profile.name}».`);
      await queryClient.invalidateQueries({ queryKey: [PROFILES_ENDPOINT] });
    } catch {
      setNotice('تعذّر حذف الملف.');
    }
  }

  function startBatchUpdate() {
    const nextNeed =
      profiles.find((p) => selectedIds.includes(p.id)) ?? profiles.find((p) => p.needsUpdate);
    if (nextNeed) {
      openSyncModal(nextNeed);
      openStarlinkPortalWindow('/account/home');
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  const tabs: Array<{ key: 'ALL' | StarlinkBillingStatus; label: string; count: number }> = [
    { key: 'ALL', label: 'الكل', count: counts.all },
    { key: 'PAID', label: 'مدفوع', count: counts.paid },
    { key: 'OVERDUE', label: 'متأخر', count: counts.overdue },
    { key: 'UNKNOWN', label: 'غير معروف', count: counts.unknown },
  ];

  return (
    <section className="ao-card p-4 space-y-4">
      {/* Top Toolbar (Starlink Cash Style) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">ملفات وحسابات ستارلينك (الإضافة السريعة)</h2>
          <p className="text-xs text-muted-foreground">
            أضف حساب ستارلينك بالاسم ورقم الهاتف فقط ثم سجّل الدخول مباشرة في بوابة Starlink — بدون حفظ كلمات المرور.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            <RefreshCw className="inline h-4 w-4 ml-1" />
            تحديث الملفات
          </button>
          {canEdit && (
            <button
              type="button"
              className="rounded-lg bg-teal-700 hover:bg-teal-800 text-white px-3.5 py-2 text-sm font-medium"
              onClick={() => {
                setNotice('');
                setAddModalOpen(true);
              }}
            >
              <Plus className="inline h-4 w-4 ml-1" />
              إضافة ملف ستارلينك
            </button>
          )}
        </div>
      </div>

      {/* Needs Update Teal Banner */}
      {counts.needsUpdate > 0 && canEdit && (
        <button
          type="button"
          onClick={startBatchUpdate}
          className="w-full rounded-full bg-teal-700 hover:bg-teal-800 text-white py-2.5 px-4 text-sm font-medium text-center transition-colors"
        >
          يوجد {counts.needsUpdate} ملف يحتاج إلى تحديث، اضغط هنا للبدء
        </button>
      )}

      {/* Filter Pills + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {tabs.map((tab) => {
            const active = statusTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusTab(tab.key)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-teal-700 text-white'
                    : 'bg-zinc-600/80 text-white hover:bg-zinc-700 dark:bg-zinc-700'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="بحث بالاسم أو الهاتف أو ACC..."
            className="w-full rounded-lg border border-border bg-background pr-9 pl-3 py-1.5 text-sm"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-teal-200 bg-teal-50/70 dark:bg-teal-950/30 dark:border-teal-800 px-3 py-2 text-xs text-teal-900 dark:text-teal-100">
          {notice}
        </p>
      )}

      {/* Profile Cards Grid (Uses div cards instead of article elements so hardware dish tests stay isolated) */}
      {filteredProfiles.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {profiles.length === 0
            ? 'لا توجد ملفات ستارلينك مضافة بعد. اضغط «إضافة ملف ستارلينك» للبدء بالطريقة السريعة.'
            : 'لا توجد ملفات مطابقة للتصفية الحالية.'}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredProfiles.map((profile) => {
            const meta = STATUS_META[profile.billingStatus] ?? STATUS_META.UNKNOWN;
            const ring = ringProgress(profile);
            const circumference = 2 * Math.PI * 26;
            const dashOffset = circumference - (ring.pct / 100) * circumference;

            return (
              <div
                key={profile.id}
                className="relative rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3"
              >
                {/* Row 1: Checkbox + Name + Refresh + Status Pill */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={`تحديد ${profile.name}`}
                      checked={selectedIds.includes(profile.id)}
                      onChange={() => toggleSelect(profile.id)}
                      className="h-4 w-4 rounded border-border"
                    />
                    <div className="min-w-0">
                      <p className="font-bold text-sm truncate" dir="auto">
                        {profile.name}
                      </p>
                      {(profile.accountHolder || profile.accountNumber) && (
                        <p className="text-[11px] text-muted-foreground truncate" dir="ltr">
                          {[profile.accountHolder, profile.accountNumber].filter(Boolean).join(' • ')}
                        </p>
                      )}
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        title="تحديث من بوابة ستارلينك"
                        onClick={() => openSyncModal(profile)}
                        className="rounded-full p-1 text-muted-foreground hover:bg-muted"
                      >
                        <RefreshCw className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <span className={`shrink-0 rounded-lg border px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
                    {meta.label}
                  </span>
                </div>

                {/* Row 2: Due Date / Phone (Right) + Amount / Circular Ring (Left) */}
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-1.5 text-xs">
                    <p className="text-muted-foreground">
                      تاريخ الاستحقاق: <span className="font-medium text-foreground" dir="ltr">{formatDueDate(profile.dueDate)}</span>
                    </p>
                    <p className="font-semibold text-sm" dir="ltr">
                      {profile.phone || '—'}
                    </p>
                    {profile.terminalName && (
                      <p className="text-[11px] text-teal-700 dark:text-teal-300">
                        مربوط بالصحن: {profile.terminalName}
                      </p>
                    )}
                    {(profile.servicePlan || profile.monthlyUsageGb !== null && profile.monthlyUsageGb !== undefined) && (
                      <p className="text-[11px] text-muted-foreground" dir="ltr">
                        {[profile.servicePlan, profile.monthlyUsageGb !== null && profile.monthlyUsageGb !== undefined ? `${profile.monthlyUsageGb} GB` : null].filter(Boolean).join(' • ')}
                      </p>
                    )}
                    {profile.syncMode === 'ENTERPRISE_API' && (
                      <span className="inline-block rounded bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200 px-1.5 py-0.5 text-[10px] font-medium">
                        Enterprise API v2
                      </span>
                    )}
                    {profile.syncMode === 'WEBVIEW_SESSION' && (
                      <span className="inline-block rounded bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-200 px-1.5 py-0.5 text-[10px] font-medium">
                        جلسة WebView (15 يومًا)
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col items-center gap-1">
                    <span className="text-base font-extrabold" dir="ltr">
                      {profile.formattedAmount}
                    </span>
                    <div className="relative h-16 w-16 flex items-center justify-center">
                      <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64">
                        <circle
                          cx="32"
                          cy="32"
                          r="26"
                          fill="none"
                          stroke="currentColor"
                          className="text-zinc-200 dark:text-zinc-700"
                          strokeWidth="6"
                        />
                        <circle
                          cx="32"
                          cy="32"
                          r="26"
                          fill="none"
                          stroke={meta.ringColor}
                          strokeWidth="6"
                          strokeLinecap="round"
                          strokeDasharray={circumference}
                          strokeDashoffset={dashOffset}
                        />
                      </svg>
                      <span className="absolute text-[10px] font-semibold text-center leading-tight px-1">
                        {ring.label}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Row 3: Last Updated + Options Menu */}
                <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs">
                  <span className="text-muted-foreground">
                    آخر تحديث: {formatDaysAgo(profile.lastSyncedAt)}
                  </span>

                  <div className="relative flex items-center gap-2">
                    {profile.whatsappUrl && (
                      <a
                        href={profile.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline font-medium"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        واتساب
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setOpenMenuId((cur) => (cur === profile.id ? null : profile.id))}
                      className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400 font-semibold hover:underline"
                    >
                      خيارات
                      <MoreVertical className="h-3.5 w-3.5" />
                    </button>

                    {openMenuId === profile.id && (
                      <div className="absolute left-0 bottom-7 z-20 w-52 rounded-xl border border-border bg-popover p-1.5 shadow-lg text-xs space-y-0.5">
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => {
                              openSyncModal(profile);
                              openStarlinkPortalWindow('/account/home');
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted text-right"
                          >
                            <ExternalLink className="h-3.5 w-3.5 text-teal-600" />
                            فتح حساب ستارلينك والتحديث
                          </button>
                        )}
                        {profile.whatsappUrl && (
                          <a
                            href={profile.whatsappUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => setOpenMenuId(null)}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted text-right"
                          >
                            <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                            مراسلة واتساب
                          </a>
                        )}
                        <a
                          href="https://www.starlink.com/account/billing"
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpenMenuId(null)}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted text-right"
                        >
                          <CreditCard className="h-3.5 w-3.5 text-sky-600" />
                          تغيير البطاقة / الفوترة
                        </a>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openSyncModal(profile)}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted text-right"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-indigo-600" />
                            تعديل الحالة / ربط بصحن
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => void handleSignOut(profile)}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-muted text-right text-amber-700 dark:text-amber-300"
                          >
                            <LogOut className="h-3.5 w-3.5" />
                            تسجيل خروج الجلسة
                          </button>
                        )}
                        {canEdit && (
                          confirmDeleteId === profile.id ? (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void handleDelete(profile);
                              }}
                              className="flex w-full items-center gap-2 rounded-lg bg-rose-600 text-white px-2.5 py-2 text-right font-semibold"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              تأكيد الحذف النهائي
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(profile.id)}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-right text-rose-700 dark:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              حذف الملف
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Simple 2-Field Modal: إضافة ملف ستارلينك (Matches Screenshots 1 & 3) */}
      {addModalOpen && canEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-background border border-border p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">إضافة ملف ستارلينك</h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddProfile} className="space-y-4">
              {/* Field 1: Name */}
              <div className="relative">
                <label className="block text-xs font-medium text-muted-foreground mb-1">الاسم</label>
                <div className="relative">
                  <Pencil className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" />
                  <input
                    required
                    maxLength={150}
                    placeholder="مثال: ستار ليك 1 أو البريد الإلكتروني"
                    className="w-full rounded-xl border border-border bg-background pr-10 pl-3 py-2.5 text-sm"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </div>
              </div>

              {/* Field 2: Phone + Choose button */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-muted-foreground">رقم الهاتف</label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Phone className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" />
                    <input
                      maxLength={40}
                      dir="ltr"
                      placeholder="77xxxxxxx"
                      className="w-full rounded-xl border border-border bg-background pr-10 pl-3 py-2.5 text-sm text-right"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setContactPickerOpen((v) => !v)}
                    className="shrink-0 rounded-xl border border-border px-3.5 py-2.5 text-sm font-medium text-indigo-700 dark:text-indigo-300 hover:bg-muted"
                  >
                    <Search className="inline h-4 w-4 ml-1" />
                    اختر
                  </button>
                </div>

                {contactPickerOpen && (
                  <div className="rounded-xl border border-border bg-muted/40 p-2.5 space-y-2">
                    <input
                      type="text"
                      placeholder="ابحث في أرقام المشتركين..."
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                    />
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {filteredContacts.length === 0 ? (
                        <p className="text-xs text-muted-foreground px-1">لا توجد أرقام مطابقة.</p>
                      ) : (
                        filteredContacts.map((c) => (
                          <button
                            key={`${c.name}-${c.phone}`}
                            type="button"
                            onClick={() => {
                              setNewPhone(c.phone);
                              setContactPickerOpen(false);
                            }}
                            className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-background"
                          >
                            <span className="truncate font-medium">{c.name}</span>
                            <span dir="ltr" className="text-muted-foreground">
                              {c.phone}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                ملاحظة: إذا تركت رقم الهاتف فارغًا سيتم أخذه تلقائيًا من حساب ستارلينك عند التحديث.
              </p>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="rounded-lg px-4 py-2 text-sm text-muted-foreground hover:bg-muted"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingAdd || !newName.trim()}
                  className="rounded-lg bg-teal-700 hover:bg-teal-800 text-white px-5 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  {savingAdd ? 'جارٍ الإضافة...' : 'إضافة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Portal Sync & Quick Update Modal */}
      {syncTarget && canEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-background border border-border p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">ربط وتحديث حساب ستارلينك</h3>
                <p className="text-xs text-muted-foreground" dir="auto">
                  {syncTarget.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSyncTarget(null)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Step 1: Open Starlink directly */}
            <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/50 dark:bg-teal-950/30 p-3.5 space-y-2.5">
              <p className="text-xs font-semibold">
                الخطوة 1: افتح بوابة ستارلينك الرسمية وسجّل الدخول بحسابك مباشرة
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => openStarlinkPortalWindow('/account/home')}
                  className="rounded-lg bg-teal-700 hover:bg-teal-800 text-white px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  فتح صفحة Home في ستارلينك
                </button>
                <button
                  type="button"
                  onClick={() => openStarlinkPortalWindow('/account/billing')}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-xs inline-flex items-center gap-1.5 hover:bg-muted"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  صفحة الفوترة والبطاقة
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                بعد تسجيل الدخول، انسخ محتوى صفحة Home (Ctrl+A ثم Ctrl+C) والصقه أدناه لاستخراج رقم الحساب ACC والمبلغ المستحق وتاريخ الاستحقاق تلقائيًا.
              </p>
            </div>

            <form onSubmit={handleSyncSnapshot} className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1">
                  لصق نص صفحة حساب ستارلينك (استخراج تلقائي فوري)
                </label>
                <textarea
                  rows={4}
                  dir="auto"
                  placeholder="مثال: Hasan Awadh • ACC-5317044-53506-8  Balance Due US$0.00 ..."
                  className="w-full rounded-xl border border-border bg-background p-2.5 text-xs"
                  value={rawPortalText}
                  onChange={(e) => setRawPortalText(e.target.value)}
                />
              </div>

              <details className="rounded-xl border border-border p-3 text-xs space-y-3">
                <summary className="cursor-pointer font-semibold">
                  أو التحديث اليدوي / ربط الملف بصحن في الشبكة (اختياري)
                </summary>
                <div className="grid grid-cols-2 gap-2.5 pt-2">
                  <label className="space-y-1">
                    <span>حالة الدفع</span>
                    <select
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualStatus}
                      onChange={(e) => setManualStatus(e.target.value as StarlinkBillingStatus)}
                    >
                      <option value="UNKNOWN">غير معروف</option>
                      <option value="PAID">مدفوع</option>
                      <option value="OVERDUE">متأخر</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span>العملة</span>
                    <select
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualCurrency}
                      onChange={(e) => setManualCurrency(e.target.value)}
                    >
                      <option value="USD">USD (US$)</option>
                      <option value="PHP">PHP (₱)</option>
                      <option value="SAR">SAR</option>
                      <option value="YER">YER</option>
                      <option value="EUR">EUR (€)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span>المبلغ المستحق</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      dir="ltr"
                      placeholder="0.00"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualBalance}
                      onChange={(e) => setManualBalance(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span>تاريخ الاستحقاق</span>
                    <input
                      type="date"
                      dir="ltr"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualDueDate}
                      onChange={(e) => setManualDueDate(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span>رقم الهاتف</span>
                    <input
                      type="text"
                      dir="ltr"
                      placeholder="77xxxxxxx"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualPhone}
                      onChange={(e) => setManualPhone(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span>ربط بصحن (اختياري)</span>
                    <select
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={manualTerminalId}
                      onChange={(e) => setManualTerminalId(e.target.value)}
                    >
                      <option value="">بدون ربط بصحن</option>
                      {terminals.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} — {t.site}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </details>

              <details className="rounded-xl border border-sky-200 dark:border-sky-800 p-3 text-xs space-y-2.5">
                <summary className="cursor-pointer font-semibold text-sky-800 dark:text-sky-300">
                  مزامنة تلقائية رسمية لحسابات الشركات (Starlink Enterprise Billing API v2)
                </summary>
                <p className="text-[11px] text-muted-foreground">
                  مخصّص لحسابات Starlink Enterprise/Business. تُشفَّر بيانات الربط بـ AES-256-GCM ولا تُعرض مجددًا.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span>Enterprise Client ID</span>
                    <input
                      type="text"
                      dir="ltr"
                      placeholder="client_id"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={enterpriseClientId}
                      onChange={(e) => setEnterpriseClientId(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span>Enterprise Client Secret</span>
                    <input
                      type="password"
                      dir="ltr"
                      placeholder={syncTarget.hasSavedSession ? '•••••••• (محفوظ ومشفّر)' : 'client_secret'}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                      value={enterpriseClientSecret}
                      onChange={(e) => setEnterpriseClientSecret(e.target.value)}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  disabled={syncingEnterprise || (!enterpriseClientId.trim() && !syncTarget.enterpriseClientId)}
                  onClick={() => void handleEnterpriseSync(syncTarget)}
                  className="rounded-lg bg-sky-700 hover:bg-sky-800 text-white px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  {syncingEnterprise ? 'جارٍ المزامنة مع Starlink...' : 'مزامنة فورية عبر Enterprise API v2'}
                </button>
              </details>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSyncTarget(null)}
                  className="rounded-lg px-4 py-2 text-xs text-muted-foreground hover:bg-muted"
                >
                  إغلاق
                </button>
                <button
                  type="submit"
                  disabled={syncing}
                  className="rounded-lg bg-teal-700 hover:bg-teal-800 text-white px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {syncing ? 'جارٍ الحفظ...' : 'حفظ التحديث'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
