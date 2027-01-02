import { isIP } from 'node:net';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { decryptSecret } from '@/server/crypto/secret-vault';
import type { sendDisconnectRequest } from './coa.service';

export type DisconnectEvidence = {
  transport: 'not-submitted' | 'submitted' | 'ack' | 'rejected' | 'unavailable';
  accounting: 'unavailable' | 'open' | 'stop' | 'administrative-stop';
  retry: 'review' | 'check-accounting' | 'none';
};

const openSessions = (username: string) => ({ username, acctstoptime: null });
export const sessionFields = {
  radacctid: true, acctuniqueid: true, username: true, nasipaddress: true,
  acctsessionid: true, framedipaddress: true, acctstarttime: true,
} as const;
type SessionRow = Prisma.radacctGetPayload<{ select: typeof sessionFields }>;
type DisconnectTarget = { expiry?: boolean; retired?: boolean; voucherId?: string; username: string; routerId: string | null; createdAt: Date };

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

export const stopFields = {
  ...sessionFields, acctstoptime: true, acctupdatetime: true, acctterminatecause: true,
} as const;
type ClosedRow = Prisma.radacctGetPayload<{ select: typeof stopFields }>;

// This certifies an observed end for this exact session, not why the session ended.
// FreeRADIUS can record a Stop with whole-second precision.
export function measuredSessionEnd(row: SessionRow, closed: ClosedRow, since?: Date) {
  if (!row.acctstarttime || !closed.acctstoptime || !sameSession(row, closed)) return false;
  const stop = +closed.acctstoptime;
  if (since && stop < +since && stop !== Math.floor(+since / 1000) * 1000) return false;
  return stop >= +row.acctstarttime && stop <= Date.now() &&
    (!closed.acctupdatetime || (+closed.acctupdatetime >= +row.acctstarttime && +closed.acctupdatetime <= stop)) &&
    !['NAS-Reboot','NAS-Reboot-Cleanup','Stale-Session-Cleanup','Session-Timeout-Cron'].includes(closed.acctterminatecause);
}

// A positive Disconnect reply proves receipt, not the final counters. Never
// synthesize a Stop here. SQL accounting may complete before or after the ACK.
async function hasAdministrativeStop(row: SessionRow, evidence?: DisconnectEvidence) {
  if (!row.acctstarttime) return false;
  const closed = await prisma.radacct.findFirst({
    where: {
      radacctid: row.radacctid, acctuniqueid: row.acctuniqueid, username: row.username,
      acctsessionid: row.acctsessionid, nasipaddress: row.nasipaddress,
      framedipaddress: row.framedipaddress, acctstarttime: row.acctstarttime,
      acctstoptime: { not: null },
    },
    select: stopFields,
  });
  if (!closed?.acctstoptime || !sameSession(row, closed)) {
    if (evidence) {
      const open = await prisma.radacct.findFirst({
        where: {radacctid:row.radacctid, acctstoptime:null}, select:sessionFields,
      });
      if (open && sameSession(row,open)) evidence.accounting='open';
    }
    return false;
  }
  const valid = measuredSessionEnd(row, closed);
  if (valid && evidence) {
    evidence.accounting = closed.acctterminatecause === 'Admin-Reset' ? 'administrative-stop' : 'stop';
    evidence.retry = 'none';
  }
  return valid && closed.acctterminatecause === 'Admin-Reset';
}

function sameSession(row: SessionRow, fresh: SessionRow) {
  return fresh.radacctid === row.radacctid && fresh.acctuniqueid === row.acctuniqueid &&
    fresh.username === row.username && fresh.acctsessionid === row.acctsessionid &&
    fresh.nasipaddress === row.nasipaddress && fresh.framedipaddress === row.framedipaddress &&
    fresh.acctstarttime?.getTime() === row.acctstarttime?.getTime();
}

