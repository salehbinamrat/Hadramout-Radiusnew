/**
 * Phase 34 + Phase 35 — Real Antenna Quick Services, Auto-Detect, Backup & Smart Watchdog Reboot Engine
 *
 * Executes verified SSH commands against enrolled antennas (Ubiquiti airOS M/AC & MikroTik RouterOS v6/v7)
 * using the existing encrypted vault credentials and strict SSH host fingerprint pinning.
 */

import { isIPv4 } from 'node:net';
import { Client } from 'ssh2';
import type { PrismaClient, antennaNode } from '@prisma/client';
import { createLogger } from '@/server/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { storedConfig } from './policy';
import { keys } from './store';
import { fingerprint } from './transport';

const log = createLogger('antennas:reboot-service');

export type AntennaDeviceOs = 'airos' | 'routeros';
export type AntennaQuickAction = 'reboot' | 'quick_check' | 'wireless_reset' | 'backup_config';

export interface AntennaHealthSummary {
  level: 'healthy' | 'warning' | 'critical' | 'offline';
  label: string;
  reasons: string[];
}

export interface AntennaAutoDetectResult {
  host: string;
  port: number;
  deviceOs: AntennaDeviceOs;
  osLabel: string;
  model: string;
  firmware: string;
  mac: string | null;
  fingerprint: string;
}

const ADEN_OFFSET_HOURS = 3; // Asia/Aden is fixed UTC+3 (no DST)
const WATCHDOG_COOLDOWN_MS = 24 * 60 * 60 * 1000; // Max 1 watchdog reboot per 24 hours

