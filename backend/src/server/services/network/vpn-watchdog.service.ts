import 'server-only';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { prisma } from '@/server/db/client';
import { logger } from '@/server/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { decryptSecretSafe } from '@/server/crypto/secret-vault';
import { runVpnCtl } from './vpn-ctl.service';

const PRIMARY_STATE_PATH = '/var/lib/salfanet/vpn-watchdog-state.json';
const FALLBACK_STATE_PATH = '/tmp/hadramout-vpn-watchdog-state.json';
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000;
const ACCOUNTING_LAG_THRESHOLD_MIN = 15;
const DB_SLA_SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000; // persist 1 durable SLA snapshot/hour in activityLog
const MAX_SAMPLES_PER_PEER = 480; // 3-minute cadence over 24h
const MAX_PROBED_PEERS = 40;
const PROBE_CONCURRENCY = 4;

export interface TunnelQualitySample {
  ts: number;
  online: boolean;
  latencyMs: number | null;
  handshakeAgeSec: number | null;
}

interface StoredPeerState {
  vpnIp: string;
  publicKey: string;
  name: string;
  lastState: 'online' | 'offline';
  lastSeenAt: string | null;
  lastAlertAt: number | null;
  lastAcctLagAlertAt?: number | null;
  accountingLagDetected?: boolean;
  accountingLagMinutes?: number | null;
  activeSessions?: number;
  dropTimestamps: number[];
  samples: TunnelQualitySample[];
}

interface WatchdogStateFile {
  version: 1;
  updatedAt: string;
  lastDbSnapshotAt?: number | null;
  peers: Record<string, StoredPeerState>;
}

export interface PeerQualitySummary {
  vpnIp: string;
  publicKey: string;
  name: string;
  online: boolean;
  currentLatencyMs: number | null;
  handshakeAgeSec: number | null;
  uptimePct24h: number;
  avgLatencyMs24h: number | null;
  drops24h: number;
  lastSeenAt: string | null;
  sampleCount: number;
  accountingLagDetected?: boolean;
  accountingLagMinutes?: number | null;
  activeSessions?: number;
}

export interface WatchdogSnapshot {
  updatedAt: string | null;
  totalPeers: number;
  onlinePeers: number;
  offlinePeers: number;
  accountingLagPeers: number;
  peers: PeerQualitySummary[];
}

export interface WatchdogRunResult extends WatchdogSnapshot {
  alertsSent: number;
  recoveriesSent: number;
  accountingAlertsSent: number;
  helperAvailable: boolean;
}

export interface PeerSlaRow {
  vpnIp: string;
  name: string;
  uptimePct: number;
  avgLatencyMs: number | null;
  totalDrops: number;
  accountingLagEvents: number;
  snapshotsCount: number;
  lastSeenAt: string | null;
}

