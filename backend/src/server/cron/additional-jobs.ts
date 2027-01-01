import { getErrorMessage } from '@/lib/error-utils';
import { logInfo } from '@/server/logger';
/**
 * Cron jobs tambahan — hotspot_sync, agent_sales, session_monitor, pppoe_session_sync
 *
 * Implementasi 4 job yang sebelumnya hanya placeholder "not yet implemented".
 */
import { prisma } from '@/server/db/client';
import { listPppActiveStrict } from '@/server/services/mikrotik/active-sessions.service';
import { openAccountingSummary, pppoeGraceMinutes, reconcilePppoeSessions, type PppoeSyncOptions } from '@/server/services/radius/pppoe-session-sync';
import { storeSessionObservations } from '@/server/services/session-sync-report';
export { runHotspotSync, runVoucherStatusSync } from './voucher-minute';

export { runAgentSales } from '../finance/agent-recovery';

// ─── session_monitor ────────────────────────────────────────────────────────
/**
 * Monitor sesi mencurigakan:
 *   - Sesi di radacct dengan acctstoptime IS NULL tapi user sudah isolated/suspended
 *   - Accounting candidates using server receipts and interim intervals
 *   - Sesi dengan username yang tidak ada di pppoe_users (orphan)
 *   - Log ke cron_history untuk alert admin
 */
export async function runSessionMonitor(): Promise<{ suspicious: number; stale: number; orphaned: number; errors: string[] }> {
  const errors: string[] = [];
  try {
    // 1. Sesi aktif (acctstoptime IS NULL) dari user yang sudah isolated/suspended
    const suspiciousSessions = await prisma.radacct.findMany({
      where: {
        acctstoptime: null,
        username: {
          in: (await prisma.pppoeUser.findMany({
            where: { status: { in: ['isolated', 'suspended'] } },
            select: { username: true },
          })).map(u => u.username),
        },
      },
      select: { radacctid: true, username: true, nasipaddress: true, acctstarttime: true },
      take: 50,
    });

    // Match the manual review count. Monitoring never fabricates Stops.
    const staleSessions = Number((await openAccountingSummary(prisma, pppoeGraceMinutes(undefined, 10080))).candidates);

    // 3. Sesi orphan — username di radacct tidak ada di pppoe_users maupun hotspot_vouchers
    const activeUsernames = await prisma.radacct.findMany({
      where: { acctstoptime: null },
      select: { username: true },
      distinct: ['username'],
    });

    const orphanedSessions: { radacctid: BigInt; username: string }[] = [];
    if (activeUsernames.length > 0) {
      const [knownPppoeUsers, knownVouchers] = await Promise.all([
        prisma.pppoeUser.findMany({
          where: { username: { in: activeUsernames.map(u => u.username) } },
          select: { username: true },
        }),
        prisma.hotspotVoucher.findMany({
          where: { code: { in: activeUsernames.map(u => u.username) } },
          select: { code: true },
        }),
      ]);
      const knownUsers = new Set([
        ...knownPppoeUsers.map(u => u.username),
        ...knownVouchers.map(v => v.code),
      ]);

      const orphanUsernames = activeUsernames
        .map(u => u.username)
        .filter(u => !knownUsers.has(u));

      if (orphanUsernames.length > 0) {
        const orphanDb = await prisma.radacct.findMany({
          where: {
            acctstoptime: null,
            username: { in: orphanUsernames },
          },
          select: { radacctid: true, username: true },
          take: 50,
        });
        orphanedSessions.push(...orphanDb.map(s => ({ radacctid: s.radacctid, username: s.username })));

        // An absent account is an alert, not an Accounting-Stop.
      }
    }

    // Log summary
    if (suspiciousSessions.length > 0) {
      logInfo(`[SESSION_MONITOR] ${suspiciousSessions.length} suspicious sessions (user isolated/suspended but still active)`);
    }
    if (staleSessions > 0) {
      logInfo(`[SESSION_MONITOR] ${staleSessions} idle accounting candidates — review required`);
    }
    if (orphanedSessions.length > 0) {
      logInfo(`[SESSION_MONITOR] ${orphanedSessions.length} orphaned sessions (not registered) — review required`);
    }

    return {
      suspicious: suspiciousSessions.length,
      stale: staleSessions,
      orphaned: orphanedSessions.length,
      errors,
    };
  } catch (error: unknown) {
    errors.push(getErrorMessage(error) || 'Unknown error');
    return { suspicious: 0, stale: 0, orphaned: 0, errors };
  }
}

// ─── pppoe_session_sync ─────────────────────────────────────────────────────
export async function runPppoeSessionSync(options?: PppoeSyncOptions) {
  const scheduled=!options?.routerIds;
  let reviewFailed = false;
  if (scheduled) {
    const {scheduleReconciliation}=await import('../services/radius/scheduled-review');
    try { await scheduleReconciliation(); } catch { reviewFailed = true; }
    const eligible = await prisma.$queryRaw<{routerId:string}[]>`
      SELECT DISTINCT n.id AS routerId FROM nas n
      JOIN session_observations proof ON proof.router_id=n.id
      LEFT JOIN router_connections path ON path.routerId=n.id
      WHERE n.isActive=1 AND n.authMode='radius' AND n.username<>'' AND n.password<>''
        AND (path.routerId IS NULL OR (path.service IN ('ppp','both') AND path.source=n.nasname))
        AND proof.kind IN ('acct-insert','acct-update','acct-stop') AND proof.read_at<=UTC_TIMESTAMP(3)
        AND NOT EXISTS (SELECT 1 FROM session_observations cut WHERE cut.router_id=n.id
          AND cut.kind IN ('epoch','link-down') AND cut.read_at>=proof.read_at)`;
    options = {...options, routerIds:eligible.map(r=>r.routerId)};
  }
  const result = await reconcilePppoeSessions(prisma, id => listPppActiveStrict(id, false), options);
  if (reviewFailed) result.errors.push('تعذّر استكمال المطابقة الدورية لبعض الأجهزة.');
  // Manual sync stores its combined RADIUS and live-only samples in the route.
  if (scheduled && result.routers.length) {
    try {
      await storeSessionObservations('pppoe', result.routers);
    } catch {
      result.errors.push('تعذّر حفظ وقت آخر رصد للأجهزة.');
    }
  }
  return result;
}
