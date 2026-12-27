import type { PrismaClient, adminUser } from '@prisma/client';
import type { Verify2faResult } from './two-factor';

type Snapshot = Pick<adminUser, 'id' | 'updatedAt' | 'twoFactorEnabled' | 'twoFactorLastCounter' | 'twoFactorBackupCodes' | 'twoFactorSecret'>;

export function twoFactorSnapshot(user: Snapshot) {
  return {
    id: user.id, isActive: true, updatedAt: user.updatedAt,
    twoFactorEnabled: user.twoFactorEnabled, twoFactorSecret: user.twoFactorSecret,
    twoFactorLastCounter: user.twoFactorLastCounter, twoFactorBackupCodes: user.twoFactorBackupCodes,
  };
}

// The session and the credential must both still match when committing.
// Throwing aborts the transaction, including deletion of the pending token.
export async function consumeTwoFactor(db: PrismaClient, user: Snapshot, token: string, result: Verify2faResult, lastLogin: Date) {
  const counter = result.newLastCounter;
  const codes = result.updatedBackupCodesJson;
  if (!user.twoFactorEnabled || !user.twoFactorSecret || !result.valid ||
      (counter === undefined) === (codes === undefined) ||
      (counter !== undefined && user.twoFactorLastCounter !== null && counter <= user.twoFactorLastCounter) ||
      (codes !== undefined && codes === user.twoFactorBackupCodes)) return false;

  const stale = new Error('Two-factor state changed');
  try {
    return await db.$transaction(async tx => {
      const consumed = await tx.adminTwoFactorPending.deleteMany({
        where: { token, userId: user.id, expiresAt: { gt: new Date() } },
      });
      if (consumed.count !== 1) return false;
      const changed = await tx.adminUser.updateMany({
        where: twoFactorSnapshot(user),
        data: {
          lastLogin, ...(counter !== undefined ? {twoFactorLastCounter: counter} : {}),
          ...(codes !== undefined ? {twoFactorBackupCodes: codes} : {}),
        },
      });
      if (changed.count !== 1) throw stale;
      return true;
    });
  } catch (error) {
    if (error === stale) return false;
    throw error;
  }
}
