import { isDedicatedBackupKeyConfigured } from '@/server/crypto/backup-crypto';
import { logInfo, logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { createBackup } from '@/server/services/backup.service';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { logActivity } from '@/server/services/activity-log.service';

export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;
  const user = session.user as any;

  const body = await request.json().catch(() => null);
  if (body?.requireEncryption === true && (process.env.BACKUP_ENCRYPTION_ENABLED === 'false' ||
      !isDedicatedBackupKeyConfigured())) {
    return NextResponse.json({success:false, error:'يلزم تفعيل التشفير وضبط مفتاح النسخ المستقل.'}, {status:409});
  }
  const slot = workloadGuard.acquire('db_backup', user?.id || 'admin');
  if (!slot.acquired) {
    return NextResponse.json(
      { success: false, error: slot.messageAr },
      { status: 429, headers: { 'Retry-After': String(slot.retryAfterSeconds ?? 15) } },
    );
  }

  try {
    logInfo(`[Backup API] User ${user?.username} initiated manual backup`);

    const scope: 'full' | 'critical' = body?.scope === 'critical' ? 'critical' : 'full';
    const result = await createBackup('manual', scope);

    await logActivity({
      userId: user?.id,
      username: user?.username || 'admin',
      userRole: user?.role,
      action: 'backup_create',
      description: `إنشاء نسخة احتياطية يدوية (${result.backup.filename})`,
      module: 'system',
      status: 'success',
      request,
      metadata: {
        filename: result.backup.filename,
        filesize: Number(result.backup.filesize),
        encrypted: result.backup.filename.endsWith('.enc'),
      },
    });

    return NextResponse.json({
      success: true,
      filename: result.backup.filename,
      encrypted: result.backup.filename.endsWith('.enc'),
      downloadUrl: `/api/backup/download/${result.backup.id}`,
      backup: {
        id: result.backup.id,
        filename: result.backup.filename,
        filesize: Number(result.backup.filesize),
        createdAt: result.backup.createdAt,
      },
    });
  } catch {
    logError('[Backup API] Manual backup failed');
    return NextResponse.json(
      { success: false, error: 'تعذر تأكيد إنشاء النسخة. راجع سجل النسخ قبل إعادة المحاولة.' },
      { status: 500 }
    );
  } finally {
    slot.release?.();
  }
}
