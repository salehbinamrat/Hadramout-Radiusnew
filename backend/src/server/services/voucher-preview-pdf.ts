import { parseCardDesign } from '@/lib/voucher-design-file';
import { validateVoucherDesign } from '@/lib/voucher-design-validation';
import { sheetLayout } from '@/lib/voucher-sheet';
import { renderCardPdf } from './voucher-batch-pdf';

// Deliberately no persistence, code reservation, pricing or printer callbacks.
export async function previewPdf(
  raw: unknown,
  length: number,
  plan?: {
    network?:string;
    price: number;
    profile: string;
    quota: string;
    validity: string;
    duration: string;
    usageScope: string;
  },
) {
  if (!Number.isInteger(length) || length < 4 || length > 32) throw new RangeError('length');
  const d = parseCardDesign(raw);
  const grid = sheetLayout(d.size.width, d.size.height, d.a4 ?? {});
  if (!grid?.valid || !d.background) throw new RangeError('layout');
  await validateVoucherDesign(d);
  const template = {
    id: 'sample',
    visualConfig: { size: d.size, mode: d.mode, items: d.items, fit: d.fit, a4: d.a4 },
    backgroundImage: 'data:' + d.background.type + ';base64,' + d.background.base64,
  };
  const common = {
    profile: plan?.profile ?? 'باقة تجريبية',
    validity: plan?.validity ?? '7 أيام',
    quota: plan?.quota ?? '3 GB',
    duration: plan?.duration ?? '120 دقيقة',
    network: plan?.network ?? 'شبكة الاختبار',
    usageScope: plan?.usageScope ?? 'خاص بشبكة الاختبار',
    agentContact: 'الموزع التجريبي',
  };
  return renderCardPdf(
    Array.from({ length: grid.capacity }, (_, i) => ({
      template,
      common,
      serial: 'TEST-' + String(i + 1).padStart(3, '0'),
      voucher: {
        code: String(i + 1).padStart(length, '0'),
        password: d.mode === 'different' ? String(9000 + i).padStart(length, '0') : null,
        voucherType: d.mode === 'username-only' ? 'username_only' : d.mode,
        snapshotSellingPrice: plan?.price ?? 500,
      },
    })),
    'a4',
  );
}
