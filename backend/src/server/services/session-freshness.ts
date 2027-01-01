import { Prisma, type PrismaClient } from '@prisma/client';

// Display evidence only. Never use this window to close, admit, bill or
// disconnect a session. Three missed five-minute accounting updates.
export const receiptWindowMinutes = 15;

export function receiptWindow(now = new Date()) {
  return { gt: new Date(+now - receiptWindowMinutes * 60_000), lte: now };
}

// The DB stamps initial reception and proven cumulative progress in UTC. A NAS clock or a
// legacy row with no server receipt cannot establish current connectivity.
export function recentReceipt(now: Date) {
  const { gt, lte } = receiptWindow(now);
  return Prisma.sql`(a.receivedAt > ${gt} AND a.receivedAt <= ${lte}
    AND NOT EXISTS (SELECT 1 FROM nas origin JOIN session_observations cut ON cut.router_id=origin.id
      LEFT JOIN router_connections path ON path.routerId=origin.id
      WHERE (origin.nasname=a.nasipaddress OR path.routerId IS NULL AND origin.ipAddress=a.nasipaddress) AND cut.kind IN ('epoch','link-down') AND cut.read_at>=a.receivedAt))`;
}

export type ReceiptCounts = { opened: bigint; recent: bigint; lastReceipt: Date | null };
export function receiptColumns(now: Date) {
  return Prisma.sql`COUNT(*) AS opened, COUNT(CASE WHEN ${recentReceipt(now)} THEN 1 END) AS recent,
    MAX(CASE WHEN a.receivedAt <= ${now} THEN a.receivedAt END) AS lastReceipt`;
}

export function receiptSummary(row: ReceiptCounts) {
  const recent = Number(row.recent);
  return {
    recent, unconfirmed: Number(row.opened) - recent,
    lastReceipt: row.lastReceipt?.toISOString() ?? null,
    windowMinutes: receiptWindowMinutes,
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
