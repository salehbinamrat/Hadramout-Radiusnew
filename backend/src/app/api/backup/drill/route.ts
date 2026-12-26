import { getErrorMessage } from '@/lib/error-utils';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { runBackupRestoreDrill } from '@/server/services/backup.service';

export const maxDuration = 300;

export async function POST(_request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!authCheck.authorized) return authCheck.response;

  try {
    const result = await runBackupRestoreDrill();
    return NextResponse.json(result, {
      status: result.success ? 200 : 422,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
