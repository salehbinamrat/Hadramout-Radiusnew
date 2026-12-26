import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { prisma } from '@/server/db/client';
import { sendBackupToTelegram } from '@/server/services/notifications/telegram.service';
import { logActivity } from '@/server/services/activity-log.service';
import * as fs from 'fs/promises';

// POST - Send an existing backup to Telegram manually
export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!authCheck.authorized) return authCheck.response;
  const user = authCheck.session.user as { id?: string; username?: string; role?: string };

  const slot = workloadGuard.acquire('db_backup', user?.id || 'admin');
  if (!slot.acquired) {
    return NextResponse.json(
      { success: false, error: slot.messageAr },
      { status: 429, headers: { 'Retry-After': String(slot.retryAfterSeconds ?? 15) } },
    );
  }

  try {
    const { backupId } = await request.json();
    if (!backupId) {
      return NextResponse.json({ success: false, error: 'معرف النسخة الاحتياطية مطلوب.' }, { status: 400 });
    }

    // Allow manual send whenever botToken & chatId are configured, even if auto-schedule is paused
    const settings = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });
    if (!settings || !settings.botToken || !settings.chatId) {
      return NextResponse.json(
        { success: false, error: 'لم يتم إعداد بوت تيليجرام (Bot Token و Chat ID) بعد.' },
        { status: 400 },
      );
    }

    const backup = await prisma.backupHistory.findUnique({ where: { id: backupId } });
    if (!backup || !backup.filepath) {
      return NextResponse.json({ success: false, error: 'النسخة الاحتياطية غير موجودة.' }, { status: 404 });
    }

    try {
      await fs.access(backup.filepath);
    } catch {
      return NextResponse.json({ success: false, error: 'ملف النسخة غير موجود على القرص.' }, { status: 404 });
    }

    const result = await sendBackupToTelegram(
      {
        botToken: settings.botToken,
        chatId: settings.chatId,
        topicId: settings.backupTopicId || undefined,
        apiBaseUrl: settings.telegramApiBase || undefined,
      },
      backup.filepath,
      Number(backup.filesize),
    );

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error || 'فشل إرسال النسخة إلى تيليجرام.' },
        { status: 500 },
      );
    }

    const nextMethod = backup.method === 'gdrive' || backup.method === 'multi' ? 'multi' : 'telegram';
    await prisma.backupHistory.update({
      where: { id: backup.id },
      data: { method: nextMethod, error: null },
    });

    await logActivity({
      userId: user?.id,
      username: user?.username || 'admin',
      userRole: user?.role,
      action: 'backup_send_telegram',
      description: `إرسال النسخة الاحتياطية (${backup.filename}) إلى تيليجرام${result.parts && result.parts > 1 ? ` (${result.parts} أجزاء)` : ''}`,
      module: 'system',
      status: 'success',
      request,
    });

    return NextResponse.json({
      success: true,
      parts: result.parts ?? 1,
      message: result.parts && result.parts > 1
        ? `تم تقسيم وإرسال النسخة إلى تيليجرام بنجاح (${result.parts} أجزاء).`
        : 'تم إرسال النسخة الاحتياطية إلى تيليجرام بنجاح.',
    });
  } catch (error: unknown) {
    logError('[Telegram Send Backup] Error:', error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'فشل إرسال النسخة.' },
      { status: 500 },
    );
  } finally {
    slot.release?.();
  }
}
