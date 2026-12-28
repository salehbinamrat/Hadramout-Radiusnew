import { z, parseBody } from '@/lib/parse-body';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { EmailService } from '@/server/services/notifications/email.service';
import { requirePermission } from '@/server/middleware/api-auth';

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const parsed = await parseBody(request,z.object({email:z.string().trim().max(254).email()}));
    if (parsed.error) return parsed.error;
    const result = await EmailService.sendTest(parsed.data.email);

    if (result.success) {
      return NextResponse.json({
        success: true,
        message: 'قبل خادم البريد رسالة الاختبار.',
        warning: result.warning,
        messageId: result.messageId,
      });
    } else {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
        },
        { status: 500 }
      );
    }
  } catch (error: unknown) {
    logError('Test email error:', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json(
      { success: false, error: 'تعذّر تأكيد إرسال رسالة الاختبار.' },
      { status: 500 }
    );
  }
}
