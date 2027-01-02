import { Prisma, type PrismaClient } from '@prisma/client';

// Display evidence only. Never use this window to close, admit, bill or
// disconnect a session. Three missed five-minute accounting updates.
export const fallbackSeconds = 300 * 3;
export const receiptWindowMinutes = fallbackSeconds / 60;

export function windowSeconds(now:Date) {
  // The service is determined from central identities. A NAS need not
  // supply Framed-Protocol on each interim packet.
  return Prisma.sql`COALESCE((SELECT MIN(w.windowSeconds)
    FROM radius_windows w JOIN nas n ON n.id=w.routerId
    LEFT JOIN router_connections c ON c.routerId=n.id
    WHERE w.verifiedAt<=${now} AND (n.nasname=a.nasipaddress OR
      (c.routerId IS NULL AND n.ipAddress=a.nasipaddress))
    AND w.service=IF(EXISTS(SELECT 1 FROM hotspot_vouchers card WHERE card.code=a.username),'hotspot','pppoe')
    ),${fallbackSeconds})`;
}

export function receiptWindow(now = new Date(), seconds=fallbackSeconds) {
  return { gt: new Date(+now - seconds * 1000), lte: now };
}

// The DB stamps initial reception and proven cumulative progress in UTC. A NAS clock or a
// legacy row with no server receipt cannot establish current connectivity.
export function recentReceipt(now: Date) {

  return Prisma.sql`(a.receivedAt > TIMESTAMPADD(SECOND,-${windowSeconds(now)},${now}) AND a.receivedAt <= ${now}
    AND NOT EXISTS (SELECT 1 FROM nas origin JOIN session_observations cut ON cut.router_id=origin.id
      LEFT JOIN router_connections path ON path.routerId=origin.id
      WHERE (origin.nasname=a.nasipaddress OR path.routerId IS NULL AND origin.ipAddress=a.nasipaddress) AND cut.kind IN ('epoch','link-down') AND cut.read_at>=a.receivedAt))`;
}

export type ReceiptCounts = {
  opened: bigint; recent: bigint; lastReceipt: Date | null;
  minWindowSeconds?: bigint | null; maxWindowSeconds?: bigint | null;
};
export function receiptColumns(now: Date) {
  return Prisma.sql`COUNT(*) AS opened, COUNT(CASE WHEN ${recentReceipt(now)} THEN 1 END) AS recent,
    MIN(${windowSeconds(now)}) AS minWindowSeconds,
    MAX(${windowSeconds(now)}) AS maxWindowSeconds,
    MAX(CASE WHEN a.receivedAt <= ${now} THEN a.receivedAt END) AS lastReceipt`;
}

export function receiptSummary(row: ReceiptCounts) {
  const recent = Number(row.recent);
  const minWindowSeconds = row.opened ? Number(row.minWindowSeconds ?? fallbackSeconds) : null;
  const maxWindowSeconds = row.opened ? Number(row.maxWindowSeconds ?? fallbackSeconds) : null;
  return {
    recent, unconfirmed: Number(row.opened) - recent,
    lastReceipt: row.lastReceipt?.toISOString() ?? null,
    clockSource:'radacct.receivedAt',
    minWindowSeconds, maxWindowSeconds,
    windowMinutes: minWindowSeconds && minWindowSeconds===maxWindowSeconds ? minWindowSeconds/60 : null,
  };
}

// Read all authorized NAS in one snapshot. One router resuming accounting
// must not make its older rows (or another router) appear online.
export async function readNasReceipts(db: Pick<PrismaClient, '$queryRaw'>, ips: string[], now: Date) {
  if (!ips.length) return new Map<string, ReturnType<typeof receiptSummary>>();
  const rows = await db.$queryRaw<(ReceiptCounts & { ip: string })[]>`
    SELECT a.nasipaddress AS ip, ${receiptColumns(now)}
    FROM radacct a WHERE a.nasipaddress IN (${Prisma.join(ips)})
      AND a.acctstoptime IS NULL AND a.acctsessionid NOT LIKE 'mt-sync-%'
      AND a.acctsessionid NOT LIKE 'hs-sync-%' GROUP BY a.nasipaddress`;
  return new Map(rows.map(row => [row.ip, receiptSummary(row)]));
}
