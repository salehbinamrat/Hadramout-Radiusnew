import { Prisma } from '@prisma/client';

// All consumers use the stock alias v. An archive copy is evidence even if
// its counters are missing. Only radacct-retention reconciles numeric totals.
export const hasUsage = Prisma.sql`(
  EXISTS (SELECT 1 FROM radacct live WHERE live.username=v.code)
  OR EXISTS (SELECT 1 FROM radacct_archive detail WHERE detail.username=v.code)
  OR EXISTS (SELECT 1 FROM radacct_usage_archive totals WHERE totals.username=v.code)
)`;

// agent_sales also stores commissions booked BEFORE the first customer sale.
// Only a complete, matching allocation for this issue/assignment is an exception.
// It remains financial evidence for deletion, transfer and refund checks.
export const noPriorSale = Prisma.sql`(
  (v.settledAt IS NULL
    AND NOT EXISTS (SELECT 1 FROM agent_sales sale WHERE sale.voucherCode=v.code)
    AND NOT EXISTS (SELECT 1 FROM agent_sales sale WHERE sale.id=CONCAT('sale_',v.id)))
  OR (v.agentId IS NOT NULL AND v.fundingSource IN ('WALLET','CREDIT')
    AND ((v.settlementPoint='ASSIGNMENT' AND v.settledAt IS NOT NULL) OR
         (v.batchCode LIKE 'AGENT-%' AND (
          (v.settlementPoint='ISSUE' AND v.settledAt IS NOT NULL) OR
          (v.settlementPoint IN ('ACTIVATION','SALE') AND v.settledAt IS NULL))))
    AND EXISTS (SELECT 1 FROM agent_sales own WHERE own.id=CONCAT('sale_',v.id)
      AND own.agentId=v.agentId AND own.voucherCode=v.code)
    AND NOT EXISTS (SELECT 1 FROM agent_sales other WHERE other.voucherCode=v.code AND
      (other.id NOT IN (CONCAT('sale_',v.id),CONCAT('parent_',v.id),CONCAT('principal_',v.id))
       OR other.amount<0 OR (v.settledAt IS NULL AND other.paymentStatus<>'RESERVED')))
    AND v.snapshot_reseller_fee=(SELECT SUM(s.amount) FROM agent_sales s WHERE s.voucherCode=v.code))
)`;

export const stockAvailable = Prisma.sql`(
  v.retired_at IS NULL AND v.status='WAITING' AND v.pausedAt IS NULL AND v.cancelledAt IS NULL
  AND v.soldAt IS NULL AND v.firstLoginAt IS NULL
  AND v.lastUsedBy IS NULL AND v.orderId IS NULL
  AND (v.expiresAt IS NULL OR v.expiresAt > UTC_TIMESTAMP(3))
  AND NOT EXISTS (SELECT 1 FROM radcheck rc WHERE rc.username=v.code AND rc.attribute='Auth-Type' AND rc.value='Reject')
  AND NOT EXISTS (SELECT 1 FROM pppoe_users ppp WHERE ppp.username=v.code)
  AND ${noPriorSale}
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
