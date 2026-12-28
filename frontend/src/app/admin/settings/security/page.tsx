'use client';

import Image from 'next/image';
import { useState, useEffect } from 'react';
import {
  Shield,
  Smartphone,
  QrCode,
  KeyRound,
  AlertTriangle,
  CheckCircle,
  Loader2,
  Eye,
  EyeOff,
  Copy,
  Download,
  RefreshCw,
} from 'lucide-react';
import { apiAdmin } from '@/lib/api';
import { useApiQuery, useQueryClient, buildQueryKey } from '@/lib/api/hooks';

type Phase = 'status' | 'setup-qr' | 'setup-verify' | 'backup-codes' | 'regenerate-codes' | 'disable-confirm';

interface TwoFactorStatusResponse {
  enabled: boolean;
  remainingBackupCodes?: number;
}

interface TwoFactorSetupResponse {
  qrCode?: string;
  secret?: string;
  setupToken?: string;
}

interface TwoFactorActionResponse {
  success: boolean;
  message?: string;
  error?: string;
  backupCodes?: string[];
  remainingBackupCodes?: number;
}

export default function SecuritySettingsPage() {
  const queryClient = useQueryClient();
  const { data: statusData, isLoading: loading } = useApiQuery<TwoFactorStatusResponse>('/api/admin/profile/2fa', {
    staleTime: 300000,
  });

  const [phase, setPhase] = useState<Phase>('status');
  const [enabled, setEnabled] = useState(false);
  const [remainingBackupCodes, setRemainingBackupCodes] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Setup fields
  const [qrCode, setQrCode] = useState('');
  const [secret, setSecret] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [showSetupPassword, setShowSetupPassword] = useState(false);
  const [setupCode, setSetupCode] = useState('');
  const [showSecret, setShowSecret] = useState(false);

  // One-time recovery codes display
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Regenerate / Disable fields
  const [actionPassword, setActionPassword] = useState('');
  const [actionCode, setActionCode] = useState('');
  const [showActionPassword, setShowActionPassword] = useState(false);

  useEffect(() => {
    if (statusData) {
      setEnabled(statusData.enabled);
      setRemainingBackupCodes(statusData.remainingBackupCodes ?? 0);
    }
  }, [statusData]);

  const startSetup = async () => {
    setSubmitting(true);
    setError('');
    try {
      const data = await apiAdmin<TwoFactorSetupResponse>('/api/admin/profile/2fa?action=setup');
      if (data.qrCode && data.setupToken) {
        setQrCode(data.qrCode);
        setSecret(data.secret || '');
        setSetupToken(data.setupToken);
        setPhase('setup-qr');
      } else {
        setError('تعذّر إنشاء رمز QR. يرجى المحاولة مجدداً.');
      }
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : String(e)) || 'تعذّر إنشاء رمز QR. يرجى المحاولة مجدداً.');
    } finally {
      setSubmitting(false);
    }
  };

  const verifyAndEnable = async () => {
    const cleanCode = setupCode.replace(/\s+/g, '');
    if (!setupPassword) {
      setError('يرجى إدخال كلمة المرور الحالية لتأكيد التفعيل.');
      return;
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      setError('يرجى إدخال الرمز المكون من 6 أرقام من تطبيق المصادقة.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const data = await apiAdmin<TwoFactorActionResponse>('/api/admin/profile/2fa', {
        method: 'POST',
        body: JSON.stringify({ password: setupPassword, setupToken, code: cleanCode }),
      });
      if (data.success) {
        setEnabled(true);
        setSetupCode('');
        setSetupPassword('');
        setSetupToken('');
        setSecret('');
        setQrCode('');
        setRemainingBackupCodes(data.remainingBackupCodes ?? data.backupCodes?.length ?? 0);
        setSuccess(data.message || 'تم تفعيل المصادقة الثنائية بنجاح.');
        queryClient.invalidateQueries({ queryKey: buildQueryKey('/api/admin/profile/2fa') });
        if (data.backupCodes && data.backupCodes.length > 0) {
          setBackupCodes(data.backupCodes);
          setPhase('backup-codes');
        } else {
          setPhase('status');
        }
      } else {
        setError(data.error || 'فشل التحقق من الرمز.');
      }
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : String(e)) || 'تعذّر تنفيذ الطلب. يرجى المحاولة مجدداً.');
    } finally {
      setSubmitting(false);
    }
  };

  const regenerateBackupCodes = async () => {
    const cleanCode = actionCode.replace(/\s+/g, '');
    if (!actionPassword || !/^\d{6}$/.test(cleanCode)) {
      setError('يرجى إدخال كلمة المرور ورمز تطبيق المصادقة المكون من 6 أرقام.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const data = await apiAdmin<TwoFactorActionResponse>('/api/admin/profile/2fa', {
        method: 'PUT',
        body: JSON.stringify({ password: actionPassword, code: cleanCode }),
      });
      if (data.success && data.backupCodes?.length) {
        setActionPassword('');
        setActionCode('');
        setBackupCodes(data.backupCodes);
        setRemainingBackupCodes(data.remainingBackupCodes ?? data.backupCodes.length);
        setSuccess(data.message || 'تم توليد رموز استرداد جديدة.');
        setPhase('backup-codes');
        queryClient.invalidateQueries({ queryKey: buildQueryKey('/api/admin/profile/2fa') });
      } else {
        setError(data.error || 'تعذّر إعادة توليد رموز الاسترداد.');
      }
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : String(e)) || 'تعذّر تنفيذ الطلب.');
    } finally {
      setSubmitting(false);
    }
  };

  const disableTwoFactor = async () => {
    const cleanCode = actionCode.trim();
    if (!actionPassword || cleanCode.replace(/[\s-]/g, '').length < 6) {
      setError('يرجى إدخال كلمة المرور ورمز تطبيق المصادقة أو أحد رموز الاسترداد.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const data = await apiAdmin<TwoFactorActionResponse>('/api/admin/profile/2fa', {
        method: 'DELETE',
        body: JSON.stringify({ password: actionPassword, code: cleanCode }),
      });
      if (data.success) {
        setEnabled(false);
        setRemainingBackupCodes(0);
        setPhase('status');
        setSuccess(data.message || 'تم تعطيل المصادقة الثنائية.');
        setActionPassword('');
        setActionCode('');
        setTimeout(() => setSuccess(''), 5000);
        queryClient.invalidateQueries({ queryKey: buildQueryKey('/api/admin/profile/2fa') });
      } else {
        setError(data.error || 'فشل تعطيل المصادقة الثنائية.');
      }
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : String(e)) || 'تعذّر تنفيذ الطلب.');
    } finally {
      setSubmitting(false);
    }
  };

  const copyBackupCodes = async () => {
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2500);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const downloadBackupCodes = () => {
    const text = [
      'رموز استرداد المصادقة الثنائية - حضرموت رايدوس',
      'احتفظ بهذه الرموز في مكان آمن. كل رمز صالح للاستخدام مرة واحدة فقط.',
      '--------------------------------------------------',
      ...backupCodes,
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hadramout-radius-2fa-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const cancelPhase = () => {
    setPhase('status');
    setError('');
    setSetupCode('');
    setSetupPassword('');
    setActionPassword('');
    setActionCode('');
  };

  if (loading) {
    return (
      <div className="min-h-[400px] flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-brand-500" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-6" dir="rtl">
      {/* Header */}
      <div>
        <h1 className="text-[1.375rem] sm:text-2xl font-bold text-foreground flex items-center gap-3 tracking-tight">
          <span
            aria-hidden
            className="ao-gradient-primary hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-sm sm:inline-flex"
          >
            <Shield className="h-5 w-5" />
          </span>
          إعدادات الأمان
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          إدارة حماية حسابك — المصادقة الثنائية (2FA) ورموز الاسترداد الاحتياطية
        </p>
      </div>

      {/* Success Banner */}
      {success && (
        <div className="p-4 bg-green-500/10 border border-green-500/40 rounded-xl flex items-center gap-3">
          <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400 shrink-0" />
          <p className="text-sm text-green-600 dark:text-green-400">{success}</p>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/40 rounded-xl flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-red-500 shrink-0" />
          <p className="text-sm text-red-500">{error}</p>
        </div>
      )}

      {/* ────────── STATUS PHASE ────────── */}
      {phase === 'status' && (
        <div className="bg-card dark:bg-slate-900/60 border border-border rounded-2xl p-6">
          <div className="flex items-start gap-4">
            <div
              className={`p-3 rounded-xl ${
                enabled
                  ? 'bg-green-500/20 border border-green-500/30'
                  : 'bg-muted dark:bg-slate-700/50 border border-border dark:border-slate-600/50'
              }`}
            >
              <Shield
                className={`w-7 h-7 ${
                  enabled ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground dark:text-slate-400'
                }`}
              />
            </div>
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <h2 className="text-lg font-semibold text-foreground">المصادقة الثنائية (2FA)</h2>
                <span
                  className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                    enabled
                      ? 'bg-green-500/20 text-green-600 dark:text-green-400 border border-green-500/30'
                      : 'bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/30'
                  }`}
                >
                  {enabled ? 'مفعّلة' : 'غير مفعّلة'}
                </span>
                {enabled && (
                  <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-500 border border-blue-500/30">
                    رموز الاسترداد المتبقية: {remainingBackupCodes}
                  </span>
                )}
              </div>
              <p className="text-sm text-muted-foreground mb-4">
                {enabled
                  ? 'حسابك محمي بالمصادقة الثنائية المشفّرة. يتطلب كل تسجيل دخول رمزاً من 6 أرقام من تطبيق المصادقة أو رمز استرداد احتياطي.'
                  : 'أضف طبقة حماية إضافية لحسابك. بعد التفعيل سيتطلب كل تسجيل دخول رمزاً مؤقتاً من تطبيق المصادقة.'}
              </p>
              {enabled ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => {
                      setPhase('regenerate-codes');
                      setError('');
                    }}
                    className="px-4 py-2 bg-primary/15 hover:bg-primary/25 border border-primary/40 text-primary rounded-lg text-sm font-medium transition-colors flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" />
                    إعادة توليد رموز الاسترداد
                  </button>
                  <button
                    onClick={() => {
                      setPhase('disable-confirm');
                      setError('');
                    }}
                    className="px-4 py-2 bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-600 dark:text-red-400 rounded-lg text-sm font-medium transition-colors"
                  >
                    تعطيل المصادقة الثنائية
                  </button>
                </div>
              ) : (
                <button
                  onClick={startSetup}
                  disabled={submitting}
                  className="px-4 py-2 ao-gradient-primary text-white hover:brightness-110 rounded-xl text-sm font-medium transition-opacity shadow-md flex items-center gap-2 disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
                  تفعيل المصادقة الثنائية
                </button>
              )}
            </div>
          </div>

          {/* Info cards */}
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              {
                icon: Smartphone,
                title: 'تطبيق المصادقة',
                desc: 'يعمل مع Google Authenticator أو Authy أو أي تطبيق TOTP',
              },
              {
                icon: Shield,
                title: 'تشفير وحماية ضد التكرار',
                desc: 'المفتاح السري مشفّر بـ AES-256-GCM وكل رمز يُستخدم مرة واحدة فقط',
              },
              {
                icon: KeyRound,
                title: '10 رموز استرداد',
                desc: 'تضمن دخولك الآمن إذا فُقد هاتفك أو حُذف تطبيق المصادقة',
              },
            ].map(({ icon: Icon, title, desc }) => (
              <div
                key={title}
                className="p-3 bg-muted/50 dark:bg-slate-900/50 rounded-xl border border-border dark:border-slate-700/50"
              >
                <Icon className="w-5 h-5 text-primary dark:text-brand-500 mb-2" />
                <p className="text-xs font-semibold text-foreground mb-1">{title}</p>
                <p className="text-xs text-muted-foreground">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ────────── SETUP QR PHASE ────────── */}
      {phase === 'setup-qr' && (
        <div className="bg-card dark:bg-slate-900/60 border border-border rounded-2xl p-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-foreground">الخطوة 1: مسح رمز QR</h2>
            <p className="text-sm text-muted-foreground mt-1">
              افتح تطبيق المصادقة على هاتفك وامسح الرمز التالي، ثم انتقل للخطوة التالية لتأكيد التفعيل.
            </p>
          </div>

          {qrCode && (
            <div className="flex justify-center">
              <div className="p-3 bg-white rounded-2xl shadow-sm">
                <Image unoptimized loading="eager" src={qrCode} width={208} height={208} alt="رمز QR للمصادقة الثنائية" className="w-52 h-52" />
              </div>
            </div>
          )}

          <div className="p-3 rounded-xl bg-muted/50 border border-border space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">المفتاح اليدوي (إذا تعذّر المسح)</span>
              <button
                type="button"
                onClick={() => setShowSecret(!showSecret)}
                className="text-xs text-primary flex items-center gap-1"
              >
                {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showSecret ? 'إخفاء' : 'إظهار'}
              </button>
            </div>
            <p className="font-mono text-xs break-all text-foreground select-all" dir="ltr">
              {showSecret ? secret : '••••••••••••••••••••••••••••••••'}
            </p>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={cancelPhase}
              className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={() => {
                setError('');
                setPhase('setup-verify');
              }}
              className="px-4 py-2 ao-gradient-primary text-white rounded-lg text-sm font-medium"
            >
              التالي: التحقق والتفعيل
            </button>
          </div>
        </div>
      )}

      {/* ────────── SETUP VERIFY PHASE ────────── */}
      {phase === 'setup-verify' && (
        <div className="bg-card dark:bg-slate-900/60 border border-border rounded-2xl p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-foreground">الخطوة 2: تأكيد كلمة المرور والرمز</h2>
            <p className="text-sm text-muted-foreground mt-1">
              لحماية حسابك من التعديل غير المصرح به، أدخل كلمة مرورك الحالية مع الرمز المكون من 6 أرقام من التطبيق.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">كلمة المرور الحالية</label>
              <div className="relative">
                <input
                  type={showSetupPassword ? 'text' : 'password'}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder="أدخل كلمة مرورك الحالية"
                  className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-sm text-foreground"
                />
                <button
                  type="button"
                  onClick={() => setShowSetupPassword(!showSetupPassword)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                >
                  {showSetupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-foreground mb-1">رمز تطبيق المصادقة (6 أرقام)</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={7}
                value={setupCode}
                onChange={(e) => setSetupCode(e.target.value)}
                placeholder="000000"
                dir="ltr"
                className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-center font-mono text-lg tracking-widest text-foreground"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPhase('setup-qr')}
              className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              رجوع
            </button>
            <button
              type="button"
              onClick={verifyAndEnable}
              disabled={submitting}
              className="px-4 py-2 ao-gradient-primary text-white rounded-lg text-sm font-medium flex items-center gap-2 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              تأكيد وتفعيل
            </button>
          </div>
        </div>
      )}

      {/* ────────── ONE-TIME RECOVERY CODES PHASE ────────── */}
      {phase === 'backup-codes' && (
        <div className="bg-card dark:bg-slate-900/60 border border-amber-500/40 rounded-2xl p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-500 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-lg font-semibold text-foreground">احفظ رموز الاسترداد الاحتياطية الآن</h2>
              <p className="text-xs text-muted-foreground mt-1">
                تظهر هذه الرموز <strong>مرة واحدة فقط</strong> ولن يمكن عرضها لاحقاً. كل رمز يُستخدم مرة واحدة للدخول إذا فُقد هاتفك.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 p-4 rounded-xl bg-muted/60 border border-border font-mono text-sm text-center" dir="ltr">
            {backupCodes.map((code) => (
              <div key={code} className="py-1.5 px-2 rounded bg-background border border-border/60 font-semibold">
                {code}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={copyBackupCodes}
                className="px-3 py-2 border border-border rounded-lg text-xs font-medium flex items-center gap-1.5 hover:bg-muted"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedCodes ? 'تم النسخ!' : 'نسخ الكل'}
              </button>
              <button
                type="button"
                onClick={downloadBackupCodes}
                className="px-3 py-2 border border-border rounded-lg text-xs font-medium flex items-center gap-1.5 hover:bg-muted"
              >
                <Download className="w-3.5 h-3.5" />
                تنزيل ملف TXT
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setBackupCodes([]);
                setPhase('status');
              }}
              className="px-4 py-2 ao-gradient-primary text-white rounded-lg text-sm font-medium"
            >
              حفظت الرموز — إنهاء
            </button>
          </div>
        </div>
      )}

      {/* ────────── REGENERATE BACKUP CODES PHASE ────────── */}
      {phase === 'regenerate-codes' && (
        <div className="bg-card dark:bg-slate-900/60 border border-border rounded-2xl p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-foreground">إعادة توليد رموز الاسترداد</h2>
            <p className="text-sm text-muted-foreground mt-1">
              سيتم إلغاء جميع رموز الاسترداد السابقة فوراً وإنشاء 10 رموز جديدة.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">كلمة المرور الحالية</label>
              <div className="relative">
                <input
                  type={showActionPassword ? 'text' : 'password'}
                  value={actionPassword}
                  onChange={(e) => setActionPassword(e.target.value)}
                  placeholder="أدخل كلمة مرورك الحالية"
                  className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-sm text-foreground"
                />
                <button
                  type="button"
                  onClick={() => setShowActionPassword(!showActionPassword)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                >
                  {showActionPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">رمز تطبيق المصادقة (6 أرقام)</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={7}
                value={actionCode}
                onChange={(e) => setActionCode(e.target.value)}
                placeholder="000000"
                dir="ltr"
                className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-center font-mono text-lg tracking-widest text-foreground"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={cancelPhase}
              className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={regenerateBackupCodes}
              disabled={submitting}
              className="px-4 py-2 ao-gradient-primary text-white rounded-lg text-sm font-medium flex items-center gap-2 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              توليد رموز جديدة
            </button>
          </div>
        </div>
      )}

      {/* ────────── DISABLE CONFIRM PHASE ────────── */}
      {phase === 'disable-confirm' && (
        <div className="bg-card dark:bg-slate-900/60 border border-red-500/30 rounded-2xl p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-red-500">تعطيل المصادقة الثنائية</h2>
            <p className="text-sm text-muted-foreground mt-1">
              أدخل كلمة مرورك الحالية مع رمز تطبيق المصادقة (6 أرقام) أو أحد رموز الاسترداد الاحتياطية.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">كلمة المرور الحالية</label>
              <div className="relative">
                <input
                  type={showActionPassword ? 'text' : 'password'}
                  value={actionPassword}
                  onChange={(e) => setActionPassword(e.target.value)}
                  placeholder="أدخل كلمة مرورك الحالية"
                  className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-sm text-foreground"
                />
                <button
                  type="button"
                  onClick={() => setShowActionPassword(!showActionPassword)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                >
                  {showActionPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">رمز المصادقة أو رمز الاسترداد</label>
              <input
                type="text"
                value={actionCode}
                onChange={(e) => setActionCode(e.target.value)}
                placeholder="000000 أو XXXX-XXXX"
                dir="ltr"
                className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-center font-mono text-base tracking-wider text-foreground"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={cancelPhase}
              className="px-4 py-2 border border-border rounded-lg text-sm text-muted-foreground hover:bg-muted"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={disableTwoFactor}
              disabled={submitting}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium flex items-center gap-2 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              تأكيد التعطيل
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
