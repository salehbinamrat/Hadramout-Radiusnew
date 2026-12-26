import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { prisma } from '@/server/db/client';
import { getCurrentTimezone, refreshTimezoneFromDB } from '@/lib/timezone';
import { cleanupOldBackups, createBackup, getDatabaseHealth } from '@/server/services/backup.service';
import { sendBackupToTelegram, sendHealthReport, sendTelegramMessage } from '@/server/services/notifications/telegram.service';
import { cleanupOldGdriveBackups, decryptGdriveSecret, uploadBackupToGdrive } from '@/server/services/backup-gdrive';

/**
 * Automated Multi-Destination Database Backup Scheduler (Phase 38):
 * - Independent local scheduled backups (daily / 12h / 6h / weekly in company timezone)
 * - Optional Critical (fast, without radacct/activity_logs) or Full scope
 * - Multi-destination delivery: Local + Telegram (with 45MB auto-split) + Google Drive (Resumable Upload)
 * - GFS local retention (daily + weekly + monthly) + Google Drive cloud retention
 */

const PERIOD_HOURS: Record<string, number> = { daily: 24, '12h': 12, '6h': 6, weekly: 168 };
const HOUR = 3600_000;
const MAX_ATTEMPTS = 3;
const RETRY_GAP_MS = 10 * 60_000;

/** The most recent scheduled time at or before [now], in the company timezone. */
export function lastScheduledRun(now: Date, schedule: string, time: string, tz: string): Date {
  const period = (PERIOD_HOURS[schedule] ?? 24) * HOUR;
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  const hh = m ? Math.min(23, Number(m[1])) : 2;
  const mm = m ? Math.min(59, Number(m[2])) : 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = formatInTimeZone(now, tz, 'yyyy-MM-dd');
  let anchor = fromZonedTime(`${day}T${pad(hh)}:${pad(mm)}:00`, tz).getTime();
  if (schedule === 'weekly') {
    anchor -= (Number(formatInTimeZone(now, tz, 'i')) % 7) * 24 * HOUR;
  }
  const t = now.getTime();
  while (anchor > t) anchor -= period;
  while (anchor + period <= t) anchor += period;
  return new Date(anchor);
}

/** The next scheduled time after [now]. */
export function nextScheduledRun(now: Date, schedule: string, time: string, tz: string): Date {
  return new Date(lastScheduledRun(now, schedule, time, tz).getTime() + (PERIOD_HOURS[schedule] ?? 24) * HOUR);
}

