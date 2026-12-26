import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { secureRandomId } from '@/server/crypto/secure-random';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { encryptSecretIfConfigured } from '@/server/crypto/secret-vault';
import { logActivity } from '@/server/services/activity-log.service';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  try {
    const authCheck = await requirePermission('settings.view');
    if (!authCheck.authorized) return authCheck.response;

    const settings = await prisma.emailSettings.findFirst();
    
    if (!settings) {
      return NextResponse.json({
        enabled: false,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: '',
        smtpPassword: '',
        fromEmail: '',
        fromName: 'RADIUS Notification',
        notifyNewUser: true,
        notifyExpired: true,
        notifyInvoice: true,
        notifyPayment: true,
        reminderEnabled: true,
        reminderTime: '09:00',
        reminderDays: '7,3,1',
      });
    }

    // Don't send password to client
    const { smtpPassword: _smtpPassword, ...rest } = settings;
    return NextResponse.json({ ...rest, smtpPassword: '********' }, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    logError('Get email settings error:', error);
    return NextResponse.json(
      { error: 'Failed to get email settings', details: getErrorMessage(error) },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json();
    let {
      enabled,
      smtpHost,
      smtpPort,
      smtpSecure,
      smtpUser,
      smtpPassword,
      fromEmail,
      fromName,
      notifyNewUser,
      notifyExpired,
      notifyInvoice,
      notifyPayment,
      reminderEnabled,
      reminderTime,
      reminderDays,
    } = body;

    // Clean password - remove all whitespace (common issue with copy-paste)
    if (smtpPassword && smtpPassword !== '********') {
      smtpPassword = smtpPassword.replace(/\s+/g, '');
    }

    // Validation
    if (!smtpHost || !smtpPort || !smtpUser || !fromEmail) {
      return NextResponse.json(
        { error: 'Missing required fields' },
        { status: 400 }
      );
    }

    const existing = await prisma.emailSettings.findFirst();

    const data = {
      enabled: enabled ?? false,
      smtpHost,
      smtpPort: parseInt(smtpPort),
      smtpSecure: smtpSecure ?? false,
      smtpUser,
      fromEmail,
      fromName: fromName || 'RADIUS Notification',
      notifyNewUser: notifyNewUser ?? true,
      notifyExpired: notifyExpired ?? true,
      notifyInvoice: notifyInvoice ?? true,
      notifyPayment: notifyPayment ?? true,
      reminderEnabled: reminderEnabled ?? true,
      reminderTime: reminderTime || '09:00',
      reminderDays: reminderDays || '7,3,1',
    };

    // Only update password if it's not masked
    if (smtpPassword && smtpPassword !== '********') {
      Object.assign(data, { smtpPassword: encryptSecretIfConfigured(smtpPassword) ?? smtpPassword });
    }

    let settings;
    if (existing) {
      settings = await prisma.emailSettings.update({
        where: { id: existing.id },
        data,
      });
    } else {
      // For new settings, password is required
      if (!smtpPassword || smtpPassword === '********') {
        return NextResponse.json(
          { error: 'SMTP password is required' },
          { status: 400 }
        );
      }

      settings = await prisma.emailSettings.create({
        data: {
          id: secureRandomId(),
          ...data,
          smtpPassword: encryptSecretIfConfigured(smtpPassword) ?? smtpPassword,
        },
      });
    }

    // Don't send password to client
    const { smtpPassword: _, ...rest } = settings;
    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'UPDATE_EMAIL_SETTINGS',
      description: 'تحديث إعدادات البريد الإلكتروني (SMTP)',
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    return NextResponse.json({ ...rest, smtpPassword: '********' }, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    logError('Save email settings error:', error);
    return NextResponse.json(
      { error: 'Failed to save email settings', details: getErrorMessage(error) },
      { status: 500 }
    );
  }
}
