'use client';

import { useRef, useState, useEffect } from 'react';
import { apiAdmin } from '@/lib/api';

type Review = {
  routers: { id: string; name: string }[];
  measuredAt: string;
  more: boolean;
  rows: {
    id: string;
    network: string | null;
    router: string | null;
    routerId: string | null;
    service: string;
    reason: string;
    held: boolean;
    reviewable: boolean;
    last: string | null;
    lastAttempt: string | null;
    seconds: string | null;
    input: string | null;
    output: string | null;
    opened: string | null;
    ageSeconds: number | null;
    reviewAfter: string | null;
    windowSeconds: number;
  }[];
};
const url = '/api/freeradius/cleanup-stale';
const date = (time: string | null) =>
  time ? new Date(time).toLocaleString('ar-YE', { timeZone: 'Asia/Aden' }) : 'غير متاح';
export function ReviewQueue({ edit }: { edit: boolean }) {
  const [page, set] = useState<Review>();
  type Filters = {routerId:string; staleMinutes:number; through?:string};
  const [retry, setRetry] = useState<Filters>();
  const [message, say] = useState('');
  const [busy, lock] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function run(after = '0', body?: object) {
    const seq = ++sequence.current;
    lock(true);
    say('');
    let saved = '';
    try {
      if (body && 'routerId' in body) {
        const review = await apiAdmin<Filters & {preview:boolean; message:string}>(url,{
          method:'POST', body:JSON.stringify({...body,preview:true}),
        });
        if (sequence.current !== seq || !review.preview || !window.confirm(review.message+' هل تتابع مطابقة سجلات هذا الراوتر؟')) return;
        body = { ...body, through: review.through };
      }
      if (body) {
        const result = await apiAdmin<{ message?: string; windowSeconds?: number; retry?: Filters }>(url, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (sequence.current !== seq) return;
        if ('routerId' in body) setRetry(result.retry);
        saved = result.message ?? 'حُفظت مهلة الرصد للخدمة بالثواني ' + result.windowSeconds;
        say(saved);
      }
      const latest = await apiAdmin<Review>(url + '?after=' + after);
      if (sequence.current === seq) set(latest);
    } catch {
      if (sequence.current === seq) {
        set(undefined);
        say(saved ? saved+' تعذّر تحديث القائمة.' : 'تعذّر التحقق. راجع التفويض وهوية الجهاز ثم أعد المحاولة.');
      }
    } finally {
      if (sequence.current === seq) lock(false);
    }
  }
  return (
    <section className="ao-card space-y-4 p-5" dir="rtl">
      <h2 className="text-lg font-bold">الجلسات غير المؤكدة وحجوزات الأجهزة</h2>
      <p className="text-sm">
        غياب الإيصال لا يحرر الحجز. تتطلب المطابقة قراءتين ناجحتين وغياب الجلسة عن كلتيهما.
      </p>
      <button className="text-primary underline" disabled={busy} onClick={() => run()}>
        إعادة فحص الجلسات
      </button>
      <div role="status">{busy ? 'جارٍ التحقق…' : message}</div>
      {edit && retry && <button disabled={busy} className="text-primary underline" onClick={() => run('0',retry)}>
        استئناف مطابقة السجلات المتبقية
      </button>}
      {page && (
        <>
          <p>القراءة بتوقيت عدن · {date(page.measuredAt)}</p>
          {!page.rows.length && <p>لا توجد جلسات غير مؤكدة في هذه الصفحة.</p>}
          {page.rows.map((r) => (
            <article key={r.id} className="rounded-lg border p-3 text-sm leading-7">
              <strong>
                {r.network ?? 'دون شبكة'} · {r.router ?? 'راوتر غير محسوم'} · {r.service} · سجل {r.id}
              </strong>
              <p>
                {r.reason} · {r.held ? 'حجز الكرت قائم' : 'سجل محاسبي مفتوح'} · المهلة {r.windowSeconds} ث
              </p>
              <p>
                البداية {date(r.opened)} · آخر إيصال {date(r.last)} · آخر محاولة دورية {date(r.lastAttempt)}
              </p>
              <p>
                عمر آخر إيصال بالثواني {r.ageSeconds ?? 'غير متاح'} · أقرب وقت للفحص {date(r.reviewAfter)}
              </p>
              <p>
                الاستهلاك المثبت · رفع {r.input ?? '—'} بايت · تنزيل {r.output ?? '—'} بايت · {r.seconds ?? '—'}{' '}
                ثانية
              </p>
              {edit && r.routerId && r.reviewable && (
                <button
                  disabled={busy}
                  className="font-semibold text-primary underline"
                  onClick={() => run('0', { routerId: r.routerId, staleMinutes: 15 })}
                >
                  مطابقة سجلات هذا الراوتر
                </button>
              )}
            </article>
          ))}
          {page.more && (
            <button disabled={busy} onClick={() => run(page.rows.at(-1)!.id)}>
              الصفحة التالية
            </button>
          )}
          {edit && (
            <details>
              <summary>توثيق فاصل محاسبة تم التحقق منه</summary>
              <form
                className="mt-3 grid gap-3 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  run('0', {
                    interval: {
                      routerId: data.get('router'),
                      service: data.get('service'),
                      seconds: Number(data.get('seconds')),
                      missed: Number(data.get('missed')),
                      margin: Number(data.get('margin')),
                      confirmed: true,
                    },
                  });
                }}
              >
                <label>
                  الراوتر{' '}
                  <select name="router" required>
                    <option value="">اختر</option>
                    {page.routers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  الخدمة{' '}
                  <select name="service">
                    <option value="hotspot">HotSpot</option>
                    <option value="pppoe">PPPoE</option>
                  </select>
                </label>
                <label>
                  الفاصل بالثواني <input type="number" name="seconds" min={60} max={86400} required />
                </label>
                <label>
                  الدورات المفقودة <input type="number" name="missed" min={2} max={10} defaultValue={3} required />
                </label>
                <label>
                  الهامش المقاس بالثواني{' '}
                  <input type="number" name="margin" min={0} max={300} defaultValue={0} required />
                </label>
                <label>
                  <input type="checkbox" required /> تحققت من الفاصل الفعلي للخدمة على الجهاز
                </label>
                <button className="rounded bg-primary p-2 text-primary-foreground" disabled={busy}>
                  تحديث مهلة الرصد فقط
                </button>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}
