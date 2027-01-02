import { channel } from 'node:diagnostics_channel';

// No SQL, request values or voucher identifiers travel with this counter.
const retries = channel('hadramout.voucher.transaction.retry');

type Conflict = {
  code?: string;
  name?: string;
  cause?: { originalCode?: string | number };
  meta?: { code?: string | number; driverAdapterError?: { cause?: Conflict['cause'] } };
};

function isConflict(error: unknown, reservation: boolean) {
  if (!error || typeof error !== 'object') return false;
  const db = error as Conflict;
  if (db.code === 'P2034' || (reservation && db.code === 'P2002')) return true;
  const code = db.code === 'P2010'
    ? db.meta?.code ?? db.meta?.driverAdapterError?.cause?.originalCode
    : db.name === 'DriverAdapterError' ? db.cause?.originalCode : undefined;
  return ['1020', '1205', '1213'].includes(String(code));
}

// Only wrap a complete, idempotent database transaction. Never retry a
// permission error, a stale price, an unknown commit outcome or an external call.
export async function retryVoucherTransaction<T>(
  run: () => Promise<T>,
  { retryReservationCollision = false } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 3 || !isConflict(error, retryReservationCollision)) throw error;
      if (retries.hasSubscribers) retries.publish({attempt:attempt+1});
      await new Promise(resolve => setTimeout(resolve, 60 * (attempt + 1)));
    }
  }
}
