import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { deleteBackup as deleteBackupHelper } from '@/server/services/backup.service';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;
    const session = authCheck.session;

    const { id } = await params;

    logInfo(`[Delete API] User ${(session.user as any).username} deleting backup ${id}`);

    await deleteBackupHelper(id);

    return NextResponse.json({
      success: true,
      message: 'Backup deleted successfully',
    });
  } catch (error: unknown) {
    logError('[Delete API] Error:', error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) },
      { status: 500 }
    );
  }
}
