import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { authority, audit, deny, id, scoped, type Credential } from './authority';

const reference = { id, revision: z.number().int().positive(), confirm: z.literal(true) };
const removal = z.discriminatedUnion('kind', [
  z.object({ ...reference, kind: z.literal('antenna') }).strict(),
  z.object({ ...reference, kind: z.literal('terminal'), updatedAt: z.string().datetime() }).strict(),
]);

// No network or provider calls. Recheck the session, assignment and device
// generation under the same transaction that retires this specific link.
export async function removeDevice(credentials: Credential, data: unknown) {
  const request = removal.parse(data);
  const { kind, id: resourceId, revision } = request;
  const archive = kind === 'antenna' ? await import('@/server/antennas/service') : null;
  return prisma.$transaction(async tx => {
    const ctx = await authority(tx, credentials, true);
    const { organizationId, userId } = ctx.member;
    const key = { kind, resourceId };
    const binding = await tx.managementResource.findUnique({ where: { kind_resourceId: key } });
    if (!binding?.routerId || binding.organizationId !== organizationId || binding.resourceId !== resourceId) deny();
    const routerId = binding.routerId;
    const rights = kind === 'antenna' ? 'antennas' : 'starlink';
    scoped(ctx, `${rights}.view`, [routerId]);
    scoped(ctx, `${rights}.remove`, [routerId]);
    if (request.kind === 'antenna') {
      const row = await tx.antennaNode.findUnique({ where: { id: resourceId } });
      if (!row || row.id !== resourceId || row.state === 'ARCHIVED' || row.revision !== revision ||
          (row.routerId !== routerId && row.routerId !== 'airOS-local') ||
          binding.proof !== row.fingerprint + '@' + row.createdAt.toISOString() || row.request === 'backup') deny();
      const now = new Date();
      const change = await archive!.prepareArchive(tx, row, userId, now);
      const updated = await tx.antennaNode.updateMany({
        where: { id: resourceId, revision, OR: [{ lease: null }, { leaseUntil: { lt: now } }] },
        data: { ...change, revision: { increment: 1 }, lease: null, leaseUntil: null },
      });
      if (updated.count !== 1) deny();
    } else {
      const row = await tx.starlinkTerminal.findUnique({
        where: { id: resourceId }, select: { id:true, routerId:true, linkVersion:true, createdAt:true, updatedAt:true },
      });
      if (!row || row.id !== resourceId || row.routerId !== routerId || row.linkVersion !== revision ||
          request.updatedAt !== row.updatedAt.toISOString() ||
          binding.proof !== row.linkVersion + '@' + row.createdAt.toISOString()) deny();
      // Shared service profiles and their billing belong to a separate review.
      const updated = await tx.starlinkTerminal.updateMany({
        where: { id: resourceId, routerId, updatedAt: row.updatedAt, linkVersion: revision, profiles: { none: {} } },
        data: { routerId:null, areaId:null, wanPort:null, endpointKey:null,
          updatedAt: new Date(Math.max(Date.now(), +row.updatedAt + 1)), linkVersion: { increment: 1 } },
      });
      if (updated.count !== 1) deny();
    }
    await tx.managementResource.delete({ where: { kind_resourceId: key } });
    await audit(tx, userId, kind === 'antenna' ? 'ANTENNA_ARCHIVE' : 'TERMINAL_DETACH',
      organizationId, ctx.member, resourceId, { routerId, revision, kind });
    return { removed: true };
  }, { isolationLevel: 'Serializable' });
}
