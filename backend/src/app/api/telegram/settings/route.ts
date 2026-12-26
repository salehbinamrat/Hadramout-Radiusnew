import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client';
import { logActivity } from '@/server/services/activity-log.service';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

function maskSecret(token: string | null | undefined): string {
  if (!token) return '';
  if (token.length <= 10) return '••••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

// GET - Get current Telegram settings (secrets masked)
export async function GET(_request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;

    const settings = await prisma.telegramBackupSettings.findFirst({
      orderBy: { createdAt: 'desc' },
    });

    if (!settings) {
      return NextResponse.json(
        {
          enabled: false,
          botToken: '',
          hasBotToken: false,
          chatId: '',
          backupTopicId: '',
          healthTopicId: '',
          schedule: 'daily',
          scheduleTime: '00:00',
          keepLastN: 7,
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    const { gdriveServiceAccountEnc: _gd, ...safe } = settings;
    return NextResponse.json(
      {
        ...safe,
        botToken: maskSecret(settings.botToken),
        hasBotToken: Boolean(settings.botToken),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    logError('[Telegram Settings] GET error:', error);
    return NextResponse.json({ error: 'Failed to get settings' }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

// POST - Update Telegram settings atomically (preserves existing masked token & Phase 38 columns)
export async function POST(request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json();
    const {
      enabled,
      botToken: rawToken,
      chatId,
      backupTopicId,
      healthTopicId,
      schedule,
      scheduleTime,
      keepLastN,
    } = body;

    const existing = await prisma.telegramBackupSettings.findFirst({
      orderBy: { createdAt: 'desc' },
    });

    const incomingToken = typeof rawToken === 'string' ? rawToken.trim() : '';
    const botToken =
      incomingToken && !incomingToken.includes('••••') && incomingToken !== '********'
        ? incomingToken
        : existing?.botToken ?? '';

    if (enabled && (!botToken || !chatId)) {
      return NextResponse.json(
        { error: 'Bot token and chat ID are required when enabled' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const data = {
      enabled: Boolean(enabled),
      botToken,
      chatId: typeof chatId === 'string' ? chatId.trim() : '',
      backupTopicId: backupTopicId || null,
      healthTopicId: healthTopicId || null,
      schedule: schedule || 'daily',
      scheduleTime: scheduleTime || '00:00',
      keepLastN: Number(keepLastN) || 7,
    };

    const settings = await prisma.$transaction(async (tx) => {
      if (existing) {
        return tx.telegramBackupSettings.update({ where: { id: existing.id }, data });
      }
      return tx.telegramBackupSettings.create({ data });
    });

    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'UPDATE_TELEGRAM_SETTINGS',
      description: 'تحديث إعدادات تيليجرام للنسخ الاحتياطي',
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    const { gdriveServiceAccountEnc: _gd, ...safe } = settings;
    return NextResponse.json(
      {
        success: true,
        settings: {
          ...safe,
          botToken: maskSecret(settings.botToken),
          hasBotToken: Boolean(settings.botToken),
        },
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    logError('[Telegram Settings] POST error:', error);
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
