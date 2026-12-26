import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import {
  getPushBroadcastHistory,
  getPushDashboardStats,
  sendTestPushToAdmin,
  sendWebPushBroadcast,
} from '@/server/services/push-notification.service';

const MAX_TITLE_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_PAYLOAD_BYTES = 3800; // RFC 8030 safe headroom under 4096-byte wire limit

export async function GET(request: NextRequest) {
  try {
    const authCheck = await requirePermission('notifications.manage');
    if (!authCheck.authorized) return authCheck.response;

    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action');
    const page = Number(searchParams.get('page') || '1');
    const limit = Number(searchParams.get('limit') || '20');

    if (action === 'stats') {
      const stats = await getPushDashboardStats();
      return NextResponse.json({ success: true, stats }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const history = await getPushBroadcastHistory(limit, page);
    return NextResponse.json({ success: true, ...history });
  } catch (error: unknown) {
    logError('[Push Send] GET error:', error);
    return NextResponse.json({ success: false, error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.strict);
    if (limited) {
      return NextResponse.json({ success: false, error: 'تم تجاوز الحد المسموح للإرسال. انتظر قليلاً ثم أعد المحاولة.' }, { status: 429 });
    }

    const authCheck = await requirePermission('notifications.manage');
    if (!authCheck.authorized) return authCheck.response;
    const session = authCheck.session;

    const body = await request.json();

    // Support sending a quick self-test push to the currently logged-in admin
    if (body?.action === 'test-self' || body?.testSelf === true) {
      const adminId = String((session.user as any)?.id || '');
      if (!adminId) {
        return NextResponse.json({ success: false, error: 'تعذر تحديد حساب المشرف الحالي.' }, { status: 400 });
      }
      const testResult = await sendTestPushToAdmin(adminId);
      if (testResult.total === 0) {
        return NextResponse.json({
          success: false,
          error: 'لم يتم العثور على اشتراك إشعارات نشط لحسابك على هذا المتصفح. فعّل الإشعارات أولاً عبر HTTPS موثوق.',
        }, { status: 400 });
      }
      return NextResponse.json({
        success: testResult.sent > 0,
        message: testResult.sent > 0
          ? `تم إرسال إشعار تجريبي بنجاح إلى ${testResult.sent} جهاز مسجّل لحسابك.`
          : 'فشل إرسال الإشعار التجريبي. تحقق من إعدادات VAPID وصلاحية الاشتراك.',
        stats: testResult,
      });
    }

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';

    if (!title || !message) {
      return NextResponse.json({ success: false, error: 'العنوان ونص الرسالة مطلوبان.' }, { status: 400 });
    }

    if (title.length > MAX_TITLE_LENGTH || message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({
        success: false,
        error: `تجاوز الحد المسموح للنص (العنوان بحد أقصى ${MAX_TITLE_LENGTH} حرفاً، والرسالة ${MAX_MESSAGE_LENGTH} حرفاً).`,
      }, { status: 400 });
    }

    const payloadBytes = Buffer.byteLength(JSON.stringify({ title, body: message, data: body.data || {} }), 'utf8');
    if (payloadBytes > MAX_PAYLOAD_BYTES) {
      return NextResponse.json({
        success: false,
        error: 'حجم حمولة الإشعار يتجاوز حد معيار Web Push (4 KB). يرجى تقصير النص.',
      }, { status: 413 });
    }

    const sentBy = (session.user as any)?.username || session.user?.name || session.user?.email || 'admin';
    const result = await sendWebPushBroadcast({
      title,
      body: message,
      type: body.type || 'broadcast',
      recipientRole: body.recipientRole || 'customer',
      targetType: body.targetType || 'all',
      targetIds: Array.isArray(body.targetIds) ? body.targetIds : [],
      sentBy,
      data: body.data || {},
    });

    if (result.total === 0) {
      return NextResponse.json({
        success: false,
        error: 'لا يوجد مستخدمون باشتراكات إشعارات نشطة ضمن الفئة المحددة.',
      }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      message: `تم إرسال الإشعار إلى ${result.sent} اشتراك (${result.failed} فشل)`,
      broadcast: result.broadcast,
      stats: {
        total: result.total,
        sent: result.sent,
        failed: result.failed,
      },
    });
  } catch (error: unknown) {
    logError('[Push Send] POST error:', error);
    return NextResponse.json({ success: false, error: getErrorMessage(error) }, { status: 500 });
  }
}