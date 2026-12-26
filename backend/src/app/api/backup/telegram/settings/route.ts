import { getErrorMessage } from '@/lib/error-utils';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client';
import { getCurrentTimezone, refreshTimezoneFromDB } from '@/lib/timezone';
import { nextScheduledRun } from '@/server/cron/telegram-backup';
import { encryptGdriveSecret, parseServiceAccount } from '@/server/services/backup-gdrive';
import { resolveTelegramBaseUrl } from '@/server/services/notifications/telegram.service';
import { formatInTimeZone } from 'date-fns-tz';

const VALID_SCHEDULES = new Set(['daily', '12h', '6h', 'weekly']);
const VALID_SCOPES = new Set(['full', 'critical']);

function maskSecret(token: string | null | undefined): string {
  if (!token) return '';
  if (token.length <= 10) return '••••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

// GET - Get backup schedule, Telegram & Google Drive settings (secrets masked)
export async function GET(_request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;

    await refreshTimezoneFromDB().catch(() => {});
    const tz = getCurrentTimezone();

    const settings = await prisma.telegramBackupSettings.findFirst({
      orderBy: { createdAt: 'desc' },
    });

    if (!settings) {
      const next = nextScheduledRun(new Date(), 'daily', '02:00', tz);
      return NextResponse.json(
        {
          success: true,
          settings: {
            enabled: false,
            autoLocalEnabled: true,
            backupScope: 'full',
            botToken: '',
            hasBotToken: false,
            chatId: '',
            backupTopicId: '',
            healthTopicId: '',
            telegramApiBase: '',
            schedule: 'daily',
            scheduleTime: '02:00',
            keepLastN: 7,
            keepWeekly: 4,
            keepMonthly: 3,
            gdriveEnabled: false,
            gdriveFolderId: '',
            hasGdriveCredentials: false,
            gdriveKeepLastN: 14,
            timezone: tz,
            nextScheduledRun: next.toISOString(),
            nextScheduledRunLabel: formatInTimeZone(next, tz, 'yyyy-MM-dd HH:mm'),
          },
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const next = nextScheduledRun(new Date(), settings.schedule, settings.scheduleTime, tz);
    return NextResponse.json(
      {
        success: true,
        settings: {
          id: settings.id,
          enabled: settings.enabled,
          autoLocalEnabled: settings.autoLocalEnabled,
          backupScope: settings.backupScope || 'full',
          botToken: maskSecret(settings.botToken),
          hasBotToken: Boolean(settings.botToken),
          chatId: settings.chatId,
          backupTopicId: settings.backupTopicId || '',
          healthTopicId: settings.healthTopicId || '',
          telegramApiBase: settings.telegramApiBase || '',
          schedule: settings.schedule,
          scheduleTime: settings.scheduleTime,
          keepLastN: settings.keepLastN,
          keepWeekly: settings.keepWeekly,
          keepMonthly: settings.keepMonthly,
          gdriveEnabled: settings.gdriveEnabled,
          gdriveFolderId: settings.gdriveFolderId || '',
          hasGdriveCredentials: Boolean(settings.gdriveServiceAccountEnc),
          gdriveKeepLastN: settings.gdriveKeepLastN,
          timezone: tz,
          nextScheduledRun: next.toISOString(),
          nextScheduledRunLabel: formatInTimeZone(next, tz, 'yyyy-MM-dd HH:mm'),
          updatedAt: settings.updatedAt,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json();
    const existing = await prisma.telegramBackupSettings.findFirst({ orderBy: { createdAt: 'desc' } });

    const enabled = Boolean(body.enabled);
    const autoLocalEnabled = body.autoLocalEnabled !== undefined ? Boolean(body.autoLocalEnabled) : (existing?.autoLocalEnabled ?? true);
    const backupScope = VALID_SCOPES.has(body.backupScope) ? body.backupScope : (existing?.backupScope ?? 'full');
    const schedule = VALID_SCHEDULES.has(body.schedule) ? body.schedule : (existing?.schedule ?? 'daily');
    const scheduleTime = typeof body.scheduleTime === 'string' && /^\d{1,2}:\d{2}$/.test(body.scheduleTime.trim())
      ? body.scheduleTime.trim()
      : (existing?.scheduleTime ?? '02:00');
    const keepLastN = Math.max(1, Math.min(365, Number(body.keepLastN ?? existing?.keepLastN ?? 7) || 7));
    const keepWeekly = Math.max(0, Math.min(52, Number(body.keepWeekly ?? existing?.keepWeekly ?? 4) || 0));
    const keepMonthly = Math.max(0, Math.min(36, Number(body.keepMonthly ?? existing?.keepMonthly ?? 3) || 0));

    // Preserve existing botToken if client sends blank or masked value
    const incomingToken = typeof body.botToken === 'string' ? body.botToken.trim() : '';
    const botToken = incomingToken && !incomingToken.includes('••••') ? incomingToken : (existing?.botToken ?? '');
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : (existing?.chatId ?? '');
    const backupTopicId = typeof body.backupTopicId === 'string' ? (body.backupTopicId.trim() || null) : (existing?.backupTopicId ?? null);
    const healthTopicId = typeof body.healthTopicId === 'string' ? (body.healthTopicId.trim() || null) : (existing?.healthTopicId ?? null);
    const rawApiBase = typeof body.telegramApiBase === 'string' ? (body.telegramApiBase.trim() || null) : (existing?.telegramApiBase ?? null);
    const telegramApiBase = rawApiBase ? resolveTelegramBaseUrl(rawApiBase) : null;

    if (enabled && (!botToken || !chatId)) {
      return NextResponse.json(
        { success: false, error: 'رمز البوت (Bot Token) ومعرف المحادثة (Chat ID) مطلوبان عند تفعيل تيليجرام.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    // Google Drive settings
    const gdriveEnabled = body.gdriveEnabled !== undefined ? Boolean(body.gdriveEnabled) : (existing?.gdriveEnabled ?? false);
    const gdriveFolderId = typeof body.gdriveFolderId === 'string' ? (body.gdriveFolderId.trim() || null) : (existing?.gdriveFolderId ?? null);
    const gdriveKeepLastN = Math.max(1, Math.min(365, Number(body.gdriveKeepLastN ?? existing?.gdriveKeepLastN ?? 14) || 14));

    let gdriveServiceAccountEnc = existing?.gdriveServiceAccountEnc ?? null;
    if (typeof body.gdriveServiceAccountJson === 'string' && body.gdriveServiceAccountJson.trim()) {
      // Validate Service Account JSON before encrypting and storing
      parseServiceAccount(body.gdriveServiceAccountJson.trim());
      gdriveServiceAccountEnc = encryptGdriveSecret(body.gdriveServiceAccountJson.trim());
    }

    if (gdriveEnabled && (!gdriveFolderId || !gdriveServiceAccountEnc)) {
      return NextResponse.json(
        { success: false, error: 'مطلوب معرف المجلد وملف Service Account JSON عند تفعيل Google Drive.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const data = {
      enabled,
      autoLocalEnabled,
      backupScope,
      botToken,
      chatId,
      backupTopicId,
      healthTopicId,
      telegramApiBase,
      schedule,
      scheduleTime,
      keepLastN,
      keepWeekly,
      keepMonthly,
      gdriveEnabled,
      gdriveFolderId,
      gdriveServiceAccountEnc,
      gdriveKeepLastN,
    };

    const settings = await prisma.$transaction(async (tx) => {
      if (existing) {
        return tx.telegramBackupSettings.update({ where: { id: existing.id }, data });
      }
      return tx.telegramBackupSettings.create({ data });
    });

    await refreshTimezoneFromDB().catch(() => {});
    const tz = getCurrentTimezone();
    const next = nextScheduledRun(new Date(), settings.schedule, settings.scheduleTime, tz);

    return NextResponse.json(
      {
        success: true,
        settings: {
          ...settings,
          botToken: maskSecret(settings.botToken),
          hasBotToken: Boolean(settings.botToken),
          gdriveServiceAccountEnc: undefined,
          hasGdriveCredentials: Boolean(settings.gdriveServiceAccountEnc),
          timezone: tz,
          nextScheduledRun: next.toISOString(),
          nextScheduledRunLabel: formatInTimeZone(next, tz, 'yyyy-MM-dd HH:mm'),
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
