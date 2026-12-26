import { getErrorMessage } from '@/lib/error-utils';
import { NextResponse } from 'next/server';
import { getPublicVapidKey } from '@/server/services/push-notification.service';

export async function GET() {
  try {
    return NextResponse.json({
      success: true,
      publicKey: getPublicVapidKey(),
    });
  } catch (error: unknown) {
    return NextResponse.json({ success: false, error: getErrorMessage(error) }, { status: 503 });
  }
}