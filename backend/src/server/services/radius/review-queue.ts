import type { PrismaClient } from '@prisma/client';
import { recentReceipt, windowSeconds } from '../session-freshness';

// Global review only. Neither the username nor the caller MAC is returned.
// An ambiguous source is deliberately left unassigned for manual inspection.
export async function reviewQueue(db: PrismaClient, after: bigint, now = new Date()) {
  const records = await db.$queryRaw<
    Array<{
      id: bigint;
      routerId: string | null;
      router: string | null;
      network: string | null;
      service: string;
      opened: Date | null;
      last: Date | null;
      input: bigint | null;
      output: bigint | null;
      seconds: number | null;
      epoch: Date | null;
      down: Date | null;
      restored: number;
      reviewAfter: Date | null;
      enabled: number;
      lastAttempt: Date | null;
      timeout: bigint;
      card: number;
    }>
  >`
    SELECT a.radacctid AS id, n.id AS routerId,n.name AS router,net.name AS network,
      IF(v.id IS NULL,'PPPoE','HotSpot') AS service, v.id IS NOT NULL AS card,
      a.acctstarttime AS opened,a.receivedAt AS last,a.acctinputoctets AS input,a.acctoutputoctets AS output,
      a.acctsessiontime AS seconds,cut.read_at AS epoch,loss.read_at AS down,lease.read_at AS lastAttempt,
      EXISTS(SELECT 1 FROM session_observations proof WHERE proof.router_id=n.id AND
        proof.kind IN ('acct-insert','acct-update','acct-stop') AND proof.read_at>loss.read_at
        AND proof.read_at<=${now}) AS restored,
      n.isActive=1 AND n.authMode='radius' AS enabled,
      TIMESTAMPADD(SECOND, GREATEST(900,COALESCE(a.acctinterval,0)*3,
        COALESCE((SELECT MAX(w.windowSeconds) FROM radius_windows w WHERE w.routerId=n.id),0)),
        GREATEST(a.receivedAt, a.acctstarttime, COALESCE(a.acctupdatetime,a.acctstarttime))) AS reviewAfter,
      ${windowSeconds(now)} AS timeout
    FROM radacct a LEFT JOIN hotspot_vouchers v ON v.code=a.username
    LEFT JOIN nas n ON n.nasname=a.nasipaddress AND NOT EXISTS (
      SELECT 1 FROM nas x LEFT JOIN router_connections c ON c.routerId=x.id
      WHERE x.id<>n.id AND (x.nasname=a.nasipaddress OR (c.routerId IS NULL AND x.ipAddress=a.nasipaddress)))
    LEFT JOIN radius_members m ON m.routerId=n.id LEFT JOIN radius_networks net ON net.id=m.networkId
    LEFT JOIN session_observations cut ON cut.router_id=n.id AND cut.kind='epoch'
    LEFT JOIN session_observations loss ON loss.router_id=n.id AND loss.kind='link-down'
    LEFT JOIN session_observations lease ON lease.router_id=n.id AND lease.kind='review-lease'
    WHERE a.acctstoptime IS NULL AND a.radacctid>${after}
      AND a.acctsessionid NOT LIKE 'mt-sync-%' AND a.acctsessionid NOT LIKE 'hs-sync-%'
      AND (a.receivedAt IS NULL OR NOT ${recentReceipt(now)})
    ORDER BY a.radacctid LIMIT 51`;
  const rows = records.slice(0, 50).map((r) => {
    const changed = !r.routerId || !r.last || r.last > now || !!(r.epoch && r.epoch >= r.last);
    const ready = !!r.enabled && !!r.reviewAfter && r.reviewAfter < now;
    const lost = r.down && r.last && r.down >= r.last;
    return {
      id: String(r.id),
      router: r.router,
      network: r.network,
      routerId: r.routerId,
      service: r.service,
      held: !!r.card,
      ageSeconds: r.last && r.last <= now ? Math.floor((+now - +r.last) / 1000) : null,
      reviewAfter: r.reviewAfter,
      opened: r.opened,
      last: r.last,
      lastAttempt: r.lastAttempt,
      windowSeconds: Number(r.timeout),
      seconds: r.seconds?.toString() ?? null,
      input: r.input?.toString() ?? null,
      output: r.output?.toString() ?? null,
      reason: changed
        ? 'تحتاج هوية الجهاز أو الإيصال إلى مراجعة'
        : !r.enabled
          ? 'الراوتر غير مفعّل للمطابقة المركزية'
          : !ready
            ? 'بانتظار اكتمال مهلة المطابقة'
        : lost
          ? r.restored
            ? 'عاد الربط دون إيصال جديد لهذه الجلسة'
            : 'بانتظار إثبات عودة محاسبة الراوتر'
          : 'تجاوز مهلة التحديث',
      reviewable: ready && !changed && (!lost || !!r.restored),
    };
  });
  const routers = await db.router.findMany({
    where: { isActive: true, authMode: 'radius' },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  return { rows, routers, more: records.length > 50, measuredAt: now.toISOString() };
}
