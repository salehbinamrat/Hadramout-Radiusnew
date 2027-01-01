import type { PrismaClient } from '@prisma/client';
import { storedUsageDurationToSeconds } from '@/lib/radius-quota';
import { intersectRouterScope, type OperatorScope } from '@/server/auth/tenant-scope';
import { readVoucherUsageWithin } from './radacct-retention';

// Access follows the owning network. Permission to use a card at another NAS
// does not grant that network's staff permission to inspect the card.
export async function readVoucherBalance(db: PrismaClient, operator: OperatorScope, id: string) {
  const scope = intersectRouterScope(operator);
  if (!scope.allowed || operator.isDenied) return null;
  return db.$transaction(async tx => {
    const card = await tx.hotspotVoucher.findFirst({
      where: { id, ...scope.where, retiredAt:null },
      select: {
        id: true, code: true, status: true, firstLoginAt: true, expiresAt: true, cancelledAt: true,
        pausedAt: true, pauseFreeze: true, pauseDeadline: true,
        profile: { select: { name:true, validityUnit:true, validityValue:true, usageQuota: true, usageDuration: true, usageDurationUnit: true } },
      },
    });
    if (!card || card.id !== id) return null;
    // Never attribute a subscriber's traffic to a conflicting voucher.
    if (await tx.pppoeUser.findUnique({ where: { username: card.code }, select: { id: true } })) return null;
    const snapshot = await readVoucherUsageWithin(tx, card.code);
    const { liveUsage, archivedUsage, sessionCount, activeSessionCount, inputCount,
      outputCount, durationCount, hasArchive } = snapshot;
    const uploaded = liveUsage.totalInputBytes + archivedUsage.archivedInputBytes;
    const downloaded = liveUsage.totalOutputBytes + archivedUsage.archivedOutputBytes;
    const used = uploaded + downloaded;
    const seconds = liveUsage.totalSessionTimeSeconds + archivedUsage.archivedSessionTime;
    const limit = card.profile.usageQuota;
    if (limit !== null && limit <= 0n) throw new Error('Invalid quota');
    const duration = storedUsageDurationToSeconds(card.profile.usageDuration, card.profile.usageDurationUnit);
    const frozen = !!card.pausedAt && card.pauseFreeze;
    const measured = hasArchive || inputCount > 0 || outputCount > 0;
    const timed = hasArchive || durationCount > 0;
    const latest = await tx.radacct.aggregate({where:{username:card.code},_max:{receivedAt:true}});
    return {
      code:card.code, profile:card.profile.name, validityUnit:card.profile.validityUnit, validityValue:card.profile.validityValue,
      firstLoginAt:card.firstLoginAt?.toISOString() ?? null, lastReceipt:latest._max.receivedAt?.toISOString() ?? null,
      lastArchivedEvent: snapshot.lastArchivedEvent?.toISOString() ?? null,
      checkedAt: new Date().toISOString(),
      status: card.cancelledAt ? 'CANCELLED' : card.pausedAt ? (frozen ? 'FROZEN' : 'STOPPED') : card.status,
      expiresAt: (card.expiresAt ?? (frozen && !card.firstLoginAt ? card.pauseDeadline : null))?.toISOString() ?? null,
      frozenSeconds: frozen && card.firstLoginAt && card.pauseDeadline && card.pausedAt
        ? Math.max(0, Math.ceil((+card.pauseDeadline - +card.pausedAt) / 1000)) : null,
      sessionCount, activeSessionCount, hasArchive,
      partialBytes: inputCount < sessionCount || outputCount < sessionCount,
      partialTime: durationCount < sessionCount,
      uploadBytes: hasArchive || inputCount ? uploaded.toString() : null,
      downloadBytes: hasArchive || outputCount ? downloaded.toString() : null,
      usedBytes: measured ? used.toString() : null,
      limitBytes: limit?.toString() ?? null,
      remainingBytes: limit !== null && measured && inputCount === sessionCount && outputCount === sessionCount ? (used < limit ? limit - used : 0n).toString() : null,
      usedSeconds: timed ? seconds : null,
      limitSeconds: duration,
      remainingSeconds: duration !== null && timed && durationCount === sessionCount ? Math.max(0, duration - seconds) : null,
    };
  }, { isolationLevel: 'RepeatableRead' });
}
