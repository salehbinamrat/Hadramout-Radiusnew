import { getErrorMessage } from '@/lib/error-utils';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client';
import { testTelegramConnection } from '@/server/services/notifications/telegram.service';

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json().catch(() => ({})) as {
      botToken?: string;
      chatId?: string;
      backupTopicId?: string;
      telegramApiBase?: string;
    };

    const saved = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });
    const rawToken = typeof body.botToken === 'string' && body.botToken.trim() && !body.botToken.includes('••••')
      ? body.botToken.trim()
      : (saved?.botToken || '');
    const chatId = typeof body.chatId === 'string' && body.chatId.trim()
      ? body.chatId.trim()
      : (saved?.chatId || '');
    const topicId = typeof body.backupTopicId === 'string' && body.backupTopicId.trim()
      ? body.backupTopicId.trim()
      : (saved?.backupTopicId || undefined);
    const apiBaseUrl = typeof body.telegramApiBase === 'string' && body.telegramApiBase.trim()
      ? body.telegramApiBase.trim()
      : (saved?.telegramApiBase || undefined);

    if (!rawToken || !chatId) {
      return NextResponse.json(
        { success: false, error: 'أدخل رمز البوت (Bot Token) ومعرف المحادثة (Chat ID) أولاً.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const result = await testTelegramConnection({ botToken: rawToken, chatId, topicId, apiBaseUrl });
    return NextResponse.json(
      {
        success: result.success,
        message: result.success ? 'تم الاتصال ببوت تيليجرام وإرسال رسالة الاختبار بنجاح.' : undefined,
        error: result.success ? undefined : (result.error || 'فشل الاتصال ببوت تيليجرام.'),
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
