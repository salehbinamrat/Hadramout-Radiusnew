'use client';

import { useMemo, useState } from 'react';
import VoucherVisualEditor from '@/components/hotspot/VoucherVisualEditor';
import { useAdminPermissions } from '../../admin-context';
import { showSuccess, showError, showConfirm } from '@/lib/sweetalert';
import {
  Router as RouterIcon,
  Image as ImageIcon,
  Copy,
  Edit2,
  Trash2,
  RefreshCw,
  CheckCircle2,
  Layers,
  Sparkles,
} from 'lucide-react';
import { apiAdmin, ApiError } from '@/lib/api';
import { useApiQuery, useQueryClient, buildQueryKey } from '@/lib/api/hooks';
import {
  SimpleModal,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalBody,
  ModalFooter,
  ModalInput,
  ModalLabel,
  ModalButton,
} from '@/components/cyberpunk';

interface RouterOption {
  id: string;
  name: string;
  shortname?: string | null;
  ipAddress?: string | null;
}

interface VoucherTemplate {
  id: string;
  name: string;
  routerId?: string | null;
  router?: { id: string; name: string } | null;
  htmlTemplate: string;
  visualConfig?: unknown;
  backgroundImage?: string | null;
  isDefault: boolean;
  isActive: boolean;
  profiles?: Array<{ id: string; name: string }>;
  createdAt: string;
  updatedAt?: string;
}

