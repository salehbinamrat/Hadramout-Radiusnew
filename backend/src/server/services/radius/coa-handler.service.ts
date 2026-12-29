import {routerOsTls} from '@/server/services/mikrotik/transport';
import 'server-only';
import { logInfo, logError } from '@/server/logger';
import { sendDisconnectRequest } from './coa.service';
import { disconnectSessions, sessionFields } from './verified-disconnect';
import { prisma } from '@/server/db/client';
import { getErrorMessage } from '@/lib/error-utils';
import { RouterOSAPI } from 'node-routeros';
import { decryptSecret } from '@/server/crypto/secret-vault';

interface RouterOSConnectOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  timeout: number;
}

/** Only the accounting owner can close a row after verifying its identity. */
export async function sendCoADisconnect(
  username: string, nasIpAddress: string, nasSecret: string,
  sessionId?: string, framedIp?: string, coaPort?: number,
) {
  if (!sessionId || !username || !nasSecret || /^(hs-sync-|mt-sync-)/.test(sessionId)) {
    return { success: false, coaSuccess: false, dbSuccess: false };
  }
  const result = await sendDisconnectRequest({
    username, nasIpAddress, nasSecret, acctSessionId: sessionId, framedIpAddress: framedIp, coaPort,
  });
  return { ...result, coaSuccess: result.success, dbSuccess: false };
}

/**
 * Disconnect all expired sessions
 * This should run periodically (every minute via cron)
 */
export async function disconnectExpiredSessions() {
  const { disconnectExpiredVoucherSessions } = await import('../voucher-access');
  return disconnectExpiredVoucherSessions();
}

/**
 * Helper: wrap a promise with a hard timeout (kills hanging TCP connections).
 * node-routeros `timeout` only applies after TCP connect, NOT during SYN phase.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e: unknown) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** Resolve the owner first. Local RouterOS and RADIUS have separate confirmation paths. */
export async function disconnectPPPoEUser(username: string) {
  const failed = { success: false, disconnected: false };
  const user = await prisma.pppoeUser.findUnique({
    where: { username },
    select: { id: true, username: true, routerId: true, createdAt: true, updatedAt: true,
      router: { select: { id: true, isActive: true, authMode: true, ipAddress: true, nasname: true, port: true } } },
  });
  const router = user?.router;
  if (!user || user.username !== username || !router?.isActive) return failed;
  const current = async () => !!await prisma.pppoeUser.findFirst({
    where: { id: user.id, username, routerId: router.id, updatedAt: user.updatedAt }, select: { id: true },
  });
  if (router.authMode === 'local') {
    const { kickPppoeSession } = await import('@/server/services/mikrotik/ppp-secret.service');
    const count = await kickPppoeSession(router.id, username, {
      host: router.ipAddress || router.nasname, port: router.port ?? 8728, current,
    });
    return { success: count > 0, disconnected: count > 0 };
  }
  if (router.authMode !== 'radius') return failed;
  const sessions = await prisma.radacct.findMany({
    where: { username, acctstoptime: null }, select: sessionFields, take: 33,
  });
  if (!sessions.length || sessions.length > 32) return failed;
  const count = await disconnectSessions(user, sendDisconnectRequest, current, sessions);
  return { success: count === sessions.length, disconnected: count > 0 };
}

/**
 * Disconnect multiple PPPoE users
 */
export async function disconnectMultiplePPPoEUsers(usernames: string[]) {
  const results = await Promise.allSettled(
    usernames.map((username) => disconnectPPPoEUser(username))
  );

  const disconnected = results.filter((r) => r.status === 'fulfilled' && r.value.success && r.value.disconnected).length;

  return {
    total: usernames.length,
    disconnected,
    failed: usernames.length - disconnected,
  };
}

/**
 * Add a framed IP address to a MikroTik firewall address-list immediately.
 */
export async function addToMikrotikAddressList(
  nasIpAddress: string,
  framedIp: string,
  listName = 'isolir'
): Promise<boolean> {
  if (!framedIp || framedIp === '0.0.0.0') return false;

  const matches = await prisma.router.findMany({
    where: { isActive: true, OR: [{ nasname: nasIpAddress }, { ipAddress: nasIpAddress, connection: null }] }, take: 2,
  });
  const nas = matches.length === 1 ? matches[0] : null;
  if (!nas || !nas.username || !nas.password) {
    logInfo(`[CoA] addToMikrotikAddressList: no NAS with API credentials for ${nasIpAddress}`);
    return false;
  }

  const targetIp = nas.ipAddress && nas.ipAddress !== nas.nasname ? nas.ipAddress : nas.nasname;
  const portsToTry = [nas.port || 8728].filter((p, i, arr) => Boolean(p) && arr.indexOf(p) === i);
  const nasUsername = nas.username;
  const nasPassword = nas.password;

  for (const port of portsToTry) {
    try {
      const result = await withTimeout(
        (async () => {
          const apiOpts: RouterOSConnectOptions = {
            host: targetIp,
            port, ...routerOsTls(port),
            user: nasUsername,
            password: decryptSecret(nasPassword),
            timeout: 10,
          };
          const api = new RouterOSAPI(apiOpts);
          api.on('error', (e: unknown) => logError(`[CoA] RouterOSAPI socket error for ${targetIp}:`, getErrorMessage(e)));
          try {
            await api.connect();

            const existing = await api.write('/ip/firewall/address-list/print', [
              `?list=${listName}`,
              `?address=${framedIp}`,
            ]);

            if (!existing || existing.length === 0) {
              await api.write('/ip/firewall/address-list/add', [
                `=list=${listName}`,
                `=address=${framedIp}`,
                '=comment=auto-isolated',
              ]);
            }

            return true;
          } finally {
            try { await api.close(); } catch { /* socket already closed */ }
          }
        })(),
        15000,
        `MikroTik API AddressList ${targetIp}:${port}`
      );

      if (result) {
        logInfo(`[CoA] ✓ Added ${framedIp} to address-list '${listName}' on ${targetIp}:${port}`);
        return true;
      }
    } catch (err: unknown) {
      logInfo(`[CoA] addToMikrotikAddressList port ${port}: ${getErrorMessage(err)}`);
    }
  }

  return false;
}

const coaHandlerService = {
  sendCoADisconnect,
  disconnectExpiredSessions,
  disconnectPPPoEUser,
  disconnectMultiplePPPoEUsers,
  addToMikrotikAddressList,
};

export default coaHandlerService;
