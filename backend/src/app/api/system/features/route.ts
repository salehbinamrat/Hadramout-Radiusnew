import { NextResponse } from 'next/server';
import { getAppVersion } from '@/server/app-version';

export const dynamic = 'force-dynamic';

/**
 * GET /api/system/features
 * Single source of truth for active vs policy-disabled modules across Web & Flutter apps.
 * Allows clients to hide/disable retired features cleanly without triggering HTTP 410 errors.
 */
export async function GET() {
  return NextResponse.json(
    {
      success: true,
      version: process.env.APP_VERSION || getAppVersion(),
      timezone: 'Asia/Aden',
      features: {
        hotspot: true,
        pppoe: true,
        freeradius: true,
        mikrotik: true,
        starlink: true,
        airmax: true,
        olt: true,
        billing: true,
        manualPayments: true,
        agents: true,
        collectors: true,
        technicians: true,
        evoucher: true,
        referrals: true,
        whatsapp: true,
        telegram: true,
        email: true,
        pushNotifications: true,
        // Policy-disabled modules (HTTP 410 Gone, historical data preserved)
        tickets: false,
        attendance: false,
        shifts: false,
        liveTracking: false,
        fiberCables: false,
        legacyIndonesianGateways: false,
      },
    },
    {
      headers: {
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
      },
    },
  );
}
