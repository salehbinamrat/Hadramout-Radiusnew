// A display threshold, never a watchdog trigger or proof of a current connection.
export function ageLabel(at: string | number | null | undefined, now: number) {
  const time = typeof at === 'string' ? Date.parse(at) : at;
  if (!time || !Number.isFinite(time) || time < 0) return 'وقت القياس غير متاح';
  if (time - now > 60_000) return 'وقت القياس متقدم، راجع ساعة الجهاز';
  return now - time >= 900_000 ? 'قراءة قديمة (15 دقيقة أو أكثر)، أعد الفحص' : 'قياس خلال آخر 15 دقيقة';
}
export function compareMetric(a: unknown,b: unknown, descending = false) {
  const validA = typeof a === 'number' && Number.isFinite(a);
  const validB = typeof b === 'number' && Number.isFinite(b);
  if (!validA || !validB) return Number(validB) - Number(validA);
  return descending ? b - a : a - b;
}
export function measuredTraffic(row: {txMbps?: number|null;rxMbps?: number|null}) {
  const {txMbps,rxMbps} = row;
  return typeof txMbps==='number' && typeof rxMbps==='number' && txMbps>=0 && rxMbps>=0 && Number.isFinite(txMbps+rxMbps) ? txMbps+rxMbps : null;
}