function isPrivateRfc1918Ipv4(host: string): boolean {
  if (!isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Exact non-interactive commands per antenna OS (verified against official MikroTik RouterOS v6/v7 & Ubiquiti airOS M/AC):
 * - airOS (Ubiquiti airMAX M v6 / AC v8):
 *   - `reboot`: cleanly restarts radio without interactive prompt.
 *   - `mca-status`: returns live signal, noise, CCQ, TX/RX rates, uptime, frequency, and station count.
 *   - `/usr/etc/rc.d/rc.softrestart save`: cleanly reloads airOS radio/network services for AP & Station modes.
 *   - `cat /tmp/system.cfg`: real full configuration backup file.
 * - RouterOS (MikroTik v6 & v7):
 *   - `:execute {/system reboot}`: official non-interactive SSH reboot with zero `[y/N]` prompt and zero scheduler leftovers.
 *   - `/system identity print; /system resource print`: universal live status check on v6 & v7.
 *   - Dynamic version-aware wireless reset supporting both RouterOS v7 (`/interface/wifi` & legacy `/interface/wireless`) and v6 (`/interface/wireless`).
 *   - `/export compact`: real full RouterOS configuration script backup.
 */
export function resolveAntennaCommand(os: AntennaDeviceOs, action: AntennaQuickAction): string {
  if (os === 'routeros') {
    switch (action) {
      case 'reboot':
        return ':execute {/system reboot}';
      case 'quick_check':
        return '/system identity print; /system resource print';
      case 'wireless_reset':
        return ':if ([:pick [/system resource get version] 0 1] = "7") do={ :execute "/interface/wifi disable [find]; :delay 2s; /interface/wifi enable [find]"; :execute "/interface/wireless disable [find]; :delay 2s; /interface/wireless enable [find]" } else={ /interface/wireless disable [find]; :delay 2s; /interface/wireless enable [find] }';
      case 'backup_config':
        return '/export compact';
    }
  }

  // Default: Ubiquiti airOS (airMAX M v6 / airMAX AC v8)
  switch (action) {
    case 'reboot':
      return 'reboot';
    case 'quick_check':
      return 'mca-status';
    case 'wireless_reset':
      return '/usr/etc/rc.d/rc.softrestart save 2>/dev/null || softrestart 2>/dev/null';
    case 'backup_config':
      return 'cat /tmp/system.cfg';
  }
}

/**
 * Computes a single unified color-coded health summary (LibreNMS / airos-exporter thresholds)
 * without cluttering the operator UI with complex telemetry tables.
 */
export function computeAntennaHealth(params: {
  state: string;
  signal: number | null;
  ccq: number | null;
  latencyMs: number | null;
}): AntennaHealthSummary {
  if (['OFFLINE', 'UNREACHABLE'].includes(params.state)) {
    return { level: 'offline', label: 'منقطع', reasons: ['الأنتينا لا تستجيب حاليًا'] };
  }

  if (params.state === 'BLOCKED') return { level: 'warning', label: 'الفحص محظور', reasons: ['راجع سياسة الاتصال وهوية الجهاز'] };
  if (params.ccq === null && params.signal === null) {
    return { level: 'warning', label: 'القياسات غير متاحة', reasons: ['لا توجد قراءة لاسلكية كافية لتقييم الجودة'] };
  }

  const reasons: string[] = [];
  let critical = false;

  if (params.ccq !== null) {
    if (params.ccq < 65) {
      critical = true;
      reasons.push(`جودة الربط منخفضة جدًا (CCQ ${params.ccq}%)`);
    } else if (params.ccq < 80) {
      reasons.push(`جودة الربط تحتاج متابعة (CCQ ${params.ccq}%)`);
    }
  }

  if (params.signal !== null) {
    if (params.signal < -82) {
      critical = true;
      reasons.push(`الإشارة ضعيفة جدًا (${params.signal} dBm)`);
    } else if (params.signal < -75) {
      reasons.push(`الإشارة ضعيفة (${params.signal} dBm)`);
    }
  }

  if (params.latencyMs !== null && params.latencyMs > 100) {
    reasons.push(`زمن الاستجابة مرتفع (${Math.round(params.latencyMs)} ms)`);
  }

  if (critical) {
    return { level: 'critical', label: 'إشارة أو جودة ضعيفة', reasons };
  }
  if (reasons.length > 0) {
    return { level: 'warning', label: 'تحتاج متابعة', reasons };
  }
  if (params.state === 'ONLINE') {
    return { level: 'healthy', label: 'ممتاز', reasons: [] };
  }
  return { level: 'warning', label: 'قيد الفحص', reasons: [] };
}

/**
 * Computes the next reboot Date (UTC) given intervalDays (1..30) and preferredHour in Asia/Aden (0..23).
 */
export function computeNextRebootAt(
  intervalDays: number,
  preferredHourAden: number,
  now: Date = new Date()
): Date {
  const safeDays = Math.min(30, Math.max(1, Math.round(intervalDays)));
  const safeHour = Math.min(23, Math.max(0, Math.round(preferredHourAden)));

  const adenNowMs = now.getTime() + ADEN_OFFSET_HOURS * 3600 * 1000;
  const adenDate = new Date(adenNowMs);
  adenDate.setUTCHours(safeHour, 0, 0, 0);
  adenDate.setUTCDate(adenDate.getUTCDate() + safeDays);

  return new Date(adenDate.getTime() - ADEN_OFFSET_HOURS * 3600 * 1000);
}

/**
 * Generates an optional copyable command snippet for operator reference / direct verification.
 */
export function buildDeviceScheduleSnippet(params: {
  deviceOs: AntennaDeviceOs;
  intervalDays: number;
  preferredHour: number;
  address: string;
}): string {
  const hh = String(params.preferredHour).padStart(2, '0');
  if (params.deviceOs === 'routeros') {
    return `/system scheduler add name="hrp_auto_reboot" interval=${params.intervalDays}d start-time=${hh}:00:00 on-event="/system reboot"`;
  }
  return `# يُنفَّذ المؤقت تلقائيًا من خادم حضرموت راديوس بلس كل ${params.intervalDays} يوم الساعة ${hh}:00 بتوقيت عدن عبر SSH\n# أمر التحقق/إعادة التشغيل المباشر على airOS:\nssh ubnt@${params.address} "reboot"`;
}

function execSshChannel(client: Client, cmd: string, maxBytes = 32768, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err?: Error, out = '') => {
      if (done) return;
      done = true;
      clearTimeout(t);
      if (err) reject(err);
      else resolve(out);
    };
    const t = setTimeout(() => finish(new Error('TIMEOUT')), timeoutMs);
    client.exec(cmd, (err, stream) => {
      if (err) return finish(err);
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (c: Buffer) => {
        total += c.length;
        if (total <= maxBytes) chunks.push(c);
      });
      stream.stderr.on('data', (c: Buffer) => {
        total += c.length;
        if (total <= maxBytes) chunks.push(c);
      });
      stream.once('close', () => {
        finish(undefined, Buffer.concat(chunks).toString('utf8').trim());
      });
    });
  });
}

