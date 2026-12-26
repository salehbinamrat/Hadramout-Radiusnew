/**
 * Shared Financial & Multi-Currency Contracts (Martin Fowler Money Pattern / BigInt-safe)
 */

export type CurrencyCode = 'YER' | 'SAR' | 'USD';

/**
 * Exact monetary value serialized as an integer string in minor units
 * to prevent JavaScript IEEE-754 precision loss and 32-bit Int overflow.
 */
export interface MoneyAmount {
  /** Exact integer minor units as a base-10 string (e.g. "250000") */
  minorUnits: string;
  currency: CurrencyCode;
  /** Decimal scale (0 for YER whole riyals, 2 for SAR/USD) */
  scale: 0 | 2;
}

export type InvoiceStatus = 'UNPAID' | 'PAID' | 'PARTIAL' | 'OVERDUE' | 'CANCELLED' | 'REFUNDED';
export type TopupReviewStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface VoucherFinancialSummary {
  totalCount: number;
  grossRevenueMinor: string;
  commissionMinor: string;
  netRevenueMinor: string;
  currency: CurrencyCode;
  unestablishedPriceCount: number;
}

export interface AgentSettlementSummary {
  agentId: string;
  periodStart: string;
  periodEnd: string;
  soldVouchersCount: number;
  grossSalesMinor: string;
  commissionMinor: string;
  netPayableMinor: string;
  currency: CurrencyCode;
}
