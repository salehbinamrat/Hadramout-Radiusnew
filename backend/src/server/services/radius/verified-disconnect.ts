import { isIP } from 'node:net';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { decryptSecret } from '@/server/crypto/secret-vault';
import type { sendDisconnectRequest } from './coa.service';

const openSessions = (username: string) => ({ username, acctstoptime: null });
export const sessionFields = {
  radacctid: true, acctuniqueid: true, username: true, nasipaddress: true,
  acctsessionid: true, framedipaddress: true, acctstarttime: true,
} as const;
type SessionRow = Prisma.radacctGetPayload<{ select: typeof sessionFields }>;
type DisconnectTarget = { voucherId?: string; username: string; routerId: string | null; createdAt: Date };

// Coalesce simultaneous quota, pause and retry requests across backend workers.
// Use the immutable local accounting row, never a user name or a client-supplied key.
// The lease outlives both radclient attempts. Only its owner may extend it after ACK.
async function claimVoucherDisconnect(id: bigint) {
  const jobKey = 'card_dc_' + id;
  const acquiredAt = new Date();
  const data = {
    ownerToken: crypto.randomUUID(),
    acquiredAt,
    expiresAt: new Date(acquiredAt.getTime() + 30_000),
  };
  const created = await prisma.cronLock.createMany({ data: [{ jobKey, ...data }], skipDuplicates: true });
  if (!created.count) {
    const won = await prisma.cronLock.updateMany({
      where: { jobKey, expiresAt: { lte: acquiredAt } }, data,
    });
    if (!won.count) {
      const previous = await prisma.cronLock.findUnique({
        where: { jobKey }, select: { ownerToken: true, expiresAt: true },
      });
      return previous && previous.expiresAt > acquiredAt && previous.ownerToken.startsWith('ack:')
        ? 'ack' : 'pending';
    }
  }
  return { jobKey, ownerToken: data.ownerToken };
}

async function sendForVoucher(
  voucherId: string, routerId: string, row: SessionRow,
  dispatch: () => ReturnType<typeof sendDisconnectRequest>,
) {
  const claim = await claimVoucherDisconnect(row.radacctid);
  if (typeof claim === 'string') return claim === 'ack';
  let acknowledged = false;
  try {
    acknowledged = (await dispatch()).success;
  } catch { /* No positive response. Leave all accounting counters intact. */ }
  // Network I/O stays outside the transaction. Fence both positive and negative
  // replies: a worker may resume after another request has reclaimed this row.
  return prisma.$transaction(async tx => {
    const now = new Date();
    const retained = await tx.cronLock.updateMany({
      where: { ...claim, expiresAt: { gt: now } },
      data: acknowledged
        ? { ownerToken: 'ack:' + claim.ownerToken, expiresAt: new Date(now.getTime() + 300_000) }
        : { ownerToken: 'pending:' + claim.ownerToken },
    });
    if (retained.count !== 1) return false;
    // Stop may already have arrived. Only change transport evidence.
    await tx.radiusAttempt.updateMany({
      where: { voucherId, routerId, sourceIp: row.nasipaddress, sessionKey: row.acctuniqueid, outcome: 'ACCEPT' },
      data: { disconnectAck: acknowledged },
    });
    return acknowledged;
  });
}

