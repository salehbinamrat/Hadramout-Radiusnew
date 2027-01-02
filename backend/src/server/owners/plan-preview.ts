import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { workloadGuard } from '@/server/runtime/workload-guard';
import { designImageFromDataUrl } from '@/lib/voucher-design-file';
import { printedQuota } from '../services/voucher-output';
import { selectedArtwork, editionTerms } from './edition-terms';
import { previewPdf } from '@/server/services/voucher-preview-pdf';
import { authority, scoped, enabled, id, deny, type Credential } from './authority';
import { plansEnabled, pinned, destinationProof } from './plan-access';

const payload = z
  .object({ op: z.literal('preview_pdf'), pointId:id.optional(),profileId: id, revision: z.number().int().positive() })
  .strict();
type Actor = { root: string; organizationId: string } | { credential: Credential };

export async function previewEdition(actor: Actor, value: unknown) {
  enabled();
  if (!plansEnabled()) deny();
  const { profileId, revision,pointId } = payload.parse(value);
  const access = () =>
    prisma.$transaction(
      async (db) => {
        const ctx = 'credential' in actor ? await authority(db, actor.credential, true) : null;
        const org = 'organizationId' in actor ? id.parse(actor.organizationId) : ctx!.member.organizationId;
        const who = 'root' in actor ? actor.root : ctx!.member.userId;
        if (
          !ctx &&
          !(await db.adminUser.findFirst({ where: { id: who, role: 'SUPER_ADMIN', isActive: true } }))
        )
          deny();
        const row = await db.planEdition.findUnique({
          where: { profileId },
          include: { profile: true, resource: true, destinations: destinationProof },
        });
        if (
          !row ||
          row.profileId !== profileId ||
          row.revision !== revision ||
          !row.designId ||
          row.resource.organizationId !== org ||
          !pinned(row.destinations, org) ||
          !(await db.managementOrganization.findFirst({ where: { id: org, active: true } }))
        )
          deny();
        if (ctx) {
          for (const op of ['plans.view', 'templates.view', 'templates.preview_pdf'] as const)
            scoped(
              ctx,
              op,
              row.destinations.map((d) => d.routerId),
            );
        }
        const terms=(await editionTerms(db,org,[profileId])).get(profileId);
        const designId=selectedArtwork(row.designId,terms,pointId,row.destinations.map(t=>t.routerId));
        const point=pointId?await db.router.findUniqueOrThrow({where:{id:pointId},select:{name:true}}):null;
        return {
          who,terms,designId,point,
          stamp: JSON.stringify([
            org,
            designId,pointId,point?.name,row.revision,
            ctx?.member.id,
            ctx?.member.version,
            ctx?.member.organization.version,
          ]),
          row,
        };
      },
      { isolationLevel: 'Serializable' },
    );
  const { who, stamp, row,terms,designId,point } = await access();
  const slot = workloadGuard.acquire('voucher_print', who);
  if (!slot.acquired) deny();
  try {
    const design = await prisma.voucherPrintDesign.findUniqueOrThrow({ where: { id: designId! } });
    const { size, mode, fit, a4, items } = design.visualConfig as Record<string, unknown>;
    const p = row.profile;
    const { bytes } = await previewPdf(
      {
        name: 'PDF',
        version: 2,
        size,
        mode,
        fit,
        items,
        a4: { columns: 3, rows: 7, marginMm: 6, gapMm: 3, distribution: 'manual', ...(a4 ?? {}) },
        background: designImageFromDataUrl(design.backgroundImage),
      },
      12,
      {
        network:point?.name,
        price: p.sellingPrice,
        profile: row.title,
        quota: printedQuota(p.usageQuota,terms?.unit),
        validity: p.validityValue + ' أيام',
        duration: p.usageDuration ? p.usageDuration + ' دقيقة' : 'غير محدود',
        usageScope: 'معاينة فقط · ' + row.destinations.length + ' وجهات',
      },
    );
    if ((await access()).stamp !== stamp) deny();
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="plan-preview.pdf"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } finally {
    slot.release?.();
  }
}
