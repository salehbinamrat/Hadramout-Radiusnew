import {useState} from 'react';
import {MeasurementSelect} from './MeasurementSelect';
import { sheetPages,sheetLayout, type Sheet } from '@/lib/voucher-sheet';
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
  const [quantity,qty]=useState('1000'),[chunk,part]=useState('');
  const grid = sheetLayout(size.width, size.height, value);
  if (!grid) return <p role="alert">راجع القياسات. الدقة المدعومة جزء من مئة ملليمتر.</p>;
  const pages=sheetPages(Number(quantity),grid.capacity,Number(chunk||quantity));
  const advanced=value.advanced;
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
            onClick={() => change({
              ...value,
              ...(mode==='manual'&&value.distribution==='auto'&&grid.valid?{columns:grid.cols,rows:grid.rows}:{}),
              distribution: mode,
            })}
          >
            {mode === 'auto' ? 'تلقائي' : 'يدوي'}
          </button>
        ))}
      </div>
      <label className="flex gap-2"><input type="checkbox" checked={!!advanced}
        onChange={()=>{const {advanced:old,...simple}=value;change(old?simple:{...value,advanced:{left:value.marginMm,right:value.marginMm,top:value.marginMm,bottom:value.marginMm,gapX:value.gapMm,gapY:value.gapMm}})}}/>
        تخصيص الهوامش والفواصل بالملليمتر</label>
      {advanced&&<div className="grid grid-cols-2 gap-2">
        {([['left','الأيسر'],['right','الأيمن'],['top','العلوي'],['bottom','السفلي'],['gapX','الفاصل الأفقي'],['gapY','الفاصل الرأسي']] as const).map(([k,label])=>
          <MeasurementSelect key={k} label={label} min={0} max={k.startsWith('gap')?20:30} value={advanced[k]}
            onChange={n=>change({...value,advanced:{...advanced,[k]:n}})}/>)}
      </div>}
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
          والهوامش قبل الطباعة. التجاوز الأفقي {Math.max(0,-grid.remainingWidth)} مم والرأسي {Math.max(0,-grid.remainingHeight)} مم.
        </p>
      )}
      <details className="text-sm">
        <summary>حساب صفحات الدفعة</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
        <label>الكمية<input className="w-full border bg-transparent p-2" inputMode="numeric" value={quantity} onChange={e=>qty(e.target.value.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632)))}/></label>
        <label>كروت كل ملف<input className="w-full border bg-transparent p-2" inputMode="numeric" placeholder="ملف واحد" value={chunk} onChange={e=>part(e.target.value.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632)))}/></label>
        </div>
        {pages?<p>ملفات {pages.files} · صفحات {pages.pages} · الصفحة الأخيرة {pages.last} كرتًا. التقسيم المقترح حتى 500 كرت هو {pages.suggested} لكل ملف.</p>:<p>راجع التوزيع والكمية.</p>}
      </details>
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
