import { logError, logWarn } from '@/server/logger';
import { disconnectSessions, sessionFields } from '@/server/services/radius/verified-disconnect';
import { dispatchAfterAccounting } from '@/server/services/radius/accounting-dispatch';
import { after, NextRequest, NextResponse } from "next/server";
import { rejectNonLocal } from '@/server/middleware/internal-only';
import { prisma } from "@/server/db/client";
import { isIP } from "node:net";
import { sendDisconnectRequest } from "@/server/services/radius/coa.service";
import { readVoucherUsageSnapshot } from "@/server/services/radius/radacct-retention";
import {
  storedUsageDurationToSeconds,
  toNonNegativeBigInt,
} from "@/lib/radius-quota";

/**
 * RADIUS Accounting Hook — Hadramout RADIUS (P0 Idempotent 64-bit Engine)
 * Called by FreeRADIUS REST module for every accounting packet:
 *  - Start, Interim-Update (Alive), Stop
 *
 * Aggregates usage idempotently using 64-bit BigInt (octets + gigawords) and
 * enforces voucher quota/duration limits in real time via CoA Disconnect.
 */
export async function POST(request: NextRequest) {
  const blocked = rejectNonLocal(request);
  if (blocked) return blocked;

  try {
    const body = await request.json();
    if (body?.traceVersion === '1' && typeof body.username === 'string') {
      body.username = decodeURIComponent(body.username);
      const { linkAccounting } = await import('@/server/services/radius/attempts');
      await linkAccounting(prisma,body);
    }
    const {
      username,
      statusType,
    } = body;

    if (!username || !statusType) {
      return new NextResponse(null, { status: 204 });
    }

    const normalizedStatus = String(statusType).toLowerCase();

    // The traced site has already persisted SQL accounting. A slow or lost
    // Disconnect response must not delay the NAS Accounting-Response.
    const traced = body.traceVersion === '1';
    const retryPause = async () => {
      const { retryPausedSession } = await import('@/server/services/voucher-access');
      await retryPausedSession(username);
    };
    const checkPause = async () => {
      if (traced) after(() => dispatchAfterAccounting('pause:' + username, retryPause));
      else await retryPause();
    };
    if (normalizedStatus === "start") {
      const held = await prisma.hotspotVoucher.findUnique({where:{code:username},select:{pausedAt:true}});
      if (held?.pausedAt) {
        await checkPause();
      }
      return new NextResponse(null, { status: 204 });
    }

    if (
      normalizedStatus === "stop" ||
      normalizedStatus === "interim-update" ||
      normalizedStatus === "alive"
    ) {
      // Check if this username belongs to a limited hotspot voucher
      const voucher = await prisma.hotspotVoucher.findUnique({
        where: { code: username },
        select: {
          id: true,
          code: true, routerId:true, createdAt:true,
          status: true, cancelledAt: true, retiredAt:true, pausedAt: true, pauseRevision: true,
          updatedAt: true,
          profile: {
            select: {
              usageQuota: true,
              updatedAt: true,
              usageDuration: true,
              usageDurationUnit: true,
            },
          },
        },
      });

      if(voucher?.retiredAt && normalizedStatus==='stop' && traced) await checkPause();
      if (voucher?.pausedAt && !voucher.retiredAt && normalizedStatus === 'stop' && body.traceVersion === '1' &&
          typeof body.nasIp === 'string' && isIP(body.nasIp) === 4 &&
          typeof body.uniqueSessionId === 'string' && /^[0-9a-f]{32}$/i.test(body.uniqueSessionId)) {
        // Accounting timestamps from FreeRADIUS can have whole-second precision.
        // Reject a delayed Stop from a previous pause, even after all other rows closed.
        // Recheck the live router assignment and pause revision in the same write.
        await prisma.$executeRaw`
          UPDATE hotspot_vouchers v
          JOIN radacct r ON r.acctuniqueid=${body.uniqueSessionId}
            AND BINARY r.username=BINARY v.code AND r.nasipaddress=${body.nasIp}
          JOIN nas n ON n.nasname=r.nasipaddress OR n.ipAddress=r.nasipaddress
          SET v.disconnectState='confirmed'
          WHERE v.id=${voucher.id} AND BINARY v.code=BINARY ${username}
            AND v.pausedAt=${voucher.pausedAt} AND v.pauseRevision=${voucher.pauseRevision}
            AND v.retired_at IS NULL AND v.pauseAttempt IS NULL AND v.disconnectState IN ('pending','awaiting_stop')
            AND n.isActive=1 AND n.authMode='radius'
            AND NOT EXISTS (SELECT 1 FROM nas other WHERE other.id<>n.id
              AND (other.nasname=r.nasipaddress OR other.ipAddress=r.nasipaddress))
            AND EXISTS (SELECT 1 FROM voucher_nas_access av WHERE av.voucherId=v.id AND av.routerId=n.id)
            AND r.acctstarttime>=v.createdAt AND r.acctstoptime BETWEEN r.acctstarttime AND UTC_TIMESTAMP(3)
            AND (r.acctupdatetime IS NULL OR r.acctupdatetime BETWEEN r.acctstarttime AND r.acctstoptime)
            AND (r.acctstoptime>=v.pausedAt OR
              (MICROSECOND(r.acctstoptime)=0 AND
               r.acctstoptime=TIMESTAMPADD(MICROSECOND,-MICROSECOND(v.pausedAt),v.pausedAt)))
            AND r.acctsessionid<>'' AND r.acctsessionid NOT LIKE 'hs-sync-%'
            AND r.acctsessionid NOT LIKE 'mt-sync-%'
            AND r.acctterminatecause NOT IN ('NAS-Reboot','NAS-Reboot-Cleanup','Stale-Session-Cleanup','Session-Timeout-Cron')
            AND NOT EXISTS (SELECT 1 FROM radacct a WHERE a.username=v.code AND a.acctstoptime IS NULL)`;
      }
      if (voucher?.pausedAt && normalizedStatus !== 'stop') {
        await checkPause();
        return new NextResponse(null, {status:204});
      }
      // A late Stop may finish a pause receipt above. It cannot change
      // a withdrawn, cancelled, disabled or frozen card to EXPIRED.
      if (voucher && !voucher.pausedAt && !voucher.retiredAt && !voucher.cancelledAt &&
          ['WAITING','ACTIVE','SOLD','EXPIRED'].includes(voucher.status)) {
        const quotaLimit =
          voucher.profile.usageQuota !== null && voucher.profile.usageQuota !== undefined
            ? toNonNegativeBigInt(voucher.profile.usageQuota)
            : null;
        const durationLimit = storedUsageDurationToSeconds(
          voucher.profile.usageDuration,
          voucher.profile.usageDurationUnit,
        );

        if ((quotaLimit !== null && quotaLimit > 0n) || (durationLimit !== null && durationLimit > 0)) {
          // FreeRADIUS SQL has already persisted the cumulative counters.
          const { liveUsage: totals, archivedUsage } = await readVoucherUsageSnapshot(voucher.code);
          const cumulativeBytes = totals.totalBytes + archivedUsage.archivedTotalBytes;
          const cumulativeDuration = totals.totalSessionTimeSeconds + archivedUsage.archivedSessionTime;
          const quotaExhausted = quotaLimit !== null && quotaLimit > 0n && cumulativeBytes >= quotaLimit;
          const durationExhausted =
            durationLimit !== null && durationLimit > 0 && cumulativeDuration >= durationLimit;

          if (quotaExhausted || durationExhausted) {

            // Compare the card and profile versions used by the usage decision.
            // A concurrent renewal must not be overwritten by stale accounting.
            const expiryWhere = { id: voucher.id, status: voucher.status, updatedAt: voucher.updatedAt,
              profile: { updatedAt: voucher.profile.updatedAt } };
            if (voucher.status === 'EXPIRED') {
              // Retry CoA for already-expired cards without rewriting their status.
              const current = await prisma.hotspotVoucher.findFirst({ where: expiryWhere, select: { id: true } });
              if (!current) return NextResponse.json({ error: 'Voucher changed; retry accounting' }, { status: 503 });
            } else {
              const updated = await prisma.hotspotVoucher.updateMany({
                where: expiryWhere,
                data: { status: 'EXPIRED' },
              });
              if (updated.count !== 1) return NextResponse.json({ error: 'Voucher changed; retry accounting' }, { status: 503 });
            }

            // EXPIRED plus an open accounting row is a persistent job. Stop
            // can consume the last byte while another seat is still live.
            // The minute worker recovers the same job if this callback dies.
            {
              const enforceExpiry = async () => {
                const sessions = await prisma.radacct.findMany({
                  where: { username: voucher.code, acctstoptime: null },
                  orderBy: { radacctid: 'asc' }, select: sessionFields,
                });
                const acknowledged = await disconnectSessions({
                  expiry: true, voucherId: voucher.id, username: voucher.code, routerId: voucher.routerId, createdAt: voucher.createdAt,
                }, sendDisconnectRequest, async () => {
                  if (await prisma.pppoeUser.findUnique({ where: { username: voucher.code }, select: { id: true } }))
                    return false;
                  const current = await prisma.hotspotVoucher.findFirst({
                    where: { id: voucher.id, code: voucher.code, routerId: voucher.routerId,
                      status: 'EXPIRED', pausedAt: null, retiredAt:null, createdAt:voucher.createdAt, pauseRevision:voucher.pauseRevision, profile: { updatedAt: voucher.profile.updatedAt } },
                    select: { code: true },
                  });
                  return current?.code === voucher.code;
                }, sessions);
                const unconfirmed = sessions.length - acknowledged;
                if (unconfirmed) {
                  logWarn(`[ACCOUNTING] Disconnect unconfirmed for ${unconfirmed} session(s); next interim can retry`);
                  return false;
                }
                return true;
              };
              if (traced) {
                after(() => dispatchAfterAccounting('quota:' + voucher.id, enforceExpiry));
              } else if (!await enforceExpiry()) {
                return NextResponse.json({ error: 'Disconnect not confirmed' }, { status: 503 });
              }
            }
          }
        }
      }
    }

    return new NextResponse(null, { status: 204 });
  } catch {
    logError('[ACCOUNTING] تعذر التحقق من الاستهلاك');
    return NextResponse.json({ error: "Accounting verification unavailable" }, { status: 503 });
  }
}
