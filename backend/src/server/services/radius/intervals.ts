import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { fallbackSeconds } from '../session-freshness';

const interval = z
  .object({
    routerId: z.string().min(1).max(191),
    service: z.enum(['hotspot', 'pppoe']),
    seconds: z.number().int().min(60).max(86400),
    missed: z.number().int().min(2).max(10),
    margin: z.number().int().min(0).max(300),
    confirmed: z.literal(true),
  })
  .strict();

export async function windowFor(db: Pick<PrismaClient, '$queryRaw'>, routerId: string, service: string) {
  const [row] = await db.$queryRaw<Array<{ windowSeconds: bigint; verifiedAt: Date }>>`
    SELECT windowSeconds,verifiedAt FROM radius_windows WHERE routerId=${routerId} AND service=${service}`;
  return {
    windowSeconds: Number(row?.windowSeconds ?? fallbackSeconds),
    verified: !!row,
    verifiedAt: row?.verifiedAt ?? null,
  };
}

// This is an operator attestation after a service-specific check. Never
// provision a NAS or count the attestation itself as proof of a live link.
export async function recordInterval(db: PrismaClient, actorId: string, input: unknown) {
  const x = interval.parse(input);
  return db.$transaction(
    async (tx) => {
      const user = await tx.adminUser.findUniqueOrThrow({
        where: { id: actorId, isActive: true, role: 'SUPER_ADMIN' },
        select: { id: true },
      });
      const nas = await tx.router.findUniqueOrThrow({
        where: { id: x.routerId, authMode: 'radius', isActive: true },
        select: { connection: { select: { service: true } } },
      });
      const service = nas.connection?.service;
      if (service && service !== 'both' && service !== (x.service === 'hotspot' ? 'hotspot' : 'ppp'))
        throw Error('Service mismatch');
      await tx.$executeRaw`INSERT INTO radius_service_intervals(routerId,service,seconds,missed,margin,verifiedAt,actorId)
      VALUES (${x.routerId},${x.service},${x.seconds},${x.missed},${x.margin},UTC_TIMESTAMP(3),${user.id})
      ON DUPLICATE KEY UPDATE seconds=VALUES(seconds),missed=VALUES(missed),margin=VALUES(margin),
        verifiedAt=VALUES(verifiedAt),actorId=VALUES(actorId)`;
      const result = await windowFor(tx, x.routerId, x.service);
      if (!result.verified) throw Error('Changed NAS identity');
      await tx.activityLog.create({
        data: {
          userId: user.id,
          username: user.id,
          userRole: 'SUPER_ADMIN',
          action: 'RADIUS_INTERVAL_VERIFIED',
          module: 'session',
          description: 'تأكيد فاصل المحاسبة المرصود دون تغيير إعدادات الجهاز',
          metadata: JSON.stringify({ ...x, ...result }),
        },
      });
      return result;
    },
    { isolationLevel: 'Serializable' },
  );
}