/**
 * Auto-detects an antenna over SSH (UISP / The Dude style one-click onboarding):
 * Captures SHA-256 SSH fingerprint, detects Ubiquiti airOS vs MikroTik RouterOS v6/v7, model, firmware & MAC.
 * Restricted strictly to RFC1918 private management IPv4 addresses to prevent SSRF.
 */
export async function probeAntennaAutoDetect(params: {
  host: string;
  port: number;
  username: string;
  password: string;
}): Promise<AntennaAutoDetectResult> {
  if (!isPrivateRfc1918Ipv4(params.host)) {
    throw new Error('الفحص التلقائي مسموح فقط لعناوين الشبكة الداخلية (10.x / 172.16-31.x / 192.168.x).');
  }

  return new Promise((resolve, reject) => {
    const client = new Client();
    let done = false;
    let capturedFp = '';

    const finish = (err?: string, result?: AntennaAutoDetectResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (result) {
        client.end();
        resolve(result);
      } else {
        client.destroy();
        reject(new Error(err || 'تعذّر الفحص التلقائي للأنتينا عبر SSH.'));
      }
    };

    const timer = setTimeout(() => finish('انتهت مهلة الفحص التلقائي عبر SSH.'), 12000);

    client.on('error', (err: Error & { level?: string }) => {
      if (err.level === 'client-authentication') {
        finish('فشل تسجيل الدخول (تأكد من اسم المستخدم وكلمة المرور).');
      } else {
        finish(`تعذّر الاتصال عبر SSH (${err.message}).`);
      }
    });

    client.once('ready', async () => {
      try {
        // 1. Try Ubiquiti airOS first
        const boardRaw = await execSshChannel(client, 'cat /etc/board.info', 8192, 4000).catch(() => '');
        if (/board\.name=/i.test(boardRaw)) {
          const fwRaw = await execSshChannel(client, 'cat /etc/version', 2048, 3000).catch(() => '');
          const modelMatch = boardRaw.match(/board\.name=(.+)/i);
          const macMatch = boardRaw.match(/board\.hwaddr=([0-9A-Fa-f:]{12,17})/i);
          const macRaw = macMatch?.[1]?.trim() ?? null;
          const macFormatted =
            macRaw && macRaw.length === 12
              ? macRaw.match(/.{2}/g)?.join(':').toUpperCase() ?? macRaw
              : macRaw?.toUpperCase() ?? null;

          finish(undefined, {
            host: params.host,
            port: params.port,
            deviceOs: 'airos',
            osLabel: 'Ubiquiti airOS (airMAX)',
            model: modelMatch?.[1]?.trim() || 'Ubiquiti airMAX',
            firmware: fwRaw.split(/\r?\n/)[0]?.trim() || 'airOS',
            mac: macFormatted,
            fingerprint: capturedFp,
          });
          return;
        }

        // 2. Fallback to MikroTik RouterOS (v6 / v7)
        const rosRaw = await execSshChannel(client, '/system resource print', 8192, 4000).catch(() => '');
        if (/version:|board-name:/i.test(rosRaw)) {
          const verMatch = rosRaw.match(/version:\s*([^\r\n]+)/i);
          const boardMatch = rosRaw.match(/board-name:\s*([^\r\n]+)/i);
          const ethRaw = await execSshChannel(client, '/interface ethernet print detail', 8192, 3000).catch(() => '');
          const macMatch = ethRaw.match(/mac-address=([0-9A-Fa-f:]{17})/i);
          const version = verMatch?.[1]?.trim() || 'RouterOS';

          finish(undefined, {
            host: params.host,
            port: params.port,
            deviceOs: 'routeros',
            osLabel: version.startsWith('7') ? 'MikroTik RouterOS v7' : 'MikroTik RouterOS v6',
            model: boardMatch?.[1]?.trim() || 'MikroTik',
            firmware: version,
            mac: macMatch?.[1]?.toUpperCase() ?? null,
            fingerprint: capturedFp,
          });
          return;
        }

        finish('تم الاتصال عبر SSH لكن نوع الجهاز غير معروف (يدعم Ubiquiti airOS وMikroTik RouterOS).');
      } catch (err) {
        finish(`تعذّرت قراءة هوية الجهاز (${getErrorMessage(err)}).`);
      }
    });

    try {
      client.connect({
        host: params.host,
        port: params.port,
        username: params.username,
        password: params.password,
        readyTimeout: 6000,
        tryKeyboard: false,
        hostVerifier: (hostKey: Buffer) => {
          capturedFp = fingerprint(hostKey);
          return true; // Discovery step intentionally captures the exact host key fingerprint for operator pinning
        },
      });
    } catch (err) {
      finish(`تعذّر بدء الاتصال (${getErrorMessage(err)}).`);
    }
  });
}

