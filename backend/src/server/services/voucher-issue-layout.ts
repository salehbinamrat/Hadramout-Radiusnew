import { normalizeVoucherCreationMode } from '@/lib/voucher-creation-mode';
import { createHash } from 'node:crypto';
import type { Prisma, hotspotProfile } from '@prisma/client';
import { sheetLayout } from '@/lib/voucher-sheet';
import { designImageFromDataUrl, parseCardDesign } from '@/lib/voucher-design-file';
import { voucherInputError } from './voucher-deletion';

type DB = Prisma.TransactionClient;
type Inputs = Pick<hotspotProfile, 'id' | 'voucherTemplateId' | 'updatedAt'>;

// A single precedence for a live request and for grouped history lookups.
// A configured but unavailable override must not fall back to a different owner.
export async function selectLiveTemplate<T>(
  id:string|null|undefined,routerId:string|null,linked:string|null|undefined,
  byId:(key:string)=>Promise<T|null>,defaultFor:(key:string|null)=>Promise<T|null>,
){
  return id ? byId(id) : ((routerId ? await defaultFor(routerId) : null) ??
    (linked ? byId(linked) : defaultFor(null)));
}

export async function resolvePrintTemplate(
  db: Pick<DB, 'routerProfileTemplate' | 'voucherTemplate'>,
  profile: Pick<Inputs, 'id' | 'voucherTemplateId'>,
  routerId: string | null,
  explicit: string | null,
) {
  const custom =
    !explicit && routerId
      ? await db.routerProfileTemplate.findUnique({
          where: { routerId_profileId: { routerId, profileId: profile.id } },
          select: { templateId: true },
        })
      : null;
  const id = explicit || custom?.templateId;
  const defaultFor = (routerId: string | null) =>
    db.voucherTemplate.findFirst({
      where: { routerId, isActive: true, isDefault: true },
      orderBy: { id: 'asc' },
    });
  const byId = (id: string) => db.voucherTemplate.findUnique({ where: { id } });
  const template = await selectLiveTemplate(id,routerId,profile.voucherTemplateId,byId,defaultFor);
  if (!template?.isActive || (template.routerId && template.routerId !== routerId))
    throw voucherInputError('اختر قالبًا نشطًا ينتمي للراوتر المحدد أو قالبًا عامًا.');
  return template;
}

// Preview and first write both resolve precedence. Later parts use the immutable
// design accepted by the first write, even if a default changes mid-batch.
export async function issueLayout(
  db: DB,
  profile: Inputs,
  routerId: string | null,
  explicit: string | null,
  quantity: number,
  mode: string,
  proof?: string,
) {
  mode = normalizeVoucherCreationMode(mode) ?? '';
  if (
    !mode ||
    process.env.VOUCHER_PDF_ENABLED === 'false' ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > 25000 ||
    (explicit !== null && (typeof explicit !== 'string' || !explicit.trim() || explicit.length > 191))
  )
    throw voucherInputError('راجع بيانات الطباعة.');
  const t = await resolvePrintTemplate(db, profile, routerId, explicit);
  if (!t.visualConfig || !t.backgroundImage)
    throw voucherInputError('يجب اختيار قالب مرئي بصورة. احتفظ بالقالب القديم حتى تعتمد نسخة مرئية.');
  const { size, items, mode: layoutMode, fit, a4 } = t.visualConfig as Record<string, unknown>;
  const d = parseCardDesign({
    version: 1,
    name: 'PDF',
    size,
    items,
    mode: layoutMode,
    fit,
    background: designImageFromDataUrl(t.backgroundImage),
  });
  const grid = sheetLayout(d.size.width, d.size.height, (a4 ?? {}) as Record<string, number>);
  if (
    !grid?.valid ||
    !d.items.some((i) => i.field === 'username') ||
    (mode === 'different' && !d.items.some((i) => i.field === 'password'))
  )
    throw voucherInputError('تحقق من سعة الورقة وحقول رقم الكرت وكلمة المرور.');
  const visualConfig = t.visualConfig as Prisma.InputJsonObject;
  const designId = createHash('sha256')
    .update(JSON.stringify([t.name, visualConfig]))
    .update(t.backgroundImage)
    .digest('hex');
  const stamp = createHash('sha256')
    .update(
      JSON.stringify([profile.id, profile.updatedAt, routerId, t.id, t.updatedAt, quantity, mode, designId]),
    )
    .digest('hex');
  if (proof !== undefined) {
    if (proof !== stamp)
      throw voucherInputError('تغيّرت الباقة أو القالب بعد المعاينة. راجع الملخص قبل الإصدار.', 'CONFLICT');
    await db.voucherPrintDesign.upsert({
      where: { id: designId },
      update: {},
      create: { id: designId, name: t.name, visualConfig, backgroundImage: t.backgroundImage },
    });
  }
  return {
    summary: {
      stamp,
      template: t.name,
      ...d.size,
      cols: grid.cols,
      rows: grid.rows,
      capacity: grid.capacity,
      pages: Math.ceil(quantity / grid.capacity),
      last: 1 + ((quantity - 1) % grid.capacity),
    },
    designId,
  };
}

// The stock preview and the worker must identify the same immutable artwork.
// Read each design at most once. Never materialise background blobs in preview.
export async function pinnedStockDesigns(
  db: DB,
  rows: readonly { batchCode: string | null }[],
  withImages: boolean,
) {
  const codes = [...new Set(rows.flatMap((v) => (v.batchCode ? [v.batchCode] : [])))];
  const batches = codes.length
    ? await db.voucherIssueBatch.findMany({
        where: { batchCode: { in: codes }, printDesignId: { not: null } },
        select: { batchCode: true, printDesignId: true, profileSnapshot: true },
      })
    : [];
  const active = batches.filter((b) => !JSON.parse(b.profileSnapshot).transferred);
  const ids = [...new Set(active.map((b) => b.printDesignId!))];
  if (ids.length > 16) throw voucherInputError('قسّم الكروت حسب التصميم الأصلي. الحد 16 تصميمًا.');
  const designs = ids.length
    ? await db.voucherPrintDesign.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, visualConfig: true, createdAt: true, backgroundImage: withImages },
      })
    : [];
  if (designs.length !== ids.length) throw voucherInputError('تعذّر التحقق من التصميم الأصلي للدفعة.');
  const byId = new Map(
    designs.map((d) => [
      d.id,
      {
        ...d,
        id: 'original-' + d.id,
        updatedAt: d.createdAt,
        routerId: null,
        backgroundImage: d.backgroundImage ?? null,
        isActive: true,
        isDefault: false,
        htmlTemplate: '',
      },
    ]),
  );
  return new Map(active.map((b) => [b.batchCode, byId.get(b.printDesignId!)!]));
}
