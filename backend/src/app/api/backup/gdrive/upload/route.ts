import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { prisma } from '@/server/db/client';
import { decryptGdriveSecret, uploadBackupToGdrive } from '@/server/services/backup-gdrive';
import { logActivity } from '@/server/services/activity-log.service';
import * as fs from 'node:fs/promises';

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

    const settings = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });
    if (!settings?.gdriveServiceAccountEnc || !settings.gdriveFolderId) {
      return NextResponse.json(
        { success: false, error: 'لم يتم إعداد Google Drive (Service Account و Folder ID) بعد.' },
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

    const saJson = decryptGdriveSecret(settings.gdriveServiceAccountEnc);
    const result = await uploadBackupToGdrive(saJson, settings.gdriveFolderId, backup.filepath, backup.filename);
    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error || 'فشل الرفع إلى Google Drive.' }, { status: 500 });
    }

    const nextMethod = backup.method === 'telegram' || backup.method === 'multi' ? 'multi' : 'gdrive';
    await prisma.backupHistory.update({
      where: { id: backup.id },
      data: { method: nextMethod, gdriveFileId: result.fileId ?? null, error: null },
    });

    await logActivity({
      userId: user?.id,
      username: user?.username || 'admin',
      userRole: user?.role,
      action: 'backup_upload_gdrive',
      description: `رفع النسخة الاحتياطية (${backup.filename}) إلى Google Drive`,
      module: 'system',
      status: 'success',
      request,
      metadata: { gdriveFileId: result.fileId },
    });

    return NextResponse.json({
      success: true,
      fileId: result.fileId,
      message: 'تم رفع النسخة الاحتياطية إلى Google Drive بنجاح.',
    });
  } catch (error: unknown) {
    logError('[Google Drive Upload API] Error:', error);
    return NextResponse.json({ success: false, error: getErrorMessage(error) }, { status: 500 });
  } finally {
    slot.release?.();
  }
}