// Voucher callers track Stop in the pause state machine and count ACKs here.
// PPPoE callers count measured closures. Both can request the separate ACK set.
export async function disconnectSessions(target: DisconnectTarget, send: typeof sendDisconnectRequest, current: () => Promise<boolean>,
  selected?: SessionRow[], acknowledged?: Set<bigint>, evidence?: DisconnectEvidence) {
  const live = openSessions(target.username);
  const sessions = selected ?? await prisma.radacct.findMany({
    where: live, orderBy: { radacctid: 'asc' }, take: 32, select: sessionFields,
  });
  let confirmed = 0;
  for (const row of sessions) {
    if (!row.acctsessionid || row.username !== target.username || (row.acctstarttime && row.acctstarttime < target.createdAt) ||
        /^(hs-sync-|mt-sync-)/.test(row.acctsessionid)) continue;
    const ip = row.nasipaddress;
    if (!row.acctuniqueid || !row.acctstarttime || !row.radacctid) continue;
    if (target.voucherId && (
        !/^[a-zA-Z0-9_.@+-]{1,64}$/.test(target.username) ||
        !/^[a-zA-Z0-9_.:+-]{1,64}$/.test(row.acctsessionid) ||
        isIP(ip) !== 4)) continue;
    // Ownership checks may wait for other workers. Resolve the NAS, grant and
    // exact live session after that wait, never from a pre-check snapshot.
    if (!await current()) break;
    const routers = await prisma.router.findMany({
      where: { OR: [{ nasname: ip }, { ipAddress: ip, connection: null }] }, take: 2,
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
    // HotSpot can match the Framed-IP-Address. Refuse an ambiguous destination
    // even if the other open session belongs to a different username. Keep the
    // exact session check below and repeat both checks after acquiring the lease.
    const exact = { username: target.username, acctsessionid: row.acctsessionid };
    const identity: Prisma.radacctWhereInput = {
      acctstoptime: null, nasipaddress: ip,
      ...(target.voucherId && isIP(row.framedipaddress)
        ? { OR: [exact, { framedipaddress: row.framedipaddress }] } : exact),
    };
    // One fresh read proves both uniqueness and ownership, including case-sensitive identifiers.
    const matches = await prisma.radacct.findMany({ where: identity, take: 2, select: sessionFields });
    const fresh = matches[0];
    if (matches.length !== 1 || !sameSession(row, fresh)) continue;
    try {
      const nasSecret = decryptSecret(router.secret);
      if (!nasSecret) continue;
      const dispatch = async () => {
        // Acquiring the voucher lease can wait. Recheck the immutable row
        // and the caller's authority after that wait, before sending.
        if (target.voucherId) {
          if (!await current()) throw Error('No longer authorized');
          if (target.expiry) {
            // A code match is not enough, in particular for a system card
            // with no primary router. Recheck the service view after waiting.
            const permitted = await prisma.$queryRaw<Array<{id:string}>>`
              SELECT v.id FROM hotspot_vouchers v
              JOIN voucher_nas_access av ON av.voucherId=v.id AND av.routerId=${router.id}
              WHERE v.id=${target.voucherId} AND v.status='EXPIRED' AND v.retired_at IS NULL
                AND v.pausedAt IS NULL AND v.cancelledAt IS NULL AND BINARY v.code=BINARY ${target.username}
                AND NOT EXISTS (SELECT 1 FROM pppoe_users p WHERE p.username=v.code)
              LIMIT 1`;
            if (!permitted.length) throw Error('Expiry target changed');
          }
          if (target.retired) {
            // A queued retry must still refer to a HotSpot NAS in the original
            // scope, including for system cards without a primary router.
            const permitted = await prisma.$queryRaw<Array<{id:string}>>`
              SELECT v.id FROM hotspot_vouchers v
              JOIN voucher_nas_access av ON av.voucherId=v.id AND av.routerId=${router.id}
              WHERE v.id=${target.voucherId} AND v.retired_at IS NOT NULL AND BINARY v.code=BINARY ${target.username}
                AND NOT EXISTS (SELECT 1 FROM pppoe_users p WHERE p.username=v.code)
              LIMIT 1`;
            if (!permitted.length) throw Error('Target no longer verified');
            const {retirementTargetMatches}=await import('../retirement-queue');
            if(!await retirementTargetMatches(target.voucherId,row.radacctid,router.id))
              throw Error('Retirement target changed');
          }
          const latest = await prisma.radacct.findMany({ where:identity, take:2, select:sessionFields });
          if (latest.length !== 1 || !sameSession(row, latest[0])) throw Error('Session changed');
        }
        if (evidence) evidence.transport = 'submitted';
        const reply = await send({ username: target.username, acctSessionId: row.acctsessionid, nasIpAddress: ip,
          nasSecret, coaPort: router.coaPort, framedIpAddress: target.voucherId && !isIP(row.framedipaddress) ? undefined : row.framedipaddress || undefined });
        if (evidence) evidence.transport = reply.success ? 'ack' : reply.rejected ? 'rejected' : 'unavailable';
        return reply;
      };
      const attempt = () => target.voucherId ? sendForVoucher(target.voucherId, router.id, row, dispatch)
        : dispatch().then(reply=>reply.success);
      let ack:boolean;
      if (target.retired) {
        const {acquireCronLock,releaseCronLock}=await import('../cron-lock.service');
        const {createHash}=await import('node:crypto');
        const key='retired:'+createHash('sha256').update(router.id).digest('hex').slice(0,48);
        const owner=await acquireCronLock(key,120_000);
        if(!owner) continue;
        try { ack=await attempt(); } finally { await releaseCronLock(key,owner); }
      } else ack=await attempt();
      if (!ack) {
        if (evidence && evidence.transport === 'submitted') evidence.transport = 'unavailable';
        continue;
      }
      acknowledged?.add(row.radacctid);
      if (evidence) { evidence.transport = 'ack'; evidence.retry = 'check-accounting'; }
      if (target.voucherId) confirmed++;
      if (!target.voucherId || evidence) {
        const stopped = await hasAdministrativeStop(row,evidence);
        if (!target.voucherId && stopped) confirmed++;
      }
    } catch { if (evidence?.transport === 'submitted') evidence.transport = 'unavailable'; }
  }
  return confirmed;
}

// Administrative actions report command receipt immediately. They do not
// block a web request waiting for an asynchronous Accounting-Stop.
export async function disconnectSelectedPppoe(
  routerId: string, row: SessionRow, send: typeof sendDisconnectRequest, owned: () => Promise<boolean>, evidence?: DisconnectEvidence,
) {
  const user = await prisma.pppoeUser.findUnique({
    where: { username: row.username }, select: { username: true, routerId: true, createdAt: true },
  });
  const receipts = new Set<bigint>();
  const closed = user && user.username === row.username && user.routerId === routerId
    ? await disconnectSessions(user, send, owned, [row], receipts, evidence) : 0;
  const disconnectAck = receipts.has(row.radacctid);
  return { success: disconnectAck, disconnectAck, adminStopObserved: closed === 1 };
}

// Both administrative APIs resolve operator scope before calling this helper.
// Access to a secondary NAS by itself never grants control over another owner's stock.
export async function disconnectSelectedVoucher(routerId: string, row: SessionRow, send: typeof sendDisconnectRequest, evidence?: DisconnectEvidence) {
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
  }, [row], undefined, evidence);
  return count === 1;
}
