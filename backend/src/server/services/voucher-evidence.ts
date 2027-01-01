import { Prisma } from '@prisma/client';

// All consumers use the stock alias v. An archive copy is evidence even if
// its counters are missing. Only radacct-retention reconciles numeric totals.
export const hasUsage = Prisma.sql`(
  EXISTS (SELECT 1 FROM radacct live WHERE live.username=v.code)
  OR EXISTS (SELECT 1 FROM radacct_archive detail WHERE detail.username=v.code)
  OR EXISTS (SELECT 1 FROM radacct_usage_archive totals WHERE totals.username=v.code)
)`;

export const stockAvailable = Prisma.sql`(
  v.retired_at IS NULL AND v.status='WAITING' AND v.pausedAt IS NULL AND v.cancelledAt IS NULL
  AND v.soldAt IS NULL AND v.settledAt IS NULL AND v.firstLoginAt IS NULL
  AND v.lastUsedBy IS NULL AND v.orderId IS NULL
  AND (v.expiresAt IS NULL OR v.expiresAt > UTC_TIMESTAMP(3))
  AND NOT EXISTS (SELECT 1 FROM radcheck rc WHERE rc.username=v.code AND rc.attribute='Auth-Type' AND rc.value='Reject')
  AND NOT EXISTS (SELECT 1 FROM pppoe_users ppp WHERE ppp.username=v.code)
  AND NOT EXISTS (SELECT 1 FROM agent_sales sale WHERE sale.voucherCode=v.code)
  AND NOT EXISTS (SELECT 1 FROM agent_sales sale WHERE sale.id=CONCAT('sale_',v.id))
  AND NOT ${hasUsage}
)`;

export async function saleableCodes(tx: Prisma.TransactionClient, codes: string[]) {
  const ready = new Set<string>();
  for (let offset=0; offset<codes.length; offset+=1000) {
    const rows = await tx.$queryRaw<{code:string}[]>`
      SELECT v.code FROM hotspot_vouchers v
      WHERE v.code IN (${Prisma.join(codes.slice(offset, offset+1000))}) AND ${stockAvailable}`;
    for (const row of rows) ready.add(row.code);
  }
  return ready;
}
