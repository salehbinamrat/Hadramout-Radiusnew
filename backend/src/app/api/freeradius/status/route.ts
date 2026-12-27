import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import { promisify } from 'util';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { configuredGrace } from '@/server/services/radius/stale-sessions';
import { prisma } from '@/server/db/client';

const execFileAsync = promisify(execFile);

export async function GET() {
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;
    try {
        let running = false;
        let pid: number | null = null;
        let uptime = '';
        let cpu = 0;
        let memory = 0;
        let memoryMB = 0;
        let version = '';
        let startTime = '';

        // Try to get FreeRADIUS process info
        try {
            let statusOutput = 'inactive';
            try {
                const res = await execFileAsync('systemctl', ['is-active', 'freeradius'], { timeout: 5000 });
                statusOutput = res.stdout;
            } catch {
                statusOutput = 'inactive';
            }
            running = statusOutput.trim() === 'active';

            if (running) {
                try {
                    let pidOutput = '';
                    try {
                        pidOutput = (await execFileAsync('pgrep', ['-x', 'freeradius'], { timeout: 3000 })).stdout;
                    } catch {
                        pidOutput = (await execFileAsync('pgrep', ['radiusd'], { timeout: 3000 })).stdout;
                    }
                    pid = parseInt(pidOutput.trim().split('\n')[0], 10) || null;
                } catch {
                    // Try alternative method
                    try {
                        let pidOutput2 = '';
                        try {
                            pidOutput2 = await readFile('/var/run/freeradius/freeradius.pid', 'utf8');
                        } catch {
                            pidOutput2 = await readFile('/var/run/radiusd/radiusd.pid', 'utf8');
                        }
                        pid = parseInt(pidOutput2.trim(), 10) || null;
                    } catch { }
                }

                if (pid) {
                    try {
                        const { stdout: psOutput } = await execFileAsync('ps', ['-p', String(pid), '-o', '%cpu,%mem', '--no-headers'], { timeout: 3000 });
                        const parts = psOutput.trim().split(/\s+/);
                        if (parts.length >= 2) {
                            cpu = parseFloat(parts[0]) || 0;
                            memory = parseFloat(parts[1]) || 0;
                        }
                    } catch { }

                    try {
                        const { stdout: memOutput } = await execFileAsync('ps', ['-p', String(pid), '-o', 'rss', '--no-headers'], { timeout: 3000 });
                        memoryMB = (parseInt(memOutput.trim(), 10) || 0) / 1024;
                    } catch { }

                    try {
                        const { stdout: activeTimeOutput } = await execFileAsync('systemctl', ['show', 'freeradius', '-p', 'ActiveEnterTimestamp', '--value'], { timeout: 3000 });
                        const activeTime = activeTimeOutput.trim();
                        
                        if (activeTime && activeTime !== 'n/a') {
                            // systemctl outputs local time with timezone abbreviation (e.g. "Thu 2026-09-10 09:59:22 WIB")
                            // new Date() cannot reliably parse non-standard TZ abbreviations, so:
                            // 1. Strip the TZ abbreviation
                            // 2. Parse the remaining local datetime
                            // 3. Use Date.parse on the full string as fallback (works for some timezone names)
                            const tzMatch = activeTime.match(/\s([A-Z]{2,5})$/);
                            const cleanedTime = activeTime.replace(/\s+[A-Z]{2,5}$/, '');
                            
                            // Try parsing the cleaned local time, then adjust based on known TZ offset
                            // WIB = UTC+7, WITA = UTC+8, WIT = UTC+9
                            const tzOffsetMap: Record<string, number> = { AST: 3, UTC: 0, GMT: 0, WIB: 7, WITA: 8, WIT: 9 };
                            const tzAbbr = tzMatch?.[1] || '';
                            const tzOffsetHours = tzOffsetMap[tzAbbr] ?? 3; // default AST (Asia/Aden)
                            
                            const parsedLocal = new Date(cleanedTime);
                            if (!isNaN(parsedLocal.getTime())) {
                                // parsedLocal was interpreted as if the string were in the server's local TZ.
                                // But the systemctl output is in the system's local timezone already,
                                // and Date.parse handles it correctly when we strip the abbreviation
                                // because the system TZ matches. Use it directly.
                                startTime = parsedLocal.toISOString();
                            } else {
                                // Fallback: parse manually assuming it's "DDD YYYY-MM-DD HH:MM:SS"
                                const m = cleanedTime.match(/^(\w{3})\s+(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
                                if (m) {
                                    const dt = new Date(Date.UTC(+m[2], +m[3]-1, +m[4], +m[5]-tzOffsetHours, +m[6], +m[7]));
                                    startTime = dt.toISOString();
                                }
                            }
                            
                            const startMs = new Date(startTime).getTime();
                            const nowMs = Date.now();
                            const uptimeSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
                            
                            const days = Math.floor(uptimeSeconds / 86400);
                            const hours = Math.floor((uptimeSeconds % 86400) / 3600);
                            const minutes = Math.floor((uptimeSeconds % 3600) / 60);
                            const seconds = uptimeSeconds % 60;
                            
                            if (days > 0) {
                                uptime = `${days}h ${String(hours).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
                            } else {
                                uptime = `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
                            }
                        }
                    } catch (err) {
                        logError('Error getting start time from systemctl:', err);
                        // Fallback to ps method
                        try {
                            const { stdout: startOutput } = await execFileAsync('ps', ['-p', String(pid), '-o', 'lstart', '--no-headers'], { timeout: 3000 });
                            // ps lstart format: "Thu Sep 10 09:59:22 2026" — this is in system local time
                            // new Date() parses this correctly in the server's local timezone
                            const parsedDate = new Date(startOutput.trim());
                            if (!isNaN(parsedDate.getTime())) {
                                startTime = parsedDate.toISOString();
                                
                                const startMs = parsedDate.getTime();
                                const nowMs = Date.now();
                                const uptimeSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
                                
                                const days = Math.floor(uptimeSeconds / 86400);
                                const hours = Math.floor((uptimeSeconds % 86400) / 3600);
                                const minutes = Math.floor((uptimeSeconds % 3600) / 60);
                                const seconds = uptimeSeconds % 60;
                                
                                if (days > 0) {
                                    uptime = `${days}h ${String(hours).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
                                } else {
                                    uptime = `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
                                }
                            }
                        } catch { }
                    }
                }
            }

            try {
                let versionOutput = '';
                try {
                    versionOutput = (await execFileAsync('freeradius', ['-v'], { timeout: 3000 })).stdout;
                } catch {
                    versionOutput = (await execFileAsync('radiusd', ['-v'], { timeout: 3000 })).stdout;
                }
                const versionMatch = versionOutput.match(/FreeRADIUS Version\s+([\d.]+)/i) ||
                    versionOutput.match(/Version\s+([\d.]+)/i);
                if (versionMatch) {
                    version = versionMatch[1];
                }
            } catch { }

        } catch (error) {
            logError('Error checking FreeRADIUS status:', error);
        }

        // Get active session count and request stats from radacct database
        let activeConnections = 0;
        let totalAuthRequests = 0;
        let totalAcctRequests = 0;
        let staleSessions = 0;

        try {
            // Never subtract idle users from the open count. Candidates are
            // informational only. Closure requires two live router reads.
            const grace = configuredGrace() * 60;
            const [summary] = await prisma.$queryRaw<Array<{ opened: bigint; candidates: bigint }>>`
                SELECT COUNT(*) AS opened, COUNT(CASE WHEN acctstarttime IS NOT NULL AND
                  TIMESTAMPDIFF(SECOND, GREATEST(acctstarttime, COALESCE(acctupdatetime,acctstarttime),
                    COALESCE(receivedAt,acctstarttime)), UTC_TIMESTAMP(3)) >
                    GREATEST(${grace}, COALESCE(acctinterval,0)*3) THEN 1 END) AS candidates
                FROM radacct WHERE acctstoptime IS NULL
            `;
            activeConnections = Number(summary.opened);
            staleSessions = Number(summary.candidates);

            // Total auth requests = count of radpostauth entries (all-time)
            try {
                const authResult = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
                    SELECT COUNT(*) as cnt FROM radpostauth
                `;
                totalAuthRequests = Number(authResult[0]?.cnt || 0);
            } catch {
                // radpostauth table may not exist
            }

            // Total acct requests = total radacct entries (all-time)
            const acctResult = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
                SELECT COUNT(*) as cnt FROM radacct
            `;
            totalAcctRequests = Number(acctResult[0]?.cnt || 0);
        } catch (dbErr: unknown) {
            logError('Error querying radacct stats:', getErrorMessage(dbErr));
        }

        return NextResponse.json({
            success: true,
            status: {
                running,
                pid,
                uptime,
                cpu,
                memory,
                memoryMB,
                version,
                startTime,
                activeConnections,
                staleSessions,
                totalAuthRequests,
                totalAcctRequests,
                lastRestart: startTime,
            }
        });

    } catch (error: unknown) {
        logError('Error getting FreeRADIUS status:', error);
        return NextResponse.json(
            { success: false, error: getErrorMessage(error) || 'Failed to get status' },
            { status: 500 }
        );
    }
}
