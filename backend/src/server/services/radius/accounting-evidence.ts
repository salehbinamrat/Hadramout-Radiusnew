// Compare only the SQL row matched by the echoed Class, voucher code and NAS.
// The two consumers must agree when accounting is delayed or arrives out of order.
export type AccountingEvidence = {
  time: Date;
  duplicateLink?: number | bigint | boolean;
  accounted: Date | null;
  stopped: Date | null;
  sessionKey: string | null;
  started: Date | null;
  updated: Date | null;
  receivedAt?: Date | null;
  windowSeconds?: number | bigint | null;
  interrupted?: number | bigint | boolean;
  closed: Date | null;
  cause: string | null;
  inputBytes: bigint | null;
  outputBytes: bigint | null;
};

export function accountingState(row: AccountingEvidence, now: Date, duplicate: boolean) {
  if (!row.accounted && !row.sessionKey && !row.stopped)
    return +now - +row.time < 15_000 ? 'waiting' : 'missing';
  // FreeRADIUS accounting timestamps have second precision. A SQL close alone
  // (e.g. manual stale-session cleanup) is not evidence of an echoed Stop.
  if (
    duplicate || row.duplicateLink ||
    !row.accounted ||
    +row.accounted < +row.time ||
    +row.accounted > +now ||
    !row.sessionKey ||
    !row.started ||
    +row.started < Math.floor(+row.time / 1000) * 1000 ||
    +row.started > +now ||
    (row.updated && (+row.updated < +row.started || +row.updated > +now)) ||
    (row.inputBytes !== null && row.inputBytes < 0n) ||
    (row.outputBytes !== null && row.outputBytes < 0n)
  )
    return 'mismatch';
  if (
    row.closed &&
    !row.stopped &&
    row.cause === 'NAS-Reboot' &&
    +row.closed >= +(row.updated ?? row.started) &&
    +row.closed <= +now
  )
    return 'reboot';
  if (row.closed || row.stopped)
    return row.closed &&
      row.stopped &&
      +row.closed === +row.stopped &&
      !['NAS-Reboot-Cleanup', 'Stale-Session-Cleanup', 'Session-Timeout-Cron'].includes(row.cause ?? '') &&
      +row.closed >= +(row.updated ?? row.started) &&
      +row.closed <= +now
      ? 'ended'
      : 'mismatch';
  // Only a server-stamped receipt can show a live connection. A clock reported
  // by a NAS, or a receipt from a previous link generation, cannot refresh it.
  if (!row.receivedAt || row.interrupted) return 'stale';
  if (row.receivedAt > now || row.receivedAt < row.time) return 'mismatch';
  const seconds = Number(row.windowSeconds);
  return Number.isSafeInteger(seconds) && seconds > 0 && +now - +row.receivedAt < seconds * 1000
    ? 'active' : 'stale';
}

export type StoredAck = number | bigint | boolean | null;

export function readAck(value: StoredAck) {
  if (value == null) return null;
  return value === 1 || value === 1n || value === true;
}

export const disconnectLabels = {
  unconfirmed: 'لم يتأكد طلب الفصل',
  waiting: 'أكّد الراوتر طلب الفصل وبانتظار المحاسبة النهائية',
  mismatch: 'تعذرت مطابقة محاسبة الفصل مع الجلسة',
  'other-stop': 'انتهت الجلسة دون إثبات أن الفصل إداري',
  'missing-counters': 'وصلت نهاية إدارية والعدادات النهائية غير مكتملة',
  'admin-stop': 'وصل إقرار ونهاية إدارية بالعدادات',
} as const;

// Neither a coincident voluntary logout nor a cleanup is evidence of a CoA.
// Even a positive result needs a separate device-side check in the field.
export function disconnectEvidence(
  row: AccountingEvidence & { outcome: string; card: number | bigint },
  ack: boolean | null, now: Date, duplicate: boolean,
): keyof typeof disconnectLabels | null {
  if (ack === null) return null;
  if (!ack) return 'unconfirmed';
  if (!row.card || row.outcome !== 'ACCEPT' || !row.sessionKey) return 'mismatch';
  const state = accountingState(row, now, duplicate);
  if (state === 'active' || state === 'stale') return 'waiting';
  if (state !== 'ended') return 'mismatch';
  if (row.cause !== 'Admin-Reset') return 'other-stop';
  if (row.inputBytes == null || row.outputBytes == null) return 'missing-counters';
  return 'admin-stop';
}