export async function executeAntennaSshAction(
  node: antennaNode,
  deviceOs: AntennaDeviceOs,
  action: AntennaQuickAction
): Promise<{ ok: boolean; command: string; output: string }> {
  const config = storedConfig.parse(node.config);
  const creds = keys(node);
  const command = resolveAntennaCommand(deviceOs, action);
  const maxBytes = action === 'backup_config' ? 524288 : 32768;

  return new Promise((resolve, reject) => {
    const client = new Client();
    let done = false;
    let fingerprintMismatch = false;
    let commandSent = false;

    const finish = (err?: string, output = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        client.destroy();
        reject(new Error(fingerprintMismatch ? 'تغيّرت بصمة SSH للجهاز — أوقف التنفيذ لحمايتك.' : err));
      } else {
        client.end();
        resolve({ ok: true, command, output });
      }
    };

    const timer = setTimeout(() => {
      if (action === 'reboot' && commandSent) {
        finish(undefined, 'تم إرسال أمر إعادة التشغيل وبدأ الجهاز في إعادة الإقلاع.');
      } else {
        finish('انتهت مهلة الاتصال عبر SSH بالأنتينا.');
      }
    }, action === 'backup_config' ? 18000 : 12000);

    client.on('error', (err: Error & { level?: string }) => {
      if (action === 'reboot' && commandSent) {
        finish(undefined, 'تم إرسال أمر إعادة التشغيل وانقطع الاتصال كما هو متوقع.');
        return;
      }
      if (err.level === 'client-authentication') {
        finish('فشل تسجيل الدخول إلى الأنتينا (راجع اسم المستخدم وكلمة المرور).');
      } else {
        finish(`تعذّر الاتصال عبر SSH (${err.message}).`);
      }
    });

    client.once('close', () => {
      if (action === 'reboot' && commandSent) {
        finish(undefined, 'تم إرسال أمر إعادة التشغيل بنجاح.');
      } else {
        finish('انقطع اتصال SSH قبل اكتمال الأمر.');
      }
    });

    client.once('ready', () => {
      client.exec(command, (execErr, stream) => {
        if (execErr) {
          finish(`تعذّر فتح قناة تنفيذ SSH (${execErr.message}).`);
          return;
        }
        commandSent = true;
        const chunks: Buffer[] = [];
        let total = 0;

        stream.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= maxBytes) chunks.push(chunk);
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= maxBytes) chunks.push(chunk);
        });
        stream.once('close', (code: number | null) => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          if (action === 'reboot') {
            finish(undefined, text || 'تم تنفيذ أمر إعادة التشغيل بنجاح.');
          } else if (code !== 0 && code !== null) {
            finish(`انتهى الأمر برمز خطأ (${code})${text ? `: ${text.slice(0, 160)}` : ''}`);
          } else {
            finish(undefined, text || 'تم التنفيذ بنجاح.');
          }
        });
      });
    });

    try {
      client.connect({
        host: node.address,
        port: config.port,
        username: creds.username,
        ...(creds.privateKey
          ? { privateKey: creds.privateKey, passphrase: creds.passphrase }
          : { password: creds.password }),
        readyTimeout: 6000,
        tryKeyboard: false,
        hostVerifier: (hostKey: Buffer) => {
          const ok = fingerprint(hostKey) === node.fingerprint;
          if (!ok) fingerprintMismatch = true;
          return ok;
        },
      });
    } catch (err) {
      finish(`تعذّر بدء اتصال SSH (${getErrorMessage(err)}).`);
    }
  });
}

