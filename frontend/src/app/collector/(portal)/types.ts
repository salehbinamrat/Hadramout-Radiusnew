export interface CollectorInvoiceItem {
  id: string;
  invoiceNumber?: string;
  amount: number;
  amountFormatted?: string;
  dueDate?: string | null;
  status: string;
  userId?: string;
  collectionKind?: string | null;
  collectionLabel?: string;
  transferPending?: boolean;
  additionalFees?: Array<{ name?: string; amount?: number }>;
  items?: Array<{ description?: string; amount?: number; quantity?: number }>;
  company?: Record<string, unknown>;
  customer?: Record<string, unknown>;
  invoice?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CollectorUserRecord {
  id: string;
  customerId?: string | null;
  username: string;
  name: string;
  phone?: string | null;
  address?: string | null;
  status: string;
  connectionType?: string | null;
  subscriptionType?: string | null;
  expiredAt?: string | null;
  is_paid?: boolean;
  unpaid_amount?: number;
  unpaid_count?: number;
  profile?: { id?: string; name?: string; price?: number } | null;
  area?: { id?: string; name?: string } | null;
  router?: { id?: string; name?: string } | null;
  invoices: CollectorInvoiceItem[];
}

export interface CollectorSettlementSummary {
  invoice_count: number;
  total_amount: number;
  cash_amount: number;
  transfer_amount: number;
  discount_amount?: number;
}

export interface CollectorSettlementRow extends CollectorSettlementSummary {
  date: string;
  confirmed_at?: string | null;
  confirmed_by?: string | null;
}

export interface CollectorDailySettlementResponse {
  date: string;
  confirmation: { confirmed_by: string; confirmed_at: string } | null;
  summary: CollectorSettlementSummary & { discount_amount: number };
  invoices?: CollectorInvoiceItem[];
  [key: string]: unknown;
}

export interface CollectorRangeSettlementResponse {
  summary?: CollectorSettlementSummary;
  rows: CollectorSettlementRow[];
  [key: string]: unknown;
}

export function getErrorMessage(err: unknown, fallback = 'حدث خطأ غير متوقع'): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return fallback;
}

export type CollectibleInvoice = CollectorInvoiceItem & {
  invoiceNumber: string;
  userId: string;
  dueDate: string;
  collectionKind: string;
  collectionLabel: string;
};

// The server confirms the same snapshot at payment time. Never fabricate a
// missing amount, owner or due date to make a partial list row actionable.
export function canCollect(invoice: CollectorInvoiceItem, userId: string): invoice is CollectibleInvoice {
  return (invoice.status === 'PENDING' || invoice.status === 'OVERDUE') &&
    invoice.transferPending === false && invoice.userId === userId &&
    [userId, invoice.id, invoice.invoiceNumber, invoice.collectionLabel].every(
      value => typeof value === 'string' && value.trim().length > 0
    ) &&
    typeof invoice.collectionKind === 'string' &&
    ['RENEWAL', 'TOPUP', 'PACKAGE', 'INSTALLATION', 'ADDON'].includes(invoice.collectionKind) &&
    typeof invoice.dueDate === 'string' && Number.isFinite(Date.parse(invoice.dueDate)) &&
    Number.isFinite(invoice.amount) && invoice.amount > 0;
}
