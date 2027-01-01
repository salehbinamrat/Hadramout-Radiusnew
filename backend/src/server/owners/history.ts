import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { externalReceipt } from '@/server/finance/payment-receipts';
import { parseAdenMonthRange } from '@/server/finance/aden-period';
import { revenueRange, voucherSalePeriod } from '@/server/finance/revenue-series';
import { deny, type Authority } from './authority';

// The original commercial network survives an empty inventory. Never join
// live membership here. Show sale value and external cash in separate columns.
export async function historicalTotals(ctx: Authority, network?: string, month?: string) {
  const sites = ctx.history.filter(n => !network || n.id === network);
  return originTotals(prisma,ctx.member.organizationId,sites,month);
}

// Only pass sites derived by the server from a checked organization.
export async function originTotals(db: Pick<typeof prisma,'$queryRaw'>, org:string,
  sites: {id:string;name:string}[], month?:string) {
  const period = parseAdenMonthRange(month);
  if (!period.valid || !sites.length) deny();
  const ids = Prisma.join(sites.map(n => n.id));
  const rows = await db.$queryRaw<Array<{networkId:string; cash:string; sales:string; missing:bigint}>>`
    SELECT n.id networkId,
      CAST(COALESCE(r.amount,0) AS CHAR) cash,
      CAST(COALESCE(sales.amount,0) AS CHAR) sales, COALESCE(sales.missing,0) missing
    FROM radius_networks n
    LEFT JOIN (
      SELECT o.networkId,SUM(p.amount) amount FROM management_origins o
      JOIN payments p ON p.id=o.recordId JOIN invoices i ON i.id=p.invoiceId
      WHERE o.organizationId=${org} AND o.networkId IN (${ids}) AND o.kind='receipt' AND ${externalReceipt}
      AND p.paidAt>=${period.startUtc} AND p.paidAt<${period.endExclusiveUtc} GROUP BY o.networkId
    ) r ON r.networkId=n.id
    LEFT JOIN (
      SELECT w.id networkId,SUM(v.snapshot_selling_price) amount, SUM(v.snapshot_selling_price IS NULL OR v.snapshot_selling_price<0) missing
      FROM hotspot_vouchers v JOIN voucher_usage_bindings b ON b.voucherId=v.id
      JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode AND s.primaryRouter=v.routerId
      JOIN management_organizations a ON a.id=s.ownerId AND a.createdAt<=s.approvedAt
      JOIN radius_networks w ON w.organizationId=a.id AND w.id IN (${ids})
       AND JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',s.primaryRouter,'networkId',w.id))
      WHERE s.ownerId=${org} AND s.kind IN ('owner','routers','networks')
      AND ${voucherSalePeriod(revenueRange(period.startUtc,period.endExclusiveUtc))}
      GROUP BY w.id
    ) sales ON sales.networkId=n.id
    WHERE n.organizationId=${org} AND n.id IN (${ids})`;
  if (rows.length !== sites.length) deny();
  return {period:period.monthKey, currency:'YER', sites:sites.map(n=>{
    const r=rows.find(row=>row.networkId===n.id);
    if(!r) deny();
    return {name:n.name,id:n.id,receipts:r.cash, sales:BigInt(r.missing) ? null : r.sales};
  })};
}