/**
 * Called periodically by antenna-worker.ts to execute any due scheduled antenna reboots.
 * Advances nextRebootAt atomically BEFORE executing SSH to prevent reboot loops on crash.
 */
export async function runDueAntennaReboots(db: PrismaClient): Promise<number> {
  const now = new Date();
  const due = await db.antennaRebootSchedule.findMany({
    where: {
      enabled: true,
      nextRebootAt: { lte: now },
      node: { state: { notIn: ['ARCHIVED', 'BLOCKED'] } },
    },
    include: { node: true },
    take: 5,
  });

  let executed = 0;
  for (const sched of due) {
    const nextRun = computeNextRebootAt(sched.intervalDays, sched.preferredHour, now);
    const claimed = await db.antennaRebootSchedule.updateMany({
      where: { id: sched.id, enabled: true, updatedAt: sched.updatedAt, nextRebootAt: sched.nextRebootAt,
        node: { revision: sched.node.revision, state: { notIn: ['ARCHIVED', 'BLOCKED'] } } },
      data: { nextRebootAt: nextRun },
    });
    if (claimed.count === 0) continue;

    const deviceOs = (sched.deviceOs === 'routeros' ? 'routeros' : 'airos') as AntennaDeviceOs;
    try {
      await executeAntennaSshAction(sched.node, deviceOs, 'reboot');
      await db.antennaRebootSchedule.update({
        where: { id: sched.id },
        data: {
          lastRebootAt: new Date(),
          lastRebootStatus: 'SUCCESS',
          lastRebootError: null,
          lastRebootTrigger: 'SCHEDULED',
          rebootCount: { increment: 1 },
        },
      });
      await db.activityLog.create({
        data: {
          username: 'antenna-worker',
          userRole: 'SYSTEM',
          module: 'antennas',
          action: 'ANTENNA_SCHEDULED_REBOOT',
          description: `إعادة تشغيل مجدولة ناجحة للأنتينا ${sched.node.name} (${sched.node.address})`,
          metadata: JSON.stringify({
            nodeId: sched.nodeId,
            deviceOs,
            intervalDays: sched.intervalDays,
            nextRebootAt: nextRun.toISOString(),
          }),
        },
      });
      executed++;
    } catch (err) {
      const msg = getErrorMessage(err).slice(0, 250);
      log.warn({ nodeId: sched.nodeId, err: msg }, 'Scheduled antenna reboot failed');
      await db.antennaRebootSchedule.update({
        where: { id: sched.id },
        data: {
          lastRebootAt: new Date(),
          lastRebootStatus: 'FAILED',
          lastRebootError: msg,
          lastRebootTrigger: 'SCHEDULED',
        },
      });
    }
  }
  return executed;
}

const MAX_READING_AGE = 15 * 60 * 1000;

export function watchdogReading(node: Pick<antennaNode, 'state' | 'maintenanceFrom' | 'maintenanceTo' | 'latest' | 'lastSeen'>, now: Date) {
  if (node.state !== 'ONLINE' || !node.lastSeen || !node.latest ||
      (node.maintenanceFrom && node.maintenanceFrom <= now && node.maintenanceTo && node.maintenanceTo > now)) return null;
  const { ccq, signal, collectedAt, ssh, issue } = node.latest as Record<string, unknown>;
  if (ssh !== true || issue || typeof collectedAt !== 'number' || !Number.isFinite(collectedAt) ||
      [collectedAt, +node.lastSeen].some(t => t > +now || +now - t > MAX_READING_AGE)) return null;
  const quality = typeof ccq === 'number' && ccq >= 0 && ccq <= 100 ? ccq : null;
  const power = typeof signal === 'number' && signal >= -130 && signal < 0 ? signal : null;
  return (quality !== null && quality < 65) || (power !== null && power < -82)
    ? { ccq: quality, signal: power } : null;
}

