import type { Prisma } from '@prisma/client';
import { isEncryptedSecret, withVaultReader } from '../../crypto/secret-vault.ts';

// Only called inside a serializable write transaction by a global manager.
// Read legacy and sealed rows in bounded pages, without persisting a fingerprint.
export async function nasSecretInUse(tx: Pick<Prisma.TransactionClient, 'router'>, proposed: string, except?: string) {
  return withVaultReader(async read => {
    let cursor = '';
    for (;;) {
      const clients: { id:string; secret:string }[] = await tx.router.findMany({
        where: { id: { gt:cursor, ...(except && { not:except }) } },
        orderBy: { id:'asc' }, take:128, select:{ id:true, secret:true },
      });
      for (const {secret} of clients) {
        if ((isEncryptedSecret(secret) ? await read(secret) : secret) === proposed) return true;
      }
      if (clients.length < 128) return false;
      cursor = clients[clients.length - 1].id;
    }
  });
}
