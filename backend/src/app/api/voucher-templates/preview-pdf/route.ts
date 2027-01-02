import { requirePermission } from '@/server/middleware/api-auth';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { readBoundedDesign } from '@/lib/voucher-design-validation';
import { previewPdf } from '@/server/services/voucher-preview-pdf';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const error = (message: string, status: number) => Response.json({ error: message }, { headers, status });
export async function POST(req: Request) {
  const auth = await requirePermission('hotspot.manage');
  if (!auth.authorized) return auth.response;
  if (req.headers.get('sec-fetch-site') === 'cross-site') return error('مصدر غير مسموح', 403);
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return error('صيغة غير صالحة', 415);
  const slot = workloadGuard.acquire('voucher_print', auth.userId);
  if (!slot.acquired) return error(slot.messageAr ?? 'خدمة الطباعة مشغولة', 429);
  try {
    const length = Number(new URL(req.url).searchParams.get('length') ?? 10);
    const { bytes } = await previewPdf(await readBoundedDesign(req), length);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...headers,
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="design-preview.pdf"',
      },
    });
  } catch (e) {
    if (e instanceof RangeError && e.message === 'size') return error('تجاوز حجم التصميم الحد المسموح.', 413);
    const detail = e as { code?: string; message?: string };
    return error(
      detail.code === 'VALIDATION' && detail.message
        ? detail.message
        : 'تعذرت المعاينة. راجع الصورة ورقم الكرت وحدود العناصر وسعة الورقة.',
      422,
    );
  } finally {
    slot.release?.();
  }
}