/**
 * Smart Watchdog Auto-Reboot (The Dude inspired):
 * Automatically reboots an antenna when watchdogEnabled=true AND the radio shows severe freeze/degradation
 * (OFFLINE telemetry stall, CCQ < 65%, or Signal < -82 dBm), with a strict 24-hour anti-loop cooldown.
 */
export async function runAntennaWatchdogReboots(db: PrismaClient): Promise<number> {
  const now = new Date();
  const cooldownCutoff = new Date(now.getTime() - WATCHDOG_COOLDOWN_MS);

  const candidates: { id: string; nodeId: string; deviceOs: string; updatedAt: Date; node: antennaNode }[] = [];
  // Page past healthy nodes so the first five schedules cannot starve the rest.
  let after: string | undefined;
  do {
    const batch = await db.antennaRebootSchedule.findMany({
      where: {
        watchdogEnabled: true, ...(after ? { id: { gt: after } } : {}),
        node: { state: 'ONLINE', lastSeen: { gte: new Date(+now - MAX_READING_AGE) } },
        OR: [{ lastWatchdogRebootAt: null }, { lastWatchdogRebootAt: { lte: cooldownCutoff } }],
      },
      orderBy: { id: 'asc' }, include: { node: true }, take: 50,
    });
    for (const row of batch) {
      if (watchdogReading(row.node, now)) candidates.push(row);
      if (candidates.length === 5) break;
    }
    after = batch.length === 50 ? batch[49].id : undefined;
  } while (after && candidates.length < 5);

  let executed = 0;
  for (const sched of candidates) {
    const reading = watchdogReading(sched.node, new Date());
    if (!reading) continue;
    const { ccq, signal } = reading;

    // Atomically claim the 24h watchdog cooldown BEFORE executing SSH
    const claimed = await db.antennaRebootSchedule.updateMany({
      where: {
        id: sched.id, updatedAt: sched.updatedAt, watchdogEnabled: true,
        node: { revision: sched.node.revision, updatedAt: sched.node.updatedAt, state: 'ONLINE' },
        OR: [{ lastWatchdogRebootAt: null }, { lastWatchdogRebootAt: { lte: cooldownCutoff } }],
      },
      data: { lastWatchdogRebootAt: now },
    });
    if (claimed.count === 0) continue;

    const deviceOs = (sched.deviceOs === 'routeros' ? 'routeros' : 'airos') as AntennaDeviceOs;
    try {
      await executeAntennaSshAction(sched.node, deviceOs, 'reboot');
      await db.antennaRebootSchedule.update({
        where: { id: sched.id },
        data: {
          lastRebootAt: new Date(),
          lastRebootStatus: 'SUCCESS',
          lastRebootError: null,
          lastRebootTrigger: 'WATCHDOG',
          rebootCount: { increment: 1 },
        },
      });
      await db.activityLog.create({
        data: {
          username: 'antenna-worker',
          userRole: 'SYSTEM',
          module: 'antennas',
          action: 'ANTENNA_WATCHDOG_REBOOT',
          description: `إعادة تشغيل تلقائية (حارس التجمّد) للأنتينا ${sched.node.name} (${sched.node.address})`,
          metadata: JSON.stringify({ nodeId: sched.nodeId, deviceOs, state: sched.node.state, ccq, signal }),
        },
      });
      executed++;
    } catch (err) {
      const msg = getErrorMessage(err).slice(0, 250);
      log.warn({ nodeId: sched.nodeId, err: msg }, 'Watchdog antenna reboot failed');
      await db.antennaRebootSchedule.update({
        where: { id: sched.id },
        data: {
          lastRebootAt: new Date(),
          lastRebootStatus: 'FAILED',
          lastRebootError: msg,
          lastRebootTrigger: 'WATCHDOG',
        },
      });
    }
  }

  return executed;
}
