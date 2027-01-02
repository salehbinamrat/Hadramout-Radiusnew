import { Prisma, type PrismaClient } from '@prisma/client';
import type { OperatorScope } from '@/server/auth/tenant-scope';
import { sessionSource } from './radius/session-page';
import { recentReceipt, receiptColumns, receiptSummary, type ReceiptCounts } from './session-freshness';

// Reuse the accounting ledger's NAS, account and operator predicates. Only
// display queries filter by receipt time. Historical exports keep every row.
export function displaySessionSource(...args: Parameters<typeof sessionSource>) {
  const source = sessionSource(...args);
  return args[5]?.mode === 'history' ? source : Prisma.sql`${source} AND ${recentReceipt(new Date())}`;
}

export async function readLiveSessionCounts(db: PrismaClient, scope: OperatorScope, routerId: string | null, ips: string[], now = new Date()) {
  if (!ips.length) return { pppoe: 0, hotspot: 0, pppoeUsers: 0, hotspotUsers: 0, receipts: null };
  const joins = sessionSource(scope, routerId, ips, null, null);
  const fresh = recentReceipt(now);
  const [row] = await db.$queryRaw<Array<ReceiptCounts & {
    ppp: bigint; pppUsers: bigint; hotspotUsers: bigint;
  }>>`
    SELECT ${receiptColumns(now)},
      COUNT(CASE WHEN ${fresh} THEN u.id END) AS ppp,
      COUNT(DISTINCT CASE WHEN ${fresh} THEN u.id END) AS pppUsers,
      COUNT(DISTINCT CASE WHEN ${fresh} AND u.id IS NULL THEN v.id END) AS hotspotUsers
    ${joins}`;
  return {
    receipts: receiptSummary(row),
    pppoe: Number(row.ppp), hotspot: Number(row.recent) - Number(row.ppp),
    pppoeUsers: Number(row.pppUsers), hotspotUsers: Number(row.hotspotUsers),
  };
}

/** RADIUS pages precede live local-router results. Count and page share a snapshot.
 * One row per accounting id, even if more than one account has the same name. */
export async function readLiveSessionPage(db: PrismaClient, scope: OperatorScope, routerId: string | null,
  ips: string[], type: string | null, search: string | null, offset: number, limit: number, now = new Date()) {
  const joins = sessionSource(scope, routerId, ips, type, search);
  const fresh = recentReceipt(now);
  return db.$transaction(async tx => {
    const [t] = await tx.$queryRaw<Array<ReceiptCounts & { ppp:bigint; pppUsers:bigint; hotspotUsers:bigint; up:bigint; down:bigint }>>`
      SELECT ${receiptColumns(now)},
        COUNT(CASE WHEN ${fresh} THEN u.id END) AS ppp,
        COUNT(DISTINCT CASE WHEN ${fresh} THEN u.id END) AS pppUsers,
        COUNT(DISTINCT CASE WHEN ${fresh} AND u.id IS NULL THEN v.id END) AS hotspotUsers,
        SUM(CASE WHEN ${fresh} THEN a.acctinputoctets END) AS up,
        SUM(CASE WHEN ${fresh} THEN a.acctoutputoctets END) AS down ${joins}`;
    const total = Number(t.recent);
    const page = offset < total ? await tx.$queryRaw<Array<{radacctid:bigint}>>`
      SELECT a.radacctid ${joins} AND ${fresh} ORDER BY a.acctstarttime DESC, a.radacctid DESC LIMIT ${limit} OFFSET ${offset}` : [];
    const rows = page.length ? await tx.radacct.findMany({
      where:{radacctid:{in:page.map(p=>p.radacctid)}},
      orderBy:[{acctstarttime:'desc'},{radacctid:'desc'}],take:limit,
    }) : [];
    return { rows,total,uniqueAccounts:Number(t.pppUsers)+Number(t.hotspotUsers),receipts:receiptSummary(t),pppoe:Number(t.ppp),hotspot:total-Number(t.ppp),upload:Number(t.up??0),download:Number(t.down??0) };
  }, { isolationLevel:'RepeatableRead' });
}
