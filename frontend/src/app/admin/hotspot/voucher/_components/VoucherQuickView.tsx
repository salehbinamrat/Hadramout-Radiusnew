'use client';

import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  PauseCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Ticket,
  Users,
  Wallet,
} from 'lucide-react';
import { VoucherAccess, type AccessCard } from './VoucherAccess';

export interface QuickVoucherRow extends AccessCard {
  id: string;
  code: string;
  batchCode: string | null;
  status: 'WAITING' | 'ACTIVE' | 'EXPIRED' | 'SOLD';
  profile: {
    name: string;
    sellingPrice: number | null;
    validityValue: number;
    validityUnit: string;
    usageQuota: number | null;
    usageDuration: number | null;
  };
  router?: { id: string; name: string; shortname: string } | null;
  agent?: { id: string; name: string; phone: string } | null;
}

export interface QuickVoucherStats {
  total: number;
  waiting: number;
  active: number;
  expired: number;
  sold: number;
  totalValue: number;
}

interface QuickVoucherViewProps {
  vouchers: QuickVoucherRow[];
  stats: QuickVoucherStats;
  profiles: Array<{ id: string; name: string }>;
  routers: Array<{ id: string; name: string }>;
  loading: boolean;
  canIssue: boolean;
  canManage: boolean;
  searchQuery: string;
  filterStatus: string;
  filterProfile: string;
  filterRouter: string;
  currentPage: number;
  totalPages: number;
  total: number;
  onSearchChange: (val: string) => void;
  onStatusChange: (val: string) => void;
  onProfileChange: (val: string) => void;
  onRouterChange: (val: string) => void;
  onPageChange: (page: number) => void;
  onOpenGenerate: () => void;
  onPrintBatch: () => void;
  onPrintSingle: (v: QuickVoucherRow) => void;
  onExportExcel: () => void;
  onRefresh: () => void;
  onSwitchAdvanced: () => void;
}

const STATUS_PILLS = [
  { key: '', label: 'الكل' },
  { key: 'WAITING', label: 'متاح' },
  { key: 'ACTIVE', label: 'نشط' },
  { key: 'DISABLED', label: 'موقوف' },
  { key: 'EXPIRED', label: 'منتهي' },
];

const btnBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 12px',
  borderRadius: '10px',
  fontSize: '12px',
  fontWeight: 600,
  border: '1px solid #e2e8f0',
  background: '#ffffff',
  color: '#1e293b',
  cursor: 'pointer',
};

const btnBlue: React.CSSProperties = {
  ...btnBase,
  background: '#2563eb',
  borderColor: '#2563eb',
  color: '#ffffff',
};

function statusBadge(v: QuickVoucherRow): { label: string; bg: string; fg: string } {
  if (v.pausedAt) return { label: 'موقوف', bg: '#fef3c7', fg: '#92400e' };
  switch (v.status) {
    case 'WAITING':
      return { label: 'متاح', bg: '#ecfdf5', fg: '#047857' };
    case 'ACTIVE':
      return { label: 'نشط', bg: '#eff6ff', fg: '#1d4ed8' };
    case 'EXPIRED':
      return { label: 'منتهي', bg: '#f1f5f9', fg: '#475569' };
    case 'SOLD':
      return { label: 'مباع', bg: '#f5f3ff', fg: '#6d28d9' };
  }
}

