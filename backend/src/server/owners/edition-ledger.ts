import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { deny, id, type DB } from './authority';
import { editionTerms } from './edition-terms';

export const ledgerRequest = z.object({
  op: z.literal('ledger'), profileId: id,
  channel: z.enum(['activation', 'agent', 'store']).optional(),
  batch: id.optional(), point: id.optional(), agent: id.optional(),
  month: z.string().regex(/^20\d\d-(0[1-9]|1[012])$/).optional(),
}).strict();

export const ledgerPermissions = ['plans.view', 'plans.view_statistics', 'plans.view_profit',
  'plans.view_cost', 'plans.manage_commission', 'plans.manage_agents', 'finance.receipts'] as const;

type Totals = Record<'units'|'gross'|'commission'|'settled'|'refunds'|'returnedFees'|'returned'|'gaps',string>;

// A cohort is selected by the time of sale in Aden. Include later returns
// against that cohort. Never treat this as a cashflow statement by posting day.
// All rows of the edition must be authorized by the caller, even when filtering.
export async function editionLedger(db: DB, org: string, targets: string[], filter: z.infer<typeof ledgerRequest>) {
  const key = filter.profileId;
  const terms = (await editionTerms(db, org, [key])).get(key);
  if (!terms || (filter.point && !targets.includes(filter.point)) ||
      (filter.agent && !terms.agentIds.includes(filter.agent))) deny();
  const start = filter.month ? new Date(filter.month + '-01T00:00:00+03:00') : null;
  // Aden has a fixed offset. Bound next month explicitly to handle year rollover.
  const [year, month] = filter.month?.split('-').map(Number) ?? [];
  const end = start && new Date(Date.UTC(year,month,1,-3));
  // Avoid joining sessions, destinations or commission splits to sales.
  // A store order is proved as one complete payment then allocated by unit.
  // Group by receipt before looking up transactions to prevent fan-out.
  const [row] = await db.$queryRaw<Totals[]>(Prisma.sql`
    WITH issued AS (
      SELECT v.id,v.code,v.agentId,v.orderId,v.cancelledAt,v.snapshot_selling_price price,
        IF(v.agentId IS NULL,0,v.snapshot_reseller_fee) fee,
        CASE WHEN v.orderId IS NOT NULL THEN 'store' WHEN v.agentId IS NOT NULL THEN 'agent'
          ELSE 'activation' END channel,
        CASE WHEN v.orderId IS NOT NULL THEN o.paidAt ELSE COALESCE(v.soldAt,v.firstLoginAt) END sold,
        CASE WHEN v.orderId IS NOT NULL THEN o.orderNumber WHEN v.soldAt IS NOT NULL THEN CONCAT('cash-',v.id)
          ELSE CONCAT('VOUCHER-',v.code) END receipt,
        JSON_UNQUOTE(JSON_EXTRACT(b.profile_snapshot,'$.pointId')) pointId,
        IF(s.ownerId=${org} AND s.primaryRouter=v.routerId AND s.batchCode=v.batchCode
          AND b.issued=b.total AND JSON_UNQUOTE(JSON_EXTRACT(b.profile_snapshot,'$.profileId'))=${key}
          AND (v.orderId IS NULL OR (o.status='PAID' AND o.profileId=v.profileId AND o.quantity=b.total
            AND o.orderNumber=v.batchCode AND o.totalAmount=v.snapshot_selling_price*o.quantity)),1,0) proved,
        COALESCE(o.quantity,1) expected
      FROM hotspot_vouchers v
      LEFT JOIN voucher_usage_bindings u ON u.voucherId=v.id
      LEFT JOIN voucher_usage_scopes s ON s.batchCode=u.batchCode
      LEFT JOIN voucher_issue_batches b ON b.batch_code=v.batchCode
      LEFT JOIN voucher_orders o ON o.id=v.orderId
      WHERE v.profileId=${key} AND (v.soldAt IS NOT NULL OR v.firstLoginAt IS NOT NULL OR v.orderId IS NOT NULL)
        ${filter.batch ? Prisma.sql`AND v.batchCode=${filter.batch}` : Prisma.empty}
        ${filter.agent ? Prisma.sql`AND v.agentId=${filter.agent}` : Prisma.empty}
    ), receipts AS (
      SELECT receipt,COUNT(*) units,SUM(price) gross,SUM(fee) commission,
        MIN(IF(proved=1 AND sold IS NOT NULL AND price>=0 AND fee BETWEEN 0 AND price,1,0)) valid,
        MAX(expected) expected,MAX(id) card,MAX(code) label,MAX(agentId) agent,
        MAX(cancelledAt IS NOT NULL) refunded
      FROM issued WHERE 1=1
        ${start ? Prisma.sql`AND sold >= ${start} AND sold < ${end}` : Prisma.empty}
        ${filter.channel ? Prisma.sql`AND channel=${filter.channel}` : Prisma.empty}
        ${filter.point ? Prisma.sql`AND pointId=${filter.point}` : Prisma.empty}
      GROUP BY receipt
    ), checked AS (
      SELECT r.*,
        (SELECT SUM(t.amount) FROM transactions t WHERE t.reference=r.receipt AND t.type='INCOME') income,
        (SELECT COUNT(*) FROM transactions t WHERE t.reference=r.receipt AND t.type='INCOME') entries,
        COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.reference=r.receipt AND t.type='EXPENSE'),0)
          + COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.reference=CONCAT('COMMISSION-',r.label)
          AND t.type='EXPENSE'),0) expense,
        (SELECT SUM(a.amount) FROM agent_sales a WHERE a.voucherCode=r.label AND a.paymentStatus<>'CANCELLED') booked,
        (SELECT SUM(a.paidAmount) FROM agent_sales a WHERE a.voucherCode=r.label AND a.paymentStatus<>'CANCELLED') paid,
        (SELECT SUM(t.amount) FROM transactions t WHERE t.reference=CONCAT('return-',r.card) AND t.type='INCOME') feeBack,
        (SELECT SUM(t.amount) FROM transactions t WHERE t.reference=CONCAT('return-',r.card) AND t.type='EXPENSE') moneyBack,
        EXISTS(SELECT 1 FROM management_events e WHERE e.id=CONCAT('return-',r.card) AND e.action='AGENT_REFUND'
          AND e.resource=r.card AND e.organizationId=${org}) reversed
      FROM receipts r
    )
    SELECT CAST(COALESCE(SUM(units),0) AS CHAR) units,
      CAST(COALESCE(SUM(income),0) AS CHAR) gross,
      CAST(COALESCE(SUM(expense),0) AS CHAR) commission,
      CAST(COALESCE(SUM(paid),0) AS CHAR) settled,
      CAST(COALESCE(SUM(moneyBack),0) AS CHAR) refunds,
      CAST(COALESCE(SUM(feeBack),0) AS CHAR) returnedFees,
      CAST(COALESCE(SUM(refunded),0) AS CHAR) returned,
      CAST(COUNT(*)-COUNT(CASE WHEN valid=1 AND expected=units AND entries=1 AND income=gross
        AND COALESCE(expense,0)=commission AND COALESCE(booked,0)=commission
        AND COALESCE(paid,0) BETWEEN 0 AND commission AND reversed=refunded
        AND COALESCE(moneyBack,0)=refunded*gross AND COALESCE(feeBack,0)=refunded*commission THEN 1 END) AS CHAR) gaps
    FROM checked`);
  if (row.gaps !== '0') return { matched:false, gaps: row.gaps };
  const units = BigInt(row.units) - BigInt(row.returned);
  const net = BigInt(row.gross) - BigInt(row.refunds) - BigInt(row.commission) + BigInt(row.returnedFees);
  const cost = terms.cost === null ? null : units * BigInt(terms.cost);
  return { matched:true, ...row, net: net.toString(), cost: cost?.toString() ?? null,
    margin: cost === null ? null : (net - cost).toString() };
}