export interface VpnSlaReport {
  generatedAt: string;
  days: number;
  totalSnapshots: number;
  peers: PeerSlaRow[];
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function csvSafeCell(value: string | number | null | undefined): string {
  const raw = value == null ? '' : String(value);
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${guarded.replace(/"/g, '""')}"`;
}

async function readState(): Promise<WatchdogStateFile> {
  for (const path of [PRIMARY_STATE_PATH, FALLBACK_STATE_PATH]) {
    try {
      const raw = await readFile(/*turbopackIgnore: true*/ path, 'utf8');
      const parsed = JSON.parse(raw) as WatchdogStateFile;
      if (parsed && typeof parsed === 'object' && parsed.peers && typeof parsed.peers === 'object') {
        return parsed;
      }
    } catch {
      /* try next path */
    }
  }
  return { version: 1, updatedAt: new Date().toISOString(), lastDbSnapshotAt: null, peers: {} };
}

async function writeState(state: WatchdogStateFile): Promise<void> {
  const payload = JSON.stringify(state);
  for (const target of [PRIMARY_STATE_PATH, FALLBACK_STATE_PATH]) {
    try {
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      await writeFile(tmp, payload, { mode: 0o600 });
      await rename(tmp, target);
      return;
    } catch {
      /* try fallback */
    }
  }
}

function summarizePeer(p: StoredPeerState, nowMs: number): PeerQualitySummary {
  const cutoff = nowMs - WINDOW_24H_MS;
  const recentSamples = p.samples.filter((s) => s.ts >= cutoff);
  const recentDrops = p.dropTimestamps.filter((ts) => ts >= cutoff);
  const onlineCount = recentSamples.filter((s) => s.online).length;
  const uptimePct24h = recentSamples.length > 0
    ? Math.round((onlineCount / recentSamples.length) * 1000) / 10
    : (p.lastState === 'online' ? 100 : 0);

  const latencies = recentSamples
    .map((s) => s.latencyMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const avgLatencyMs24h = latencies.length > 0
    ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 10) / 10
    : null;

  const latest = recentSamples[recentSamples.length - 1];
  return {
    vpnIp: p.vpnIp,
    publicKey: p.publicKey,
    name: p.name,
    online: p.lastState === 'online',
    currentLatencyMs: latest?.latencyMs ?? null,
    handshakeAgeSec: latest?.handshakeAgeSec ?? null,
    uptimePct24h,
    avgLatencyMs24h,
    drops24h: recentDrops.length,
    lastSeenAt: p.lastSeenAt,
    sampleCount: recentSamples.length,
    accountingLagDetected: Boolean(p.accountingLagDetected),
    accountingLagMinutes: p.accountingLagMinutes ?? null,
    activeSessions: p.activeSessions ?? 0,
  };
}

function buildSnapshot(state: WatchdogStateFile, nowMs: number): WatchdogSnapshot {
  const summaries = Object.values(state.peers)
    .map((p) => summarizePeer(p, nowMs))
    .sort((a, b) => Number(a.online) - Number(b.online) || a.name.localeCompare(b.name));
  const onlinePeers = summaries.filter((p) => p.online).length;
  const accountingLagPeers = summaries.filter((p) => p.accountingLagDetected).length;
  return {
    updatedAt: state.updatedAt || null,
    totalPeers: summaries.length,
    onlinePeers,
    offlinePeers: summaries.length - onlinePeers,
    accountingLagPeers,
    peers: summaries,
  };
}

async function dispatchDualChannelAlert(
  kind: 'down' | 'recovered' | 'accounting_lag',
  peerName: string,
  vpnIp: string,
  handshakeAgeSec: number | null,
  latencyMs: number | null,
  extra?: { lagMinutes?: number | null; activeSessions?: number },
): Promise<void> {
  const safeName = escapeHtml(peerName);
  const safeIp = escapeHtml(vpnIp);
  const ageText = handshakeAgeSec != null ? `${handshakeAgeSec} ثانية` : 'غير متوفر';
  const latText = latencyMs != null ? `${latencyMs} ms` : '—';

  const title =
    kind === 'down'
      ? `انقطاع نفق راوتر بعيد: ${peerName}`
      : kind === 'accounting_lag'
        ? `توقف تحديثات محاسبة RADIUS: ${peerName}`
        : `عودة نفق راوتر بعيد للعمل: ${peerName}`;

  const pushBody =
    kind === 'down'
      ? `الراوتر ${peerName} (${vpnIp}) غير متصل منذ أكثر من 3 دقائق (آخر مصافحة: ${ageText}).`
      : kind === 'accounting_lag'
        ? `نفق ${peerName} (${vpnIp}) متصل، لكن توقفت حزم RADIUS Accounting منذ ${extra?.lagMinutes ?? ACCOUNTING_LAG_THRESHOLD_MIN} دقيقة رغم وجود ${extra?.activeSessions ?? 0} جلسة نشطة.`
        : `عاد الراوتر ${peerName} (${vpnIp}) للاتصال بنجاح (الاستجابة: ${latText}).`;

  const telegramHtml =
    kind === 'down'
      ? [
          `🔴 <b>تنبيه انقطاع نفق VPN لراوتر بعيد</b>`,
          `<b>الراوتر:</b> ${safeName}`,
          `<b>عنوان النفق:</b> <code>${safeIp}</code>`,
          `<b>آخر مصافحة WireGuard:</b> ${ageText}`,
          `تحقق من خط الإنترنت (Starlink/WAN) أو حالة الراوتر من مركز التحكم السحابي.`,
        ].join('\n')
      : kind === 'accounting_lag'
        ? [
            `🟠 <b>تنبيه عطل صامت في محاسبة RADIUS</b>`,
            `<b>الراوتر:</b> ${safeName}`,
            `<b>عنوان النفق:</b> <code>${safeIp}</code>`,
            `<b>الجلسات النشطة:</b> ${extra?.activeSessions ?? 0}`,
            `<b>آخر تحديث محاسبة:</b> قبل ${extra?.lagMinutes ?? ACCOUNTING_LAG_THRESHOLD_MIN} دقيقة`,
            `النفق متصل لكن حزم Accounting-Interim-Update متوقفة — تحقق من FreeRADIUS ومنفذ 1813 وإعداد interim-update في MikroTik.`,
          ].join('\n')
        : [
            `🟢 <b>عودة نفق VPN للعمل</b>`,
            `<b>الراوتر:</b> ${safeName}`,
            `<b>عنوان النفق:</b> <code>${safeIp}</code>`,
            `<b>زمن الاستجابة:</b> ${latText}`,
          ].join('\n');

  // 1. Telegram alert (best-effort)
  try {
    const settings = await prisma.telegramBackupSettings.findFirst({
      where: { enabled: true },
      orderBy: { createdAt: 'desc' },
    });
    if (settings?.botToken && settings?.chatId) {
      const botToken = decryptSecretSafe(settings.botToken);
      if (botToken) {
        const { sendTelegramMessage } = await import('@/server/services/notifications/telegram.service');
        await sendTelegramMessage(
          {
            botToken,
            chatId: settings.chatId,
            topicId: settings.healthTopicId || undefined,
            apiBaseUrl: settings.telegramApiBase || undefined,
          },
          telegramHtml,
        );
      }
    }
  } catch (err) {
    logger.warn({ err: getErrorMessage(err), vpnIp }, 'vpn-watchdog telegram alert failed');
  }

  // 2. Web Push alert to all active admins (best-effort)
  try {
    const { sendWebPushToAllAdmins } = await import('@/server/services/push-notification.service');
    await sendWebPushToAllAdmins({
      title,
      body: pushBody,
      url: '/admin/network/vpn-server',
      tag: `vpn-watchdog-${kind}-${vpnIp}`,
      requireInteraction: kind !== 'recovered',
    });
  } catch (err) {
    logger.warn({ err: getErrorMessage(err), vpnIp }, 'vpn-watchdog web-push alert failed');
  }
}

async function checkAccountingHealthByNasIps(
  nasIps: string[],
  nowMs: number,
): Promise<Map<string, { activeSessions: number; lagMinutes: number | null; lagDetected: boolean }>> {
  const result = new Map<string, { activeSessions: number; lagMinutes: number | null; lagDetected: boolean }>();
  if (nasIps.length === 0) return result;
  try {
    const grouped = await prisma.radacct.groupBy({
      by: ['nasipaddress'],
      where: {
        nasipaddress: { in: nasIps },
        acctstoptime: null,
      },
      _count: { _all: true },
      _max: { acctupdatetime: true, acctstarttime: true },
    });
    for (const row of grouped) {
      const activeSessions = row._count._all;
      const latest = row._max.acctupdatetime || row._max.acctstarttime || null;
      const lagMinutes = latest ? Math.floor((nowMs - latest.getTime()) / 60_000) : null;
      const lagDetected = activeSessions > 0 && lagMinutes !== null && lagMinutes >= ACCOUNTING_LAG_THRESHOLD_MIN;
      result.set(row.nasipaddress, { activeSessions, lagMinutes, lagDetected });
    }
  } catch (err) {
    logger.warn({ err: getErrorMessage(err) }, 'vpn-watchdog accounting health check skipped');
  }
  return result;
}

async function persistHourlySlaSnapshot(snapshot: WatchdogSnapshot): Promise<void> {
  if (snapshot.peers.length === 0) return;
  try {
    const compact = {
      updatedAt: snapshot.updatedAt,
      totalPeers: snapshot.totalPeers,
      onlinePeers: snapshot.onlinePeers,
      accountingLagPeers: snapshot.accountingLagPeers,
      peers: snapshot.peers.map((p) => ({
        vpnIp: p.vpnIp,
        name: p.name,
        online: p.online,
        uptimePct24h: p.uptimePct24h,
        avgLatencyMs24h: p.avgLatencyMs24h,
        drops24h: p.drops24h,
        accountingLagDetected: Boolean(p.accountingLagDetected),
        lastSeenAt: p.lastSeenAt,
      })),
    };
    await prisma.activityLog.create({
      data: {
        username: 'system-watchdog',
        userRole: 'SYSTEM',
        action: 'vpn_sla_snapshot',
        module: 'cloud_vpn_sla',
        status: snapshot.offlinePeers > 0 || snapshot.accountingLagPeers > 0 ? 'warning' : 'success',
        description: `SLA Snapshot: ${snapshot.onlinePeers}/${snapshot.totalPeers} online, lag=${snapshot.accountingLagPeers}`,
        metadata: JSON.stringify(compact),
      },
    });
  } catch (err) {
    logger.warn({ err: getErrorMessage(err) }, 'vpn-watchdog failed to persist SLA snapshot');
  }
}

export async function getVpnTunnelQualitySnapshot(): Promise<WatchdogSnapshot> {
  const state = await readState();
  return buildSnapshot(state, Date.now());
}

export async function getVpnSlaReport(days = 30): Promise<VpnSlaReport> {
  const safeDays = Math.min(90, Math.max(1, Math.floor(Number(days) || 30)));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  const logs = await prisma.activityLog
    .findMany({
      where: {
        module: 'cloud_vpn_sla',
        action: 'vpn_sla_snapshot',
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'asc' },
      select: { metadata: true, createdAt: true },
      take: 2400, // up to 90d hourly snapshots
    })
    .catch(() => [] as Array<{ metadata: string | null; createdAt: Date }>);

  const acc = new Map<
    string,
    {
      vpnIp: string;
      name: string;
      uptimeSum: number;
      uptimeCount: number;
      latSum: number;
      latCount: number;
      totalDrops: number;
      accountingLagEvents: number;
      lastSeenAt: string | null;
    }
  >();

  const ingestPeer = (p: {
    vpnIp: string;
    name?: string;
    uptimePct24h?: number;
    avgLatencyMs24h?: number | null;
    drops24h?: number;
    accountingLagDetected?: boolean;
    lastSeenAt?: string | null;
  }) => {
    if (!p.vpnIp) return;
    const entry = acc.get(p.vpnIp) || {
      vpnIp: p.vpnIp,
      name: p.name || p.vpnIp,
      uptimeSum: 0,
      uptimeCount: 0,
      latSum: 0,
      latCount: 0,
      totalDrops: 0,
      accountingLagEvents: 0,
      lastSeenAt: null,
    };
    if (p.name) entry.name = p.name;
    if (typeof p.uptimePct24h === 'number' && Number.isFinite(p.uptimePct24h)) {
      entry.uptimeSum += p.uptimePct24h;
      entry.uptimeCount += 1;
    }
    if (typeof p.avgLatencyMs24h === 'number' && Number.isFinite(p.avgLatencyMs24h)) {
      entry.latSum += p.avgLatencyMs24h;
      entry.latCount += 1;
    }
    if (typeof p.drops24h === 'number' && p.drops24h > 0) {
      entry.totalDrops += p.drops24h;
    }
    if (p.accountingLagDetected) {
      entry.accountingLagEvents += 1;
    }
    if (p.lastSeenAt && (!entry.lastSeenAt || p.lastSeenAt > entry.lastSeenAt)) {
      entry.lastSeenAt = p.lastSeenAt;
    }
    acc.set(p.vpnIp, entry);
  };

  for (const row of logs) {
    if (!row.metadata) continue;
    try {
      const parsed = JSON.parse(row.metadata) as { peers?: Array<Parameters<typeof ingestPeer>[0]> };
      for (const peer of parsed.peers || []) ingestPeer(peer);
    } catch {
      /* skip malformed row */
    }
  }

  // Always fold in current live 24h watchdog state so freshly deployed servers still get an immediate report
  const live = await getVpnTunnelQualitySnapshot();
  for (const peer of live.peers) {
    if (!acc.has(peer.vpnIp) || logs.length === 0) {
      ingestPeer(peer);
    }
  }

  const peers: PeerSlaRow[] = Array.from(acc.values())
    .map((e) => ({
      vpnIp: e.vpnIp,
      name: e.name,
      uptimePct: e.uptimeCount > 0 ? Math.round((e.uptimeSum / e.uptimeCount) * 10) / 10 : 0,
      avgLatencyMs: e.latCount > 0 ? Math.round((e.latSum / e.latCount) * 10) / 10 : null,
      totalDrops: e.totalDrops,
      accountingLagEvents: e.accountingLagEvents,
      snapshotsCount: e.uptimeCount,
      lastSeenAt: e.lastSeenAt,
    }))
    .sort((a, b) => a.uptimePct - b.uptimePct || a.name.localeCompare(b.name));

  return {
    generatedAt: new Date().toISOString(),
    days: safeDays,
    totalSnapshots: logs.length,
    peers,
  };
}

export function formatVpnSlaCsv(report: VpnSlaReport): string {
  const header = [
    'Router Name',
    'VPN IP',
    'Uptime %',
    'Avg Latency (ms)',
    'Total Drops',
    'RADIUS Accounting Lag Events',
    'Snapshots',
    'Last Seen (ISO)',
  ];
  const lines = [header.map(csvSafeCell).join(',')];
  for (const p of report.peers) {
    lines.push(
      [
        p.name,
        p.vpnIp,
        p.uptimePct,
        p.avgLatencyMs ?? '',
        p.totalDrops,
        p.accountingLagEvents,
        p.snapshotsCount,
        p.lastSeenAt ?? '',
      ]
        .map(csvSafeCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\n')}\n`;
}

export async function runVpnTunnelWatchdog(options?: {
  probeLatency?: boolean;
  sendAlerts?: boolean;
}): Promise<WatchdogRunResult> {
  const probeLatency = options?.probeLatency ?? true;
  const sendAlerts = options?.sendAlerts ?? true;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const statusRes = await runVpnCtl<{
    wireguard?: {
      installed?: boolean;
      active?: boolean;
      peers?: Array<{
        publicKey: string;
        allowedIps?: string | null;
        handshakeAgeSec?: number | null;
        online?: boolean;
      }>;
    };
  }>({ action: 'status' }, 15_000);

  const state = await readState();
  if (!statusRes.ok || !statusRes.data?.wireguard?.peers) {
    return {
      ...buildSnapshot(state, nowMs),
      alertsSent: 0,
      recoveriesSent: 0,
      accountingAlertsSent: 0,
      helperAvailable: false,
    };
  }

  // Enrich peer names from vpnClient table (read-only lookup)
  const dbClients = await prisma.vpnClient
    .findMany({
      where: { vpnIp: { not: '' } },
      select: { vpnIp: true, name: true },
    })
    .catch(() => [] as Array<{ vpnIp: string; name: string }>);
  const nameByIp = new Map(dbClients.map((c) => [c.vpnIp.trim(), c.name]));

  const livePeers = statusRes.data.wireguard.peers
    .map((p) => {
      const vpnIp = (p.allowedIps || '').split(',')[0]?.split('/')[0]?.trim() || '';
      return {
        publicKey: p.publicKey,
        vpnIp,
        name: nameByIp.get(vpnIp) || vpnIp || p.publicKey.slice(0, 10),
        online: Boolean(p.online),
        handshakeAgeSec: typeof p.handshakeAgeSec === 'number' ? p.handshakeAgeSec : null,
      };
    })
    .filter((p) => Boolean(p.vpnIp));

  // Optional bounded-concurrency latency probe via hadramout-vpn-ctl health_check
  const latencyByIp = new Map<string, number | null>();
  if (probeLatency && livePeers.length > 0) {
    const queue = livePeers.slice(0, MAX_PROBED_PEERS);
    let idx = 0;
    const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, queue.length) }, async () => {
      while (idx < queue.length) {
        const peer = queue[idx++];
        if (!peer) break;
        const h = await runVpnCtl<{ latencyMs?: number | null; pingReachable?: boolean }>(
          { action: 'health_check', vpnIp: peer.vpnIp, publicKey: peer.publicKey },
          6_000,
        );
        if (h.ok && h.data && h.data.pingReachable && typeof h.data.latencyMs === 'number') {
          latencyByIp.set(peer.vpnIp, h.data.latencyMs);
        } else {
          latencyByIp.set(peer.vpnIp, null);
        }
      }
    });
    await Promise.all(workers);
  }

