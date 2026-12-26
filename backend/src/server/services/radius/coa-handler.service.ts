import 'server-only';
import { logInfo, logError } from '@/server/logger';
import { spawn } from 'node:child_process';
import { prisma } from '@/server/db/client';
import { nowAden } from '@/lib/timezone';
import { RouterOSAPI } from 'node-routeros';
import { decryptSecret } from '@/server/crypto/secret-vault';

interface RouterOSConnectOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  timeout: number;
}

interface RouterOSActivePppRow {
  '.id'?: string;
  name?: string;
  username?: string;
}

interface RouterOSQueryError {
  errno?: string;
  message?: string;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Execute radclient with argv-only arguments and stdin payload (no shell, no /tmp file).
 */
function runRadclientDisconnect(
  nasIpAddress: string,
  nasSecret: string,
  coaPacket: string,
  timeoutMs = 8000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = [
      '-d',
      '/usr/share/freeradius',
      '-t',
      '2',
      '-r',
      '1',
      '-x',
      `${nasIpAddress}:3799`,
      'disconnect',
      nasSecret,
    ];
    const child = spawn('radclient', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`radclient timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code: number | null) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0 || stdout.length > 0) {
          resolve({ stdout: stdout + stderr, stderr });
        } else {
          reject(new Error(stderr.trim() || `radclient exited with code ${code ?? 'unknown'}`));
        }
      }
    });

    child.stdin.write(coaPacket, 'utf8');
    child.stdin.end();
  });
}

/**
 * Mark session as stopped in radacct database
 * This is the primary disconnect method - ensures UI reflects session end
 */
async function markSessionStopped(sessionId: string, username: string, terminateCause = 'Admin-Reset'): Promise<boolean> {
  try {
    const matches = await prisma.radacct.findMany({
      where: { username, acctsessionid: sessionId, acctstoptime: null },
      take: 2,
    });
    const session = matches.length === 1 ? matches[0] : null;

    if (!session || !session.acctstarttime) {
      logInfo(`[CoA] No active session found for ${username} (${sessionId})`);
      return false;
    }

    const startTime = session.acctstarttime instanceof Date ? session.acctstarttime : new Date(session.acctstarttime);
    const stopTime = nowAden(); // Use WIB timezone matching DB timestamps
    const sessionDuration = Math.floor((stopTime.getTime() - startTime.getTime()) / 1000);

    const stopped = await prisma.radacct.updateMany({
      where: { radacctid: session.radacctid, username, acctsessionid: sessionId, acctstoptime: null },
      data: {
        acctstoptime: stopTime,
        acctterminatecause: terminateCause,
        acctsessiontime: sessionDuration > 0 ? sessionDuration : 0,
      },
    });

    if (!stopped.count) return false;
    logInfo(`[CoA] ✓ Session ${username} marked as stopped in database (${sessionDuration}s)`);
    return true;
  } catch (dbError: unknown) {
    logError(`[CoA] Database update error for ${username}:`, getErrorMessage(dbError));
    return false;
  }
}

/**
 * Send CoA Disconnect to NAS to force logout a user
 * Requires radclient to be installed: apt-get install freeradius-utils
 *
 * Priority approach:
 * 1. ALWAYS mark session in database FIRST (guaranteed to work)
 * 2. Try CoA Disconnect (bonus if Mikrotik responds)
 * 3. Session Timeout in radgroupreply (backup protection)
 */
export async function sendCoADisconnect(
  username: string,
  nasIpAddress: string,
  nasSecret: string,
  sessionId?: string,
  framedIp?: string
) {
  let dbSuccess = false;
  let coaSuccess = false;

  // STEP 1: ALWAYS mark session in database FIRST
  // This ensures UI shows session as terminated regardless of CoA result
  if (sessionId) {
    dbSuccess = await markSessionStopped(sessionId, username, 'Admin-Reset');
  }

  // STEP 2: Try CoA Disconnect (optional - if Mikrotik is configured correctly)
  try {
    // Create CoA disconnect packet attributes for MikroTik
    const coaAttributes: string[] = [];

    // REQUIRED: NAS-IP-Address - identifies which NAS to disconnect from
    coaAttributes.push(`NAS-IP-Address=${nasIpAddress}`);

    // PRIMARY identifier: Framed-IP-Address (most reliable for MikroTik)
    if (framedIp) {
      coaAttributes.push(`Framed-IP-Address=${framedIp}`);
    }

    // SECONDARY identifier: User-Name
    coaAttributes.push(`User-Name=${username}`);

    // TERTIARY identifier: Acct-Session-Id
    if (sessionId) {
      coaAttributes.push(`Acct-Session-Id=${sessionId}`);
    }

    // OPTIONAL: Calling-Station-Id (MAC address) - helps some Mikrotik versions
    if (sessionId) {
      try {
        const session = await prisma.radacct.findFirst({
          where: { acctsessionid: sessionId },
          select: { callingstationid: true },
        });

        if (session?.callingstationid) {
          coaAttributes.push(`Calling-Station-Id=${session.callingstationid}`);
        }
      } catch {
        // MAC not critical, continue without it
      }
    }

    const coaPacket = coaAttributes.join('\n') + '\n';

    logInfo(`[CoA] Sending to ${nasIpAddress}:3799...`);

    const { stdout } = await runRadclientDisconnect(nasIpAddress, nasSecret, coaPacket, 8000);

    // Check if response indicates success
    // radclient outputs "Received Disconnect-ACK" on success; code 44 = Disconnect-ACK (RFC 5176)
    coaSuccess = stdout.includes('Disconnect-ACK') || stdout.includes('code 44');

    if (coaSuccess) {
      logInfo(`[CoA] ✓ Mikrotik ACK received for ${username}`);
    } else {
      logInfo(`[CoA] ⚠ No ACK from Mikrotik (session already marked in DB)`);
    }

    return {
      success: dbSuccess || coaSuccess,
      message: coaSuccess
        ? `Mikrotik disconnected ${username}`
        : dbSuccess
          ? 'Session marked in database (Mikrotik will timeout)'
          : 'Failed',
      coaSuccess,
      dbSuccess,
    };
  } catch (error: unknown) {
    const errMsg = getErrorMessage(error);
    logError(`[CoA] Error sending CoA for ${username}:`, errMsg);

    // Return success if DB update worked (which we did first)
    return {
      success: dbSuccess,
      message: dbSuccess ? 'Session marked in database (CoA failed)' : 'Failed',
      error: errMsg,
      dbSuccess,
    };
  }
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

/**
 * Disconnect PPPoE user session by username.
 *
 * Strategy (in order):
 * 1. Mark session stopped in database (instant, always works)
 * 2. RADIUS CoA Disconnect-Request via radclient (fast UDP)
 * 3. MikroTik RouterOS API /ppp/active/remove (with hard timeout)
 */
export async function disconnectPPPoEUser(username: string) {
  try {
    logInfo(`[CoA] Disconnecting PPPoE user: ${username}`);

    const activeSession = await prisma.radacct.findFirst({
      where: { username, acctstoptime: null },
      orderBy: { acctstarttime: 'desc' },
    });

    if (!activeSession) {
      logInfo(`[CoA] No active radacct session for ${username} — trying MikroTik API kick`);

      try {
        const pppoeUser = await prisma.pppoeUser.findFirst({
          where: { username },
          select: { routerId: true, router: { select: { id: true, name: true } } },
        });
        let nas: { id: string; name: string } | null = pppoeUser?.router ?? null;
        if (!nas) {
          nas = await prisma.router.findFirst({
            where: { isActive: true },
            orderBy: { createdAt: 'desc' },
            select: { id: true, name: true },
          });
        }
        if (nas) {
          const { kickPppoeSession } = await import('@/server/services/mikrotik/ppp-secret.service');
          const kicked = await kickPppoeSession(nas.id, username);
          logInfo(`[CoA] MikroTik API kick result for ${username} on router ${nas.name || nas.id}: ${kicked} session(s) removed`);
          if (kicked > 0) {
            return { success: true, message: `Disconnected via MikroTik API (${kicked} session(s))` };
          }
        }
      } catch (mtErr: unknown) {
        logError(`[CoA] MikroTik API kick failed for ${username}:`, getErrorMessage(mtErr));
      }

      return { success: true, message: 'No active session' };
    }

    // Get NAS configuration — exact match first, then any active NAS
    let nas = await prisma.router.findFirst({
      where: { nasname: activeSession.nasipaddress },
    });
    if (!nas) {
      nas = await prisma.router.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'desc' },
      });
    }
    if (!nas) {
      logInfo(`[CoA] NAS not found for ${activeSession.nasipaddress}`);
      return { success: false, error: 'NAS not configured' };
    }

    // Determine target IP (VPN-reachable management IP if available)
    const coaTargetIp = nas.ipAddress && nas.ipAddress !== nas.nasname
      ? nas.ipAddress
      : nas.nasname;

    // STEP 1: Mark DB stopped FIRST (instant, guaranteed)
    let dbSuccess = false;
    if (activeSession.acctsessionid) {
      dbSuccess = await markSessionStopped(activeSession.acctsessionid, username, 'Admin-Reset');
    }

    // STEP 2: CoA Disconnect-Request (fast UDP, 2s timeout)
    let coaSuccess = false;
    try {
      const coaResult = await sendCoADisconnect(
        activeSession.username,
        coaTargetIp,
        decryptSecret(nas.secret),
        activeSession.acctsessionid,
        activeSession.framedipaddress
      );
      coaSuccess = coaResult.coaSuccess || false;
    } catch (coaErr: unknown) {
      logInfo(`[CoA] CoA failed for ${username}: ${getErrorMessage(coaErr)}`);
    }

    // STEP 3: MikroTik API disconnect (with hard 15s timeout)
    let apiSuccess = false;
    if (nas.username && nas.password) {
      const port = nas.port || 8728;
      const nasUsername = nas.username;
      const nasPassword = nas.password;

      for (const tryPort of [port]) {
        if (apiSuccess) break;
        try {
          const apiResult = await withTimeout(
            (async () => {
              const apiOpts: RouterOSConnectOptions = {
                host: coaTargetIp,
                port: tryPort,
                user: nasUsername,
                password: decryptSecret(nasPassword),
                timeout: 10,
              };
              const api = new RouterOSAPI(apiOpts);
              api.on('error', (e: unknown) => logError(`[CoA] RouterOSAPI socket error for ${coaTargetIp}:`, getErrorMessage(e)));
              await api.connect();
              // Use query filter to only fetch sessions for this user
              // node-routeros throws UNKNOWNREPLY: !empty when query returns no results
              let activePPP: RouterOSActivePppRow[] = [];
              try {
                activePPP = (await api.write('/ppp/active/print', [`?name=${username}`])) as RouterOSActivePppRow[];
              } catch (queryErr: unknown) {
                const qErr = queryErr as RouterOSQueryError;
                if (qErr?.errno === 'UNKNOWNREPLY' || String(qErr?.message || '').includes('!empty')) {
                  try { await api.close(); } catch { /* ignore */ }
                  return false;
                }
                throw queryErr;
              }
              const pppSession = activePPP.find(
                (p) => p.name === username || p.username === username
              );
              if (pppSession && pppSession['.id']) {
                await api.write('/ppp/active/remove', [`=.id=${pppSession['.id']}`]);
                try { await api.close(); } catch { /* ignore */ }
                return true;
              }
              try { await api.close(); } catch { /* ignore */ }
              return false;
            })(),
            15000,
            `MikroTik API ${coaTargetIp}:${tryPort}`
          );
          if (apiResult) {
            apiSuccess = true;
            logInfo(`[CoA] ✓ MikroTik API disconnect OK for ${username} (${coaTargetIp}:${tryPort})`);
          } else {
            logInfo(`[CoA] No active PPP found via API for ${username} (port ${tryPort})`);
          }
        } catch (apiErr: unknown) {
          logInfo(`[CoA] MikroTik API failed on port ${tryPort}: ${getErrorMessage(apiErr)}`);
        }
      }
    }

    const success = dbSuccess || coaSuccess || apiSuccess;
    logInfo(`[CoA] ${username} disconnect result: db=${dbSuccess}, coa=${coaSuccess}, api=${apiSuccess}`);

    return {
      success,
      message: apiSuccess
        ? `MikroTik API disconnected ${username}`
        : coaSuccess
          ? `CoA disconnected ${username}`
          : dbSuccess
            ? 'Session marked stopped in DB'
            : 'All disconnect methods failed',
      apiSuccess,
      coaSuccess,
      dbSuccess,
    };
  } catch (error: unknown) {
    const errMsg = getErrorMessage(error);
    logError(`[CoA] Error disconnecting PPPoE user ${username}:`, errMsg);
    return { success: false, error: errMsg };
  }
}

/**
 * Disconnect multiple PPPoE users
 */
export async function disconnectMultiplePPPoEUsers(usernames: string[]) {
  const results = await Promise.allSettled(
    usernames.map((username) => disconnectPPPoEUser(username))
  );

  const disconnected = results.filter((r) => r.status === 'fulfilled').length;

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

  let nas = await prisma.router.findFirst({ where: { nasname: nasIpAddress } });
  if (!nas) {
    nas = await prisma.router.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
    });
  }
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
            port,
            user: nasUsername,
            password: decryptSecret(nasPassword),
            timeout: 10,
          };
          const api = new RouterOSAPI(apiOpts);
          api.on('error', (e: unknown) => logError(`[CoA] RouterOSAPI socket error for ${targetIp}:`, getErrorMessage(e)));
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

          try { await api.close(); } catch { /* ignore */ }
          return true;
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
