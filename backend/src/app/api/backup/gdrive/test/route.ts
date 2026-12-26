import { getErrorMessage } from '@/lib/error-utils';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client';
import { decryptGdriveSecret, testGdriveConnection } from '@/server/services/backup-gdrive';

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json().catch(() => ({})) as {
      gdriveFolderId?: string;
      gdriveServiceAccountJson?: string;
    };

    const saved = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });
    const folderId = typeof body.gdriveFolderId === 'string' && body.gdriveFolderId.trim()
      ? body.gdriveFolderId.trim()
      : (saved?.gdriveFolderId || '');

    let saJson = typeof body.gdriveServiceAccountJson === 'string' && body.gdriveServiceAccountJson.trim()
      ? body.gdriveServiceAccountJson.trim()
      : '';
    if (!saJson && saved?.gdriveServiceAccountEnc) {
      saJson = decryptGdriveSecret(saved.gdriveServiceAccountEnc);
    }

    if (!saJson || !folderId) {
      return NextResponse.json(
        { success: false, error: 'أدخل معرف مجلد Google Drive وملف Service Account JSON أولاً.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const result = await testGdriveConnection(saJson, folderId);
    return NextResponse.json(
      {
        success: result.success,
        folderName: result.folderName,
        serviceEmail: result.serviceEmail,
        message: result.success ? `تم الاتصال بمجلد Google Drive «${result.folderName}» بنجاح.` : undefined,
        error: result.error,
      },
      { status: result.success ? 200 : 400, headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
