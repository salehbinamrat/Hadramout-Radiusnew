import { saleableCodes } from './voucher-evidence';
import type { hotspotVoucher, Prisma } from '@prisma/client';

export async function availableVouchers<T extends Pick<hotspotVoucher,
  'code' | 'pausedAt' | 'status' | 'firstLoginAt' | 'lastUsedBy' | 'orderId' | 'expiresAt'>>(
  db: Prisma.TransactionClient, rows: T[],
) {
  const ready = await saleableCodes(db, rows.map(v => v.code));
  const now = Date.now();
  return rows.filter(v => !v.pausedAt && v.status === 'WAITING' && !v.firstLoginAt && !v.lastUsedBy && !v.orderId &&
    (!v.expiresAt || v.expiresAt.getTime() > now) && ready.has(v.code));
}