export default function VoucherTemplatesPage() {
  const { hasPermission } = useAdminPermissions();
  const canManage = hasPermission('hotspot.manage');
  const canDelete = hasPermission('vouchers.delete');

  const queryClient = useQueryClient();
  const [selectedRouterId, setSelectedRouterId] = useState<string>('all');
  const [editorTemplateId, setEditorTemplateId] = useState<string | null>(null);

  // Copy-to-router modal state
  const [copySource, setCopySource] = useState<VoucherTemplate | null>(null);
  const [copyTargetRouterId, setCopyTargetRouterId] = useState<string>('');
  const [copyName, setCopyName] = useState<string>('');
  const [copyBusy, setCopyBusy] = useState(false);

  const routersQuery = useApiQuery<RouterOption[]>({
    queryKey: ['admin', 'network', 'routers', 'template-tabs'],
    url: '/api/network/routers',
    transform: (raw) => {
      if (Array.isArray(raw)) return raw;
      const obj = raw as { routers?: RouterOption[]; data?: RouterOption[] } | null;
      return Array.isArray(obj?.routers) ? obj.routers : Array.isArray(obj?.data) ? obj.data : [];
    },
  });

  const routers = useMemo(() => routersQuery.data ?? [], [routersQuery.data]);

  const templatesUrl =
    selectedRouterId === 'all'
      ? '/api/voucher-templates'
      : `/api/voucher-templates?routerId=${encodeURIComponent(selectedRouterId)}`;

  const templatesQuery = useApiQuery<VoucherTemplate[]>({
    queryKey: buildQueryKey('voucher-templates', { routerId: selectedRouterId }),
    url: templatesUrl,
    transform: (raw) => (Array.isArray(raw) ? raw : []),
  });

  const templates = templatesQuery.data ?? [];
  const loading = templatesQuery.isLoading;

  const selectedRouterName = useMemo(() => {
    if (selectedRouterId === 'all') return 'كل الراوترات';
    if (selectedRouterId === 'global') return 'قالب عام (احتياطي)';
    return routers.find((r) => r.id === selectedRouterId)?.name ?? 'راوتر محدد';
  }, [selectedRouterId, routers]);

  const invalidateTemplates = () => {
    void queryClient.invalidateQueries({ queryKey: ['voucher-templates'] });
    void templatesQuery.refetch();
  };

  const handleOpenCopyModal = (tpl: VoucherTemplate) => {
    const defaultTarget = routers.find((r) => r.id !== tpl.routerId)?.id ?? '';
    setCopySource(tpl);
    setCopyTargetRouterId(defaultTarget);
    setCopyName(`${tpl.name} — نسخة`);
  };

  const handleConfirmCopyToRouter = async () => {
    if (!copySource || !copyTargetRouterId) {
      await showError('يرجى اختيار الراوتر المستهدف أولاً');
      return;
    }
    setCopyBusy(true);
    try {
      const targetRouter = routers.find((r) => r.id === copyTargetRouterId);
      await apiAdmin('/api/voucher-templates', {
        method: 'POST',
        body: JSON.stringify({
          name: copyName.trim() || `${copySource.name} (${targetRouter?.name ?? 'راوتر'})`,
          routerId: copyTargetRouterId,
          htmlTemplate: copySource.htmlTemplate,
          visualConfig: copySource.visualConfig ?? undefined,
          backgroundImage: copySource.backgroundImage ?? null,
          isDefault: false,
          profileIds: [],
        }),
      });
      setCopySource(null);
      invalidateTemplates();
      setSelectedRouterId(copyTargetRouterId);
      await showSuccess(
        `تم نسخ القالب وأماكن الحقول إلى "${targetRouter?.name ?? 'الراوتر'}" بنجاح. يمكنك الآن تغيير صورة الخلفية أو ربط الباقات.`,
      );
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'تعذر نسخ القالب إلى الراوتر المستهدف';
      await showError(msg);
    } finally {
      setCopyBusy(false);
    }
  };

  const handleDelete = async (tpl: VoucherTemplate) => {
    const confirmed = await showConfirm(
      `هل أنت متأكد من حذف القالب "${tpl.name}"؟`,
      'حذف القالب',
    );
    if (!confirmed) return;

    try {
      await apiAdmin(`/api/voucher-templates/${tpl.id}`, { method: 'DELETE' });
      invalidateTemplates();
      await showSuccess('تم حذف القالب بنجاح');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const forceConfirmed = await showConfirm(
          `${err.message || 'هذا القالب مرتبط بباقات.'}\nهل تريد فك الارتباط وحذفه نهائياً؟`,
          'تأكيد حذف قالب مرتبط',
        );
        if (!forceConfirmed) return;
        try {
          await apiAdmin(`/api/voucher-templates/${tpl.id}?force=true`, { method: 'DELETE' });
          invalidateTemplates();
          await showSuccess('تم حذف القالب بنجاح');
        } catch (forceErr) {
          await showError(forceErr instanceof ApiError ? forceErr.message : 'تعذر حذف القالب');
        }
        return;
      }
      await showError(err instanceof ApiError ? err.message : 'تعذر حذف القالب');
    }
  };

  const editorRouterIdProp =
    selectedRouterId === 'all' || selectedRouterId === 'global' ? null : selectedRouterId;

  return (
    <div dir="rtl" className="mx-auto max-w-7xl space-y-5 p-3 sm:p-5">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <ImageIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-foreground sm:text-xl">
                مصمم قوالب الكروت بالصورة
              </h1>
              <p className="text-xs text-muted-foreground sm:text-sm">
                اختر الراوتر، ارفع صورة الكرت، واسحب اسم المستخدم وكلمة المرور والباقة بالماوس أو الإصبع — بدون أي أكواد.
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={invalidateTemplates}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-background px-3.5 py-2 text-xs font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          تحديث القوالب
        </button>
      </div>

      {/* Per-Router Tabs */}
      <div className="rounded-2xl border border-border bg-card p-3 shadow-sm">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <RouterIcon className="h-4 w-4 text-primary" />
          <span>تخصيص القوالب حسب الراوتر (كل راوتر له صوره وباقاته المستقلة):</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSelectedRouterId('all')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              selectedRouterId === 'all'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'border border-border bg-background text-foreground hover:bg-muted'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            الكل
          </button>

          <button
            type="button"
            onClick={() => setSelectedRouterId('global')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              selectedRouterId === 'global'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'border border-border bg-background text-foreground hover:bg-muted'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            قالب عام (احتياطي)
          </button>

          {routers.map((router) => (
            <button
              key={router.id}
              type="button"
              onClick={() => setSelectedRouterId(router.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                selectedRouterId === router.id
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'border border-border bg-background text-foreground hover:bg-muted'
              }`}
            >
              <RouterIcon className="h-3.5 w-3.5" />
              {router.name}
            </button>
          ))}
        </div>
      </div>

      {/* Visual Drag-and-Drop Designer (No Code) */}
      <VoucherVisualEditor
        defaultOpen={true}
        selectedRouterId={editorRouterIdProp}
        selectedRouterName={selectedRouterName}
        onTemplatesChanged={invalidateTemplates}
        externalTemplateId={editorTemplateId}
        onExternalTemplateHandled={() => setEditorTemplateId(null)}
      />

      {/* Saved Visual Templates Gallery */}
      <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground">
              القوالب المحفوظة — {selectedRouterName}
            </h2>
            <p className="text-xs text-muted-foreground">
              عند الطباعة يختار النظام تلقائياً: قالب (الراوتر + الباقة) ← الافتراضي للراوتر ← قالب الباقة العام ← الافتراضي للنظام.
            </p>
          </div>
          <span className="rounded-full bg-muted px-3 py-1 text-xs font-semibold text-foreground">
            {templates.length} قالب
          </span>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-44 animate-pulse rounded-xl border border-border bg-muted/40" />
            ))}
          </div>
        ) : templates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center">
            <ImageIcon className="mx-auto mb-2 h-8 w-8 text-muted-foreground/60" />
            <p className="text-sm font-medium text-foreground">
              لا توجد قوالب محفوظة ضمن «{selectedRouterName}» بعد
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              ارفع صورة الكرت في المصمم أعلاه واسحب الحقول ثم اضغط «حفظ القالب».
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex flex-col justify-between overflow-hidden rounded-xl border border-border bg-background shadow-sm transition hover:border-primary/40"
              >
                {/* Preview Thumbnail */}
                <div className="relative flex h-32 items-center justify-center bg-muted/40 p-2">
                  {tpl.backgroundImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={tpl.backgroundImage}
                      alt={tpl.name}
                      className="max-h-full max-w-full rounded-lg object-contain shadow-xs"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-muted-foreground">
                      <ImageIcon className="h-6 w-6 opacity-50" />
                      <span className="text-[11px]">بدون صورة خلفية</span>
                    </div>
                  )}

                  <div className="absolute right-2 top-2 flex flex-wrap gap-1">
                    <span className="rounded-md bg-background/90 px-2 py-0.5 text-[10px] font-semibold text-foreground shadow-xs">
                      {tpl.router?.name ?? 'قالب عام'}
                    </span>
                    {tpl.isDefault && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                        <CheckCircle2 className="h-3 w-3" />
                        افتراضي
                      </span>
                    )}
                  </div>
                </div>

                {/* Details */}
                <div className="space-y-2 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate text-sm font-bold text-foreground">{tpl.name}</h3>
                  </div>

                  {/* Linked Profiles */}
                  <div className="flex flex-wrap gap-1">
                    {tpl.profiles && tpl.profiles.length > 0 ? (
                      tpl.profiles.map((p) => (
                        <span
                          key={p.id}
                          className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                        >
                          {p.name}
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] text-muted-foreground">
                        غير مربوط بباقة محددة
                      </span>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedRouterId(tpl.routerId ?? 'global');
                          setEditorTemplateId(tpl.id);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/20"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        تعديل بالصورة
                      </button>
                    )}

                    {canManage && routers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleOpenCopyModal(tpl)}
                        title="نسخ أماكن الحقول لراوتر آخر"
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        نسخ لراوتر
                      </button>
                    )}

                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(tpl)}
                        title="حذف القالب"
                        className="inline-flex items-center justify-center rounded-lg border border-destructive/30 bg-destructive/10 p-1.5 text-destructive transition hover:bg-destructive/20"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Copy-to-Router Modal */}
      <SimpleModal isOpen={Boolean(copySource)} onClose={() => setCopySource(null)} size="md">
        <ModalHeader>
          <ModalTitle>نسخ أماكن الحقول لراوتر آخر</ModalTitle>
          <ModalDescription>
            سيتم نسخ تصميم القالب «{copySource?.name}» بنفس إحداثيات اسم المستخدم وكلمة المرور إلى الراوتر المختار دون التأثير على القالب الأصلي.
          </ModalDescription>
        </ModalHeader>
        <ModalBody className="space-y-4">
          <div className="space-y-1.5">
            <ModalLabel>الراوتر المستهدف</ModalLabel>
            <select
              value={copyTargetRouterId}
              onChange={(e) => setCopyTargetRouterId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">اختر الراوتر...</option>
              {routers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <ModalLabel>اسم القالب الجديد</ModalLabel>
            <ModalInput
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
              placeholder="مثال: قالب 100 ريال — راوتر غيل بن يمين"
            />
          </div>
        </ModalBody>
        <ModalFooter>
          <ModalButton variant="secondary" onClick={() => setCopySource(null)} disabled={copyBusy}>
            إلغاء
          </ModalButton>
          <ModalButton
            variant="primary"
            onClick={() => void handleConfirmCopyToRouter()}
            disabled={copyBusy || !copyTargetRouterId}
          >
            {copyBusy ? 'جاري النسخ...' : 'نسخ القالب الآن'}
          </ModalButton>
        </ModalFooter>
      </SimpleModal>
    </div>
  );
}
