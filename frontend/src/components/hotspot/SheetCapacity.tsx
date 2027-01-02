import { sheetLayout, type Sheet } from '@/lib/voucher-sheet';
import type { CardSize } from '@/lib/voucher-visual-layout';

export function SheetCapacity({
  size,
  value,
  change,
}: {
  size: CardSize;
  value: Sheet;
  change: (s: Sheet) => void;
}) {
  const grid = sheetLayout(size.width, size.height, value);
  if (!grid) return <p role="alert">راجع القياسات. الدقة المدعومة جزء من مئة ملليمتر.</p>;
  const full = grid.valid && grid.capacity === grid.maxCapacity;
  const tone = !grid.valid
    ? 'border-red-500 bg-red-500/5'
    : full
      ? 'border-emerald-500 bg-emerald-500/5'
      : 'border-amber-500 bg-amber-500/5';
  const apply = () => change({ ...value, columns: grid.maxColumns, rows: grid.maxRows });
  return (
    <section dir="rtl" className={'space-y-3 rounded-xl border p-4 ' + tone} data-testid="sheet-capacity">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">سعة صفحة الطباعة</h3>
        <span dir="ltr" className="text-sm">
          A4 · 210 × 297 mm
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">طريقة توزيع الكروت</span>
        {(['manual', 'auto'] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            aria-pressed={(value.distribution ?? 'manual') === mode}
            className="min-h-11 rounded-lg border px-4 text-sm aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            onClick={() => change({ ...value, distribution: mode })}
          >
            {mode === 'auto' ? 'تلقائي' : 'يدوي'}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm tabular-nums" aria-live="polite">
        <div>
          العدد المعتمد<strong className="block text-3xl">{grid.valid ? grid.capacity : '—'}</strong>{' '}
          {grid.cols} أعمدة × {grid.rows} صفوف
        </div>
        <div>
          السعة القصوى<strong className="block text-3xl">{grid.maxCapacity}</strong> {grid.maxColumns} أعمدة ×{' '}
          {grid.maxRows} صفوف
        </div>
      </div>
      <div className="text-sm">
        الكرت{' '}
        <bdi>
          {size.width} × {size.height}
        </bdi>{' '}
        مم · التحديد اليدوي {grid.selected} · الورقة رأسية
      </div>
      {grid.valid ? (
        <div className="text-sm">
          يتبقى{' '}
          <bdi>
            {grid.remainingWidth} × {grid.remainingHeight}
          </bdi>{' '}
          مم داخل الهوامش · مساحة الكروت {grid.utilization.toFixed(1)}٪
          <p className="mt-1 font-medium">
            {full
              ? 'التوزيع مناسب للورقة.'
              : 'يمكن إضافة ' + (grid.maxCapacity - grid.capacity) + ' كرتًا عند استخدام أقصى سعة.'}
          </p>
        </div>
      ) : (
        <p role="alert">
          لا يتسع التوزيع المحدد. الحد الأقصى {grid.maxColumns} أعمدة و{grid.maxRows} صفوف. راجع الأبعاد
          والهوامش قبل الطباعة.
        </p>
      )}
      {!full && grid.maxCapacity > 0 && (
        <button
          type="button"
          className="min-h-11 rounded-lg border bg-background px-3 font-semibold"
          onClick={apply}
        >
          {grid.valid ? 'استخدام أقصى سعة للورقة' : 'تصحيح التوزيع تلقائيًا'}
        </button>
      )}
    </section>
  );
}
