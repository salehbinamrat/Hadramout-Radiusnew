export type RadiusReceipts = {
  recent: number;
  unconfirmed: number;
  lastReceipt: string | null;
  windowMinutes: number | null;
  minWindowSeconds?: number | null;
  maxWindowSeconds?: number | null;
};

export function RadiusReceiptNotice({ value, partial = false }: {
  value?: RadiusReceipts | null;
  partial?: boolean;
}) {
  if (!value || (!value.unconfirmed && !partial)) return null;
  const last = value.lastReceipt && new Date(value.lastReceipt);
  const interrupted = value.recent === 0 && value.unconfirmed > 0 && last && Number.isFinite(+last);
  return (
    <div dir="rtl" role="status" className="space-y-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm leading-relaxed">
      <strong>{interrupted ? 'انقطعت تحديثات جلسات RADIUS المعروضة' : 'رصد جلسات RADIUS'}</strong>
      <p>جلسات ضمن مهلة التحديث لكل خدمة <bdi>{value.recent}</bdi>
        {value.unconfirmed > 0 && <> · جلسات غير مؤكدة استُبعدت من المتصلين <bdi>{value.unconfirmed}</bdi></>}
      </p>
      {value.minWindowSeconds && value.maxWindowSeconds && <p>مهلة وصول الإيصال إلى الخادم بالثواني{' '}
        <bdi>{value.minWindowSeconds}{value.maxWindowSeconds!==value.minWindowSeconds && '–'+value.maxWindowSeconds}</bdi>
      </p>}
      {last && Number.isFinite(+last) && <p>آخر تحديث لجلسة مفتوحة بتوقيت عدن{' '}
        <time dir="ltr" dateTime={last.toISOString()}>{last.toLocaleString('ar-YE-u-nu-latn', { timeZone: 'Asia/Aden' })}</time>
      </p>}
      {value.unconfirmed > 0 && <p>راجع وصول حزم المحاسبة. لم يُسجَّل خروج لهذه الجلسات.</p>}
    </div>
  );
}