export function VoucherQuickView(props: QuickVoucherViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyCode(v: QuickVoucherRow) {
    try {
      await navigator.clipboard.writeText(v.code);
      setCopiedId(v.id);
      setTimeout(() => setCopiedId((cur) => (cur === v.id ? null : cur)), 1500);
    } catch {
      // Clipboard blocked in non-HTTPS context
    }
  }

  return (
    <section
      dir="rtl"
      style={{
        display: 'grid',
        gap: '16px',
        padding: '18px',
        borderRadius: '18px',
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
      }}
    >
      {/* Top Bar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '12px',
              background: '#ecfdf5',
              color: '#059669',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ticket size={22} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
              إدارة الكروت السريعة
            </h1>
            <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#64748b' }}>
              توليد، بحث فوري، طباعة، وإيقاف/استئناف الكروت من شاشة واحدة
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {props.canIssue && (
            <button type="button" style={btnBlue} onClick={props.onOpenGenerate}>
              <Plus size={14} />
              توليد دفعة كروت
            </button>
          )}
          <button type="button" style={btnBase} onClick={props.onPrintBatch}>
            <Printer size={14} />
            طباعة الدفعة
          </button>
          <button type="button" style={btnBase} onClick={props.onExportExcel}>
            <Download size={14} />
            تصدير Excel
          </button>
          <button type="button" style={btnBase} disabled={props.loading} onClick={props.onRefresh}>
            <RefreshCw size={14} />
            تحديث
          </button>
          <button type="button" style={btnBase} onClick={props.onSwitchAdvanced}>
            <SlidersHorizontal size={14} />
            الأدوات المتقدمة
          </button>
        </div>
      </div>

      {/* 4 Live KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b' }}>المتاح للبيع</div>
            <div style={{ fontSize: '22px', fontWeight: 800, color: '#059669' }}>
              {props.stats.waiting.toLocaleString('en-US')}
            </div>
          </div>
          <Ticket size={22} style={{ color: '#10b981' }} />
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b' }}>نشط الآن</div>
            <div style={{ fontSize: '22px', fontWeight: 800, color: '#2563eb' }}>
              {props.stats.active.toLocaleString('en-US')}
            </div>
          </div>
          <Users size={22} style={{ color: '#3b82f6' }} />
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b' }}>منتهي الصلاحية</div>
            <div style={{ fontSize: '22px', fontWeight: 800, color: '#d97706' }}>
              {props.stats.expired.toLocaleString('en-US')}
            </div>
          </div>
          <PauseCircle size={22} style={{ color: '#f59e0b' }} />
        </div>

        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '12px', color: '#64748b' }}>إجمالي القيمة</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: '#0f172a' }}>
              {props.stats.totalValue.toLocaleString('en-US')} ر.ي
            </div>
          </div>
          <Wallet size={22} style={{ color: '#64748b' }} />
        </div>
      </div>

      {/* Search + Status Pills + Dropdowns */}
      <div
        style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '12px',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '10px',
          alignItems: 'center',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={15} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            type="text"
            placeholder="ابحث برقم الكرت أو الدفعة أو الوكيل..."
            value={props.searchQuery}
            onChange={(e) => props.onSearchChange(e.target.value)}
            style={{
              width: '100%',
              padding: '8px 34px 8px 10px',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              fontSize: '13px',
              background: '#ffffff',
              color: '#0f172a',
            }}
          />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {STATUS_PILLS.map((pill) => {
            const active = props.filterStatus === pill.key;
            return (
              <button
                key={pill.key || 'all'}
                type="button"
                onClick={() => props.onStatusChange(pill.key)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '999px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: active ? '1px solid #2563eb' : '1px solid #e2e8f0',
                  background: active ? '#eff6ff' : '#f8fafc',
                  color: active ? '#1d4ed8' : '#475569',
                }}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <select
          value={props.filterProfile}
          onChange={(e) => props.onProfileChange(e.target.value)}
          style={{ padding: '7px 10px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '12px', background: '#ffffff' }}
        >
          <option value="">كل الباقات</option>
          {props.profiles.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>

        <select
          value={props.filterRouter}
          onChange={(e) => props.onRouterChange(e.target.value)}
          style={{ padding: '7px 10px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '12px', background: '#ffffff' }}
        >
          <option value="">كل الراوترات</option>
          {props.routers.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      </div>

      {/* Clean Modern Voucher Table */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'right' }}>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>رقم الكرت</th>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>الباقة</th>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>الوكيل / الراوتر</th>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>الحالة</th>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>إيقاف / تعليق</th>
              <th style={{ padding: '11px 14px', fontWeight: 700 }}>الإجراءات</th>
            </tr>
          </thead>
          <tbody>
            {props.loading ? (
              <tr>
                <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                  جارٍ تحميل الكروت...
                </td>
              </tr>
            ) : props.vouchers.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                  لا توجد كروت مطابقة للبحث الحالي.
                </td>
              </tr>
            ) : (
              props.vouchers.map((v) => {
                const st = statusBadge(v);
                return (
                  <tr key={v.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px 14px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <code dir="ltr" style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a' }}>
                          {v.code}
                        </code>
                        <button
                          type="button"
                          title="نسخ رقم الكرت"
                          onClick={() => void copyCode(v)}
                          style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: '2px' }}
                        >
                          {copiedId === v.id ? <Check size={13} style={{ color: '#059669' }} /> : <Copy size={13} />}
                        </button>
                      </div>
                      {v.batchCode && (
                        <div style={{ fontSize: '11px', color: '#94a3b8' }} dir="ltr">
                          {v.batchCode}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <div style={{ fontWeight: 600, color: '#0f172a' }}>{v.profile.name}</div>
                      {v.profile.sellingPrice != null && (
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          {v.profile.sellingPrice.toLocaleString('en-US')} ر.ي
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '10px 14px', color: '#334155', fontSize: '12px' }}>
                      <div>{v.agent?.name ?? '—'}</div>
                      <div style={{ fontSize: '11px', color: '#94a3b8' }}>{v.router?.name ?? 'عام'}</div>
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <span
                        style={{
                          padding: '3px 10px',
                          borderRadius: '999px',
                          fontSize: '12px',
                          fontWeight: 700,
                          background: st.bg,
                          color: st.fg,
                        }}
                      >
                        {st.label}
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <VoucherAccess card={v} canManage={props.canManage} refresh={props.onRefresh} />
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                        {!v.pausedAt && v.status === 'WAITING' ? (
                          <button
                            type="button"
                            style={{ ...btnBase, padding: '4px 9px', fontSize: '11px' }}
                            onClick={() => props.onPrintSingle(v)}
                          >
                            <Printer size={12} />
                            طباعة
                          </button>
                        ) : (
                          <span style={{ fontSize: '12px', color: '#94a3b8' }}>—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {/* Simple Pagination Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '10px 14px',
            borderTop: '1px solid #f1f5f9',
            fontSize: '12px',
            color: '#64748b',
          }}
        >
          <span>إجمالي النتائج: {props.total.toLocaleString('en-US')} كرت</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              style={{ ...btnBase, padding: '4px 10px' }}
              disabled={props.currentPage <= 1}
              onClick={() => props.onPageChange(props.currentPage - 1)}
            >
              السابق
            </button>
            <span>
              صفحة {props.currentPage} من {Math.max(1, props.totalPages)}
            </span>
            <button
              type="button"
              style={{ ...btnBase, padding: '4px 10px' }}
              disabled={props.currentPage >= props.totalPages}
              onClick={() => props.onPageChange(props.currentPage + 1)}
            >
              التالي
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