  // Check silent RADIUS accounting lag across all live peer IPs in a single grouped DB query
  const accountingByIp = await checkAccountingHealthByNasIps(
    livePeers.map((p) => p.vpnIp),
    nowMs,
  );

  const cutoff = nowMs - WINDOW_24H_MS;
  let alertsSent = 0;
  let recoveriesSent = 0;
  let accountingAlertsSent = 0;

  for (const peer of livePeers) {
    const prev = state.peers[peer.vpnIp];
    const latencyMs = latencyByIp.get(peer.vpnIp) ?? null;
    const isOnline = peer.online || latencyMs !== null;
    const nextState: 'online' | 'offline' = isOnline ? 'online' : 'offline';

    const dropTimestamps = (prev?.dropTimestamps || []).filter((ts) => ts >= cutoff);
    const samples = (prev?.samples || []).filter((s) => s.ts >= cutoff);
    samples.push({
      ts: nowMs,
      online: isOnline,
      latencyMs,
      handshakeAgeSec: peer.handshakeAgeSec,
    });
    if (samples.length > MAX_SAMPLES_PER_PEER) {
      samples.splice(0, samples.length - MAX_SAMPLES_PER_PEER);
    }

    let lastAlertAt = prev?.lastAlertAt ?? null;
    let lastAcctLagAlertAt = prev?.lastAcctLagAlertAt ?? null;

    if (prev && prev.lastState === 'online' && nextState === 'offline') {
      dropTimestamps.push(nowMs);
      if (sendAlerts && (!lastAlertAt || nowMs - lastAlertAt >= ALERT_COOLDOWN_MS)) {
        await dispatchDualChannelAlert('down', peer.name, peer.vpnIp, peer.handshakeAgeSec, null);
        lastAlertAt = nowMs;
        alertsSent += 1;
      }
    } else if (prev && prev.lastState === 'offline' && nextState === 'online') {
      if (sendAlerts) {
        await dispatchDualChannelAlert('recovered', peer.name, peer.vpnIp, peer.handshakeAgeSec, latencyMs);
        lastAlertAt = nowMs;
        recoveriesSent += 1;
      }
    }

    // Silent RADIUS accounting lag check (only when tunnel itself is online)
    const acct = accountingByIp.get(peer.vpnIp);
    const accountingLagDetected = Boolean(isOnline && acct?.lagDetected);
    if (
      accountingLagDetected &&
      sendAlerts &&
      (!lastAcctLagAlertAt || nowMs - lastAcctLagAlertAt >= ALERT_COOLDOWN_MS)
    ) {
      await dispatchDualChannelAlert('accounting_lag', peer.name, peer.vpnIp, peer.handshakeAgeSec, latencyMs, {
        lagMinutes: acct?.lagMinutes ?? ACCOUNTING_LAG_THRESHOLD_MIN,
        activeSessions: acct?.activeSessions ?? 0,
      });
      lastAcctLagAlertAt = nowMs;
      accountingAlertsSent += 1;
    }

    state.peers[peer.vpnIp] = {
      vpnIp: peer.vpnIp,
      publicKey: peer.publicKey,
      name: peer.name,
      lastState: nextState,
      lastSeenAt: isOnline ? nowIso : (prev?.lastSeenAt ?? null),
      lastAlertAt,
      lastAcctLagAlertAt,
      accountingLagDetected,
      accountingLagMinutes: acct?.lagMinutes ?? null,
      activeSessions: acct?.activeSessions ?? 0,
      dropTimestamps,
      samples,
    };
  }

  // Prune deleted peers that are no longer live and have no recent 24h samples
  const liveIpSet = new Set(livePeers.map((p) => p.vpnIp));
  for (const [ip, stored] of Object.entries(state.peers)) {
    if (!liveIpSet.has(ip)) {
      const stillRecent = (stored.samples || []).some((sample) => sample.ts >= cutoff);
      if (!stillRecent) {
        delete state.peers[ip];
      }
    }
  }

  state.updatedAt = nowIso;
  const snapshot = buildSnapshot(state, nowMs);

  // Persist hourly durable SLA snapshot to activityLog DB
  if (!state.lastDbSnapshotAt || nowMs - state.lastDbSnapshotAt >= DB_SLA_SNAPSHOT_INTERVAL_MS) {
    await persistHourlySlaSnapshot(snapshot);
    state.lastDbSnapshotAt = nowMs;
  }

  await writeState(state);

  return {
    ...snapshot,
    alertsSent,
    recoveriesSent,
    accountingAlertsSent,
    helperAvailable: true,
  };
}
