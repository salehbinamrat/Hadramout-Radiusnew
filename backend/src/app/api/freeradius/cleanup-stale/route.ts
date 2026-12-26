import { getErrorMessage } from '@/lib/error-utils';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';

const DEFAULT_STALE_NO_UPDATE_MINUTES = Number(process.env.RADIUS_STALE_SESSION_MINUTES || 10080); // 7 days default unless configured
const MIN_STALE_MINUTES = 15;
const MAX_STALE_MINUTES = 43200; // 30 days

/**
 * POST /api/freeradius/cleanup-stale
 * Close stale radacct sessions:
 *  1) Zero-traffic & zero-duration sessions open > 10 minutes
 *  2) Sessions with no acctupdatetime for >= staleMinutes (optional body param: 15..43200 min,
 *     or env RADIUS_STALE_SESSION_MINUTES; defaults to 7 days for safe backward compatibility).
 */
export async function POST(request: NextRequest) {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;

    try {
        let staleMinutes = Number.isFinite(DEFAULT_STALE_NO_UPDATE_MINUTES)
            ? Math.min(MAX_STALE_MINUTES, Math.max(MIN_STALE_MINUTES, Math.floor(DEFAULT_STALE_NO_UPDATE_MINUTES)))
            : 10080;

        try {
            const rawText = await request.text();
            if (rawText.trim()) {
                const body = JSON.parse(rawText);
                if (body?.staleMinutes !== undefined) {
                    const parsed = Number(body.staleMinutes);
                    if (!Number.isInteger(parsed) || parsed < MIN_STALE_MINUTES || parsed > MAX_STALE_MINUTES) {
                        return NextResponse.json(
                            { error: `مهلة الجلسات العالقة يجب أن تكون بين ${MIN_STALE_MINUTES} و ${MAX_STALE_MINUTES} دقيقة.` },
                            { status: 400 }
                        );
                    }
                    staleMinutes = parsed;
                }
            }
        } catch {
            return NextResponse.json({ error: 'صيغة JSON غير صالحة.' }, { status: 400 });
        }

        // 1. Close zero-traffic ghost sessions (> 10 min)
        const result = await prisma.$executeRaw`
            UPDATE radacct
            SET acctstoptime = NOW(),
                acctterminatecause = 'Stale-Session-Cleanup'
            WHERE acctstoptime IS NULL
              AND (acctsessiontime = 0 OR acctsessiontime IS NULL)
              AND (acctinputoctets = 0 OR acctinputoctets IS NULL)
              AND (acctoutputoctets = 0 OR acctoutputoctets IS NULL)
              AND acctstarttime < DATE_SUB(NOW(), INTERVAL 10 MINUTE)
        `;

        // 2. Close sessions with no interim-update for >= staleMinutes (e.g. NAS rebooted / lost Acct-Stop)
        const result2 = await prisma.$executeRaw`
            UPDATE radacct
            SET acctstoptime = NOW(),
                acctterminatecause = 'NAS-Reboot-Cleanup'
            WHERE acctstoptime IS NULL
              AND COALESCE(acctupdatetime, acctstarttime) < DATE_SUB(NOW(), INTERVAL ${staleMinutes} MINUTE)
        `;

        const cleaned = Number(result) + Number(result2);

        return NextResponse.json({
            success: true,
            message: `اكتمل التنظيف: تم إغلاق ${cleaned} جلسة عالقة`,
            cleanedStale: Number(result),
            cleanedOld: Number(result2),
            staleMinutes,
            total: cleaned,
        });
    } catch (err: unknown) {
        return NextResponse.json({ error: getErrorMessage(err) || 'Cleanup failed' }, { status: 500 });
    }
}
