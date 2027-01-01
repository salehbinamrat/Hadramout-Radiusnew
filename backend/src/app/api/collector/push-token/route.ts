import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { verifyCollector } from '@/server/auth/collector-auth';
import { registerCollectorPushToken, removeCollectorPushToken } from '@/server/services/fcm-push.service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/collector/push-token  — register the collector Flutter app's FCM token
 * DELETE /api/collector/push-token — send the single installation token in the JSON body
 */
export async function POST(req: NextRequest) {
  const collector = await verifyCollector(req);
  if (!collector) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const { token, platform } = (await req.json()) as { token?: string; platform?: string };
    if (typeof token !== 'string' || !token.trim() || token.length > 500) {
      return NextResponse.json({ success: false, error: 'token is required' }, { status: 400 });
    }
    await registerCollectorPushToken(collector.id, token, platform || 'android');
    return NextResponse.json({ success: true });
  } catch {
    logError('[Collector push-token] register failed');
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const collector = await verifyCollector(req);
  if (!collector) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json().catch(() => null);
    const token = typeof body?.token === 'string' ? body.token : new URL(req.url).searchParams.get('token');
    if (!token?.trim() || token.length > 500) return NextResponse.json({ success: false }, { status: 400 });
    const removed = await removeCollectorPushToken(collector.id, token);
    return NextResponse.json({ success: true, removed });
  } catch {
    logError('[Collector push-token] remove failed');
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
