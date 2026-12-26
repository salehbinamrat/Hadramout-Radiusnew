'use client';

import { useEffect, useState } from 'react';
import { apiAdmin, ApiError } from '@/lib/api';
import { useToast } from '@/components/cyberpunk/CyberToast';
import {
  CalendarClock,
  Cloud,
  Send,
  ShieldCheck,
  Save,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  HardDrive,
} from 'lucide-react';

interface BackupSettingsPayload {
  enabled: boolean;
  autoLocalEnabled: boolean;
  backupScope: 'full' | 'critical';
  botToken: string;
  hasBotToken: boolean;
  chatId: string;
  backupTopicId: string;
  healthTopicId: string;
  telegramApiBase: string;
  schedule: 'daily' | '12h' | '6h' | 'weekly';
  scheduleTime: string;
  keepLastN: number;
  keepWeekly: number;
  keepMonthly: number;
  gdriveEnabled: boolean;
  gdriveFolderId: string;
  hasGdriveCredentials: boolean;
  gdriveKeepLastN: number;
  timezone?: string;
  nextScheduledRunLabel?: string;
}

export default function BackupScheduleCloudCard({ canEdit, onAfterDrill }: { canEdit: boolean; onAfterDrill?: () => void }) {
  const { addToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingTg, setTestingTg] = useState(false);
  const [testingGd, setTestingGd] = useState(false);
  const [drilling, setDrilling] = useState(false);
  const [drillResult, setDrillResult] = useState<{ success: boolean; messageAr?: string; filename?: string } | null>(null);
  const [gdriveJsonInput, setGdriveJsonInput] = useState('');

  const [form, setForm] = useState<BackupSettingsPayload>({
    enabled: false,
    autoLocalEnabled: true,
    backupScope: 'full',
    botToken: '',
    hasBotToken: false,
    chatId: '',
    backupTopicId: '',
    healthTopicId: '',
    telegramApiBase: '',
    schedule: 'daily',
    scheduleTime: '02:00',
    keepLastN: 7,
    keepWeekly: 4,
    keepMonthly: 3,
    gdriveEnabled: false,
    gdriveFolderId: '',
    hasGdriveCredentials: false,
    gdriveKeepLastN: 14,
  });

  const loadSettings = async () => {
    try {
      setLoading(true);
      const res = await apiAdmin<{ success: boolean; settings?: BackupSettingsPayload }>('/api/backup/telegram/settings');
      if (res.success && res.settings) {
        setForm(res.settings);
      }
    } catch {
      // ignore initial load error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = { ...form };
      if (gdriveJsonInput.trim()) {
        payload.gdriveServiceAccountJson = gdriveJsonInput.trim();
      }
      const res = await apiAdmin<{ success: boolean; settings?: BackupSettingsPayload; error?: string }>(
        '/api/backup/telegram/settings',
        { method: 'PUT', body: JSON.stringify(payload) },
      );
      if (res.success && res.settings) {
        setForm(res.settings);
        setGdriveJsonInput('');
        addToast({ type: 'success', title: 'تم الحفظ', description: 'تم حفظ إعدادات الجدولة والنسخ السحابي بنجاح.' });
      }
    } catch (e: unknown) {
      const msg = e instanceof ApiError ? e.message : 'تعذر حفظ إعدادات النسخ الاحتياطي.';
      addToast({ type: 'error', title: 'خطأ في الحفظ', description: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTg(true);
    try {
      const res = await apiAdmin<{ success: boolean; message?: string; error?: string }>(
        '/api/backup/telegram/test',
        {
          method: 'POST',
          body: JSON.stringify({
            botToken: form.botToken,
            chatId: form.chatId,
            backupTopicId: form.backupTopicId,
            telegramApiBase: form.telegramApiBase,
          }),
        },
      );
      addToast({
        type: res.success ? 'success' : 'error',
        title: res.success ? 'نجح اتصال تيليجرام' : 'فشل اتصال تيليجرام',
        description: res.message || res.error || '',
      });
    } catch (e: unknown) {
      addToast({ type: 'error', title: 'فشل الاختبار', description: e instanceof ApiError ? e.message : 'تعذر الاتصال بتيليجرام.' });
    } finally {
      setTestingTg(false);
    }
  };

  const handleTestGdrive = async () => {
    setTestingGd(true);
    try {
      const res = await apiAdmin<{ success: boolean; message?: string; error?: string }>(
        '/api/backup/gdrive/test',
        {
          method: 'POST',
          body: JSON.stringify({
            gdriveFolderId: form.gdriveFolderId,
            gdriveServiceAccountJson: gdriveJsonInput.trim() || undefined,
          }),
        },
      );
      addToast({
        type: res.success ? 'success' : 'error',
        title: res.success ? 'نجح اتصال Google Drive' : 'فشل اتصال Google Drive',
        description: res.message || res.error || '',
      });
    } catch (e: unknown) {
      addToast({ type: 'error', title: 'فشل الاختبار', description: e instanceof ApiError ? e.message : 'تعذر الاتصال بـ Google Drive.' });
    } finally {
      setTestingGd(false);
    }
  };

  const handleRunDrill = async () => {
    setDrilling(true);
    setDrillResult(null);
    try {
      const res = await apiAdmin<{ success: boolean; messageAr?: string; filename?: string }>(
        '/api/backup/drill',
        { method: 'POST' },
      );
      setDrillResult(res);
      addToast({
        type: res.success ? 'success' : 'error',
        title: res.success ? 'نجح فحص الاستعادة المعزول' : 'فشل فحص الاستعادة',
        description: res.messageAr || '',
      });
      onAfterDrill?.();
    } catch (e: unknown) {
      const msg = e instanceof ApiError ? e.message : 'تعذر تنفيذ فحص الاستعادة المعزول.';
      setDrillResult({ success: false, messageAr: msg });
      addToast({ type: 'error', title: 'فشل فحص الاستعادة', description: msg });
    } finally {
      setDrilling(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-xl p-5 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        جاري تحميل إعدادات الجدولة والنسخ السحابي...
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-xl p-4 sm:p-5 space-y-5" dir="rtl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-3">
        <div>
          <h2 className="text-base font-bold text-foreground flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-primary" />
            الجدولة التلقائية والنسخ السحابي (3-2-1)
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            نسخ تلقائي محلي مستقل + إرسال تلقائي لتيليجرام (بتقسيم ذكي 45MB) + رفع قابل للاستئناف إلى Google Drive + سياسة احتفاظ GFS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {form.nextScheduledRunLabel && (
            <span className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary font-medium border border-primary/20">
              الموعد القادم: {form.nextScheduledRunLabel}
            </span>
          )}
          <button
            type="button"
            disabled={!canEdit || drilling}
            onClick={handleRunDrill}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-border bg-muted/50 hover:bg-muted text-foreground disabled:opacity-50"
          >
            {drilling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />}
            فحص استعادة معزول الآن
          </button>
        </div>
      </div>

      {drillResult && (
        <div className={`rounded-lg p-3 text-xs border flex items-start gap-2 ${drillResult.success ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'bg-destructive/10 border-destructive/30 text-destructive'}`}>
          {drillResult.success ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <div>
            <p className="font-semibold">{drillResult.messageAr}</p>
            {drillResult.filename && <p className="opacity-80 mt-0.5 font-mono">{drillResult.filename}</p>}
          </div>
        </div>
      )}

      {/* Section 1: Schedule & GFS Retention */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-3.5 rounded-xl border border-border bg-muted/20 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold flex items-center gap-1.5">
              <HardDrive className="w-4 h-4 text-primary" />
              النسخ التلقائي المحلي
            </span>
            <input
              type="checkbox"
              checked={form.autoLocalEnabled}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, autoLocalEnabled: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs space-y-1">
              <span className="text-muted-foreground">التكرار</span>
              <select
                value={form.schedule}
                disabled={!canEdit}
                onChange={(e) => setForm({ ...form, schedule: e.target.value as BackupSettingsPayload['schedule'] })}
                className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              >
                <option value="6h">كل 6 ساعات</option>
                <option value="12h">كل 12 ساعة</option>
                <option value="daily">يومياً</option>
                <option value="weekly">أسبوعياً (الأحد)</option>
              </select>
            </label>
            <label className="text-xs space-y-1">
              <span className="text-muted-foreground">التوقيت (اليمن)</span>
              <input
                type="time"
                value={form.scheduleTime}
                disabled={!canEdit}
                onChange={(e) => setForm({ ...form, scheduleTime: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              />
            </label>
          </div>
          <label className="block text-xs space-y-1">
            <span className="text-muted-foreground">نطاق النسخة التلقائية</span>
            <select
              value={form.backupScope}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, backupScope: e.target.value as 'full' | 'critical' })}
              className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
            >
              <option value="full">كاملة (Full — كل الجداول والسجلات)</option>
              <option value="critical">حرجة خفيفة (Critical — بدون radacct/logs)</option>
            </select>
          </label>
          <div className="grid grid-cols-3 gap-2 pt-1">
            <label className="text-[11px] space-y-1">
              <span className="text-muted-foreground">يومي</span>
              <input
                type="number"
                min={1}
                max={365}
                value={form.keepLastN}
                disabled={!canEdit}
                onChange={(e) => setForm({ ...form, keepLastN: Number(e.target.value) || 7 })}
                className="w-full rounded-lg border border-border bg-background px-2 py-1 text-xs"
              />
            </label>
            <label className="text-[11px] space-y-1">
              <span className="text-muted-foreground">أسبوعي (GFS)</span>
              <input
                type="number"
                min={0}
                max={52}
                value={form.keepWeekly}
                disabled={!canEdit}
                onChange={(e) => setForm({ ...form, keepWeekly: Number(e.target.value) || 0 })}
                className="w-full rounded-lg border border-border bg-background px-2 py-1 text-xs"
              />
            </label>
            <label className="text-[11px] space-y-1">
              <span className="text-muted-foreground">شهري (GFS)</span>
              <input
                type="number"
                min={0}
                max={36}
                value={form.keepMonthly}
                disabled={!canEdit}
                onChange={(e) => setForm({ ...form, keepMonthly: Number(e.target.value) || 0 })}
                className="w-full rounded-lg border border-border bg-background px-2 py-1 text-xs"
              />
            </label>
          </div>
        </div>

        {/* Section 2: Telegram */}
        <div className="p-3.5 rounded-xl border border-border bg-muted/20 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold flex items-center gap-1.5">
              <Send className="w-4 h-4 text-primary" />
              إرسال تلقائي لتيليجرام
            </span>
            <input
              type="checkbox"
              checked={form.enabled}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
          </div>
          <input
            type="password"
            placeholder={form.hasBotToken ? 'التوكن محفوظ (اتركه فارغاً للإبقاء عليه)' : 'Bot Token'}
            value={form.botToken}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, botToken: e.target.value })}
            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              placeholder="Chat ID"
              value={form.chatId}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, chatId: e.target.value })}
              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              placeholder="Topic ID (اختياري)"
              value={form.backupTopicId}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, backupTopicId: e.target.value })}
              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
            />
          </div>
          <input
            type="text"
            placeholder="Local Bot API URL (اختياري لملفات حتى 2GB)"
            value={form.telegramApiBase}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, telegramApiBase: e.target.value })}
            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
          />
          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-muted-foreground">تقسيم تلقائي 45MB + SHA-256</span>
            <button
              type="button"
              disabled={!canEdit || testingTg}
              onClick={handleTestTelegram}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-primary/30 text-primary hover:bg-primary/10 disabled:opacity-50"
            >
              {testingTg ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
              اختبار تيليجرام
            </button>
          </div>
        </div>

        {/* Section 3: Google Drive */}
        <div className="p-3.5 rounded-xl border border-border bg-muted/20 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold flex items-center gap-1.5">
              <Cloud className="w-4 h-4 text-primary" />
              الرفع السحابي Google Drive
            </span>
            <input
              type="checkbox"
              checked={form.gdriveEnabled}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, gdriveEnabled: e.target.checked })}
              className="h-4 w-4 accent-primary"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              placeholder="Google Drive Folder ID"
              value={form.gdriveFolderId}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, gdriveFolderId: e.target.value })}
              className="col-span-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <input
              type="number"
              min={1}
              max={365}
              title="عدد النسخ المحتفظ بها في Drive"
              value={form.gdriveKeepLastN}
              disabled={!canEdit}
              onChange={(e) => setForm({ ...form, gdriveKeepLastN: Number(e.target.value) || 14 })}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
            />
          </div>
          <textarea
            rows={2}
            placeholder={
              form.hasGdriveCredentials
                ? 'مفتاح Service Account JSON مشفر ومحفوظ (الصق جديداً للاستبدال فقط)'
                : 'الصق محتوى ملف Google Service Account JSON هنا...'
            }
            value={gdriveJsonInput}
            disabled={!canEdit}
            onChange={(e) => setGdriveJsonInput(e.target.value)}
            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] font-mono"
          />
          <div className="flex items-center justify-between pt-0.5">
            <span className="text-[11px] text-muted-foreground">Resumable Upload (4MB)</span>
            <button
              type="button"
              disabled={!canEdit || testingGd}
              onClick={handleTestGdrive}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-primary/30 text-primary hover:bg-primary/10 disabled:opacity-50"
            >
              {testingGd ? <Loader2 className="w-3 h-3 animate-spin" /> : <Cloud className="w-3 h-3" />}
              اختبار Drive
            </button>
          </div>
        </div>
      </div>

      {canEdit && (
        <div className="flex justify-end pt-1">
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            حفظ إعدادات الجدولة والنسخ السحابي
          </button>
        </div>
      )}
    </div>
  );
}