export async function disconnectSessions(target: DisconnectTarget, send: typeof sendDisconnectRequest, current: () => Promise<boolean>,
  selected?: SessionRow[], acknowledged?: Set<bigint>) {
  const live = openSessions(target.username);
  const sessions = selected ?? await prisma.radacct.findMany({
    where: live, orderBy: { radacctid: 'asc' }, take: 32, select: sessionFields,
  });
  let confirmed = 0;
  for (const row of sessions) {
    if (!row.acctsessionid || row.username !== target.username || (row.acctstarttime && row.acctstarttime < target.createdAt) ||
        /^(hs-sync-|mt-sync-)/.test(row.acctsessionid)) continue;
    const ip = row.nasipaddress;
    if (target.voucherId && (!row.acctuniqueid || !row.acctstarttime ||
        !/^[a-zA-Z0-9_.@+-]{1,64}$/.test(target.username) ||
        !/^[a-zA-Z0-9_.:+-]{1,64}$/.test(row.acctsessionid) ||
        isIP(ip) !== 4 || !row.radacctid)) continue;
    // Ownership checks may wait for other workers. Resolve the NAS, grant and
    // exact live session after that wait, never from a pre-check snapshot.
    if (!await current()) break;
    const routers = await prisma.router.findMany({
      where: { OR: [{ nasname: ip }, { ipAddress: ip }] }, take: 2,
      select: { id: true, authMode: true, isActive: true, secret: true, coaPort: true },
    });
    const router = routers[0];
    if (routers.length !== 1 || !router?.secret || !router.isActive || router.authMode !== 'radius') continue;
    if (target.routerId && target.routerId !== router.id) {
      if (!target.voucherId || !await prisma.voucherRadiusGrant.findFirst({
        where: { voucherId: target.voucherId, ownerId: target.routerId, routerId: router.id },
        select: { voucherId: true },
      })) continue;
    }
    const identity = { ...live, acctsessionid: row.acctsessionid, nasipaddress: ip };
    // One fresh read proves both uniqueness and ownership, including case-sensitive identifiers.
    const matches = await prisma.radacct.findMany({ where: identity, take: 2, select: sessionFields });
    const fresh = matches[0];
    if (matches.length !== 1 || fresh.radacctid !== row.radacctid || fresh.acctuniqueid !== row.acctuniqueid ||
        fresh.username !== row.username || fresh.acctsessionid !== row.acctsessionid || fresh.nasipaddress !== ip ||
        fresh.framedipaddress !== row.framedipaddress || fresh.acctstarttime?.getTime() !== row.acctstarttime?.getTime()) continue;
    try {
      const nasSecret = decryptSecret(router.secret);
      if (!nasSecret) continue;
      const dispatch = () => send({ username: target.username, acctSessionId: row.acctsessionid, nasIpAddress: ip,
        nasSecret, coaPort: router.coaPort, framedIpAddress: target.voucherId && !isIP(row.framedipaddress) ? undefined : row.framedipaddress || undefined });
      if (target.voucherId) {
        // RFC 5176 ACK confirms the NAS decision. Only accounting supplies final usage.
        if (await sendForVoucher(target.voucherId, router.id, row, dispatch)) {
          confirmed++;
          acknowledged?.add(row.radacctid);
        }
        continue;
      }
      if (!(await dispatch()).success) continue;
      // A concurrent Stop or address reassignment wins over a delayed ACK.
      const closed = await prisma.radacct.updateMany({
        where: { ...identity, radacctid: row.radacctid, acctuniqueid: row.acctuniqueid,
          framedipaddress: row.framedipaddress, acctstarttime: row.acctstarttime },
        data: { acctstoptime: new Date(), acctterminatecause: 'Admin-Reset' },
      });
      if (closed.count === 1) confirmed++;
    } catch { /* Keep unconfirmed sessions open for a targeted retry. */ }
  }
  return confirmed;
}

// Both administrative APIs resolve operator scope before calling this helper.
// Access to a secondary NAS by itself never grants control over another owner's stock.
export async function disconnectSelectedVoucher(routerId: string, row: SessionRow, send: typeof sendDisconnectRequest) {
  const card = await prisma.hotspotVoucher.findUnique({
    where: { code: row.username }, select: { id: true, code: true, routerId: true, createdAt: true, updatedAt: true },
  });
  if (!card || card.code !== row.username || card.routerId !== routerId) return false;
  const count = await disconnectSessions({
    voucherId: card.id, username: card.code, routerId, createdAt: card.createdAt,
  }, send, async () => {
    if (await prisma.pppoeUser.findUnique({ where: { username: card.code }, select: { id: true } })) return false;
    return Boolean(await prisma.hotspotVoucher.findFirst({
      where: { id: card.id, routerId, updatedAt: card.updatedAt, code: card.code }, select: { id: true },
    }));
  }, [row]);
  return count === 1;
}