export async function runTelegramBackup(opts: { force?: boolean } = {}) {
  const settings = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });
  const localEnabled = settings ? settings.autoLocalEnabled !== false : false;
  const telegramReady = Boolean(settings?.enabled && settings.botToken && settings.chatId);
  const gdriveReady = Boolean(settings?.gdriveEnabled && settings.gdriveServiceAccountEnc && settings.gdriveFolderId);

  if (!settings || (!localEnabled && !telegramReady && !gdriveReady)) {
    return { skipped: 'النسخ الاحتياطي التلقائي غير مفعّل' };
  }

  await refreshTimezoneFromDB().catch(() => {});
  const tz = getCurrentTimezone();
  const now = new Date();
  const due = lastScheduledRun(now, settings.schedule, settings.scheduleTime, tz);

  if (!opts.force) {
    const attempts = await prisma.backupHistory.findMany({
      where: { type: 'auto', createdAt: { gte: due } },
      orderBy: { createdAt: 'desc' },
      select: { status: true, method: true, createdAt: true },
    });

    // Only wait for next cycle on initial first-time setup (never skip just because keepLastN or Drive was edited)
    if (attempts.length === 0 && settings.createdAt > due) {
      return { skipped: `بانتظار الموعد التالي (محسوب من ${formatInTimeZone(due, tz, 'dd MMM HH:mm')})` };
    }

    const doneSuccess = attempts.some((a) => {
      if (a.status !== 'success') return false;
      if (telegramReady && gdriveReady) return a.method === 'multi';
      if (telegramReady) return a.method === 'telegram' || a.method === 'multi';
      if (gdriveReady) return a.method === 'gdrive' || a.method === 'multi';
      return true;
    });
    if (doneSuccess) return { skipped: 'تم تنفيذ النسخ الاحتياطي لهذا الموعد بالفعل' };
    if (attempts.length >= MAX_ATTEMPTS) return { skipped: `بلغت محاولات النسخ الاحتياطي لهذا الموعد ${MAX_ATTEMPTS} محاولات وفشلت جميعها. راجع سجل الأخطاء.` };
    if (attempts[0] && now.getTime() - attempts[0].createdAt.getTime() < RETRY_GAP_MS) {
      return { skipped: 'فشلت المحاولة السابقة؛ ستتم إعادة المحاولة بعد بضع دقائق' };
    }
  }

  const target = telegramReady
    ? {
        botToken: settings.botToken,
        chatId: settings.chatId,
        topicId: settings.backupTopicId || undefined,
        apiBaseUrl: settings.telegramApiBase || undefined,
      }
    : null;

  const scope: 'full' | 'critical' = settings.backupScope === 'critical' ? 'critical' : 'full';

  let backup;
  try {
    backup = await createBackup('auto', scope);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (target) {
      await sendTelegramMessage(target, `🔴 <b>فشل النسخ الاحتياطي التلقائي</b>\n\n${escapeHtml(msg).slice(0, 500)}`).catch(() => {});
    }
    throw e;
  }
  if (!backup.success || !backup.filepath) throw new Error('لم يتم إنشاء ملف النسخ الاحتياطي');

  const errors: string[] = [];
  let sentTelegram = false;
  let sentGdrive = false;
  let gdriveFileId: string | undefined;

  // Destination 1: Telegram
  if (target) {
    const sent = await sendBackupToTelegram(target, backup.filepath, Number(backup.backup.filesize));
    if (sent.success) {
      sentTelegram = true;
    } else {
      errors.push(`تيليجرام: ${sent.error ?? 'فشل الإرسال'}`);
      await sendTelegramMessage(
        target,
        `🟡 <b>تم حفظ النسخة الاحتياطية على الخادم، لكن فشل إرسالها لتيليجرام</b>\n\n${escapeHtml(backup.backup.filename)}\n${escapeHtml(sent.error ?? '').slice(0, 400)}`,
      ).catch(() => {});
    }
  }

  // Destination 2: Google Drive (Resumable Chunked Upload)
  if (gdriveReady && settings.gdriveServiceAccountEnc && settings.gdriveFolderId) {
    try {
      const saJson = decryptGdriveSecret(settings.gdriveServiceAccountEnc);
      const gd = await uploadBackupToGdrive(saJson, settings.gdriveFolderId, backup.filepath, backup.backup.filename);
      if (gd.success) {
        sentGdrive = true;
        gdriveFileId = gd.fileId;
        await cleanupOldGdriveBackups(saJson, settings.gdriveFolderId, settings.gdriveKeepLastN || 14).catch(() => {});
      } else {
        errors.push(`Google Drive: ${gd.error ?? 'فشل الرفع'}`);
        if (target) {
          await sendTelegramMessage(
            target,
            `🟡 <b>فشل رفع النسخة الاحتياطية إلى Google Drive</b>\n\n${escapeHtml(backup.backup.filename)}\n${escapeHtml(gd.error ?? '').slice(0, 400)}`,
          ).catch(() => {});
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`Google Drive: ${msg}`);
    }
  }

  const finalMethod =
    sentTelegram && sentGdrive ? 'multi'
      : sentTelegram ? 'telegram'
        : sentGdrive ? 'gdrive'
          : 'local';

  await prisma.backupHistory.update({
    where: { id: backup.backup.id },
    data: {
      method: finalMethod,
      ...(gdriveFileId ? { gdriveFileId } : {}),
      ...(errors.length > 0 ? { error: errors.join(' | ').slice(0, 1000) } : {}),
    },
  });

  // Optional Health Report to Telegram Health Topic
  let health: string | undefined;
  if (target && settings.healthTopicId) {
    try {
      const { health: h } = await getDatabaseHealth();
      const r = await sendHealthReport({ ...target, topicId: settings.healthTopicId }, h);
      health = r.success ? 'تم الإرسال' : `فشل: ${r.error}`;
    } catch (e) {
      health = `فشل: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  // GFS Local Retention Cleanup
  const cleanup = await cleanupOldBackups(
    settings.keepLastN > 0 ? settings.keepLastN : 7,
    settings.keepWeekly >= 0 ? settings.keepWeekly : 4,
    settings.keepMonthly >= 0 ? settings.keepMonthly : 3,
  ).catch(() => null);

  if (errors.length > 0 && !localEnabled) {
    throw new Error(`تعذر إرسال النسخة ${backup.backup.filename}: ${errors.join(' | ')}`);
  }

  return {
    file: backup.backup.filename,
    scope,
    method: finalMethod,
    sentTelegram,
    sentGdrive,
    gdriveFileId,
    health,
    deletedOld: cleanup?.deleted ?? 0,
    warnings: errors,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
