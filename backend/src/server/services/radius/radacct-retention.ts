import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';

/**
 * Historical usage reads and suspended destructive retention (radacct)
 * Hadramout RADIUS — P0 Accounting Integrity
 *
 * Historical aggregates are read together with live sessions; no accounting rows are deleted.
 */

export interface RadacctRetentionResult {
  retentionDays: number;
  archivedCount: number;
  deletedCount: number;
  batchesExecuted: number;
  dryRun: boolean;
  skippedReason?: string;
}

export interface ArchivedUserUsage {
  archivedInputBytes: bigint;
  archivedOutputBytes: bigint;
  archivedTotalBytes: bigint;
  archivedSessionTime: number;
}

export function resolveRetentionDays(envValue = process.env.RADACCT_RETENTION_DAYS): number {
  const parsed = Number(envValue);
  if (!Number.isFinite(parsed) || parsed < 30) return 90;
  return Math.min(Math.floor(parsed), 3650);
}

// Database counter validation is shared by authorization and accounting.
// Do not coerce malformed stored values to zero or round unsafe JS numbers.
function readExactCounter(value: bigint | number | string | null, field: string): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,40}$/.test(value)) return BigInt(value);
  throw new Error(`Invalid stored accounting counter: ${field}`);
}

function readExactDuration(value: bigint | number | string | null, field: string): number {
  const seconds = readExactCounter(value, field);
  if (seconds > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Unsafe stored accounting duration: ${field}`);
  return Number(seconds);
}

export class ArchiveReviewRequired extends Error {}
type DetailRow = {
  kind: 'detail'; session_count: bigint; invalid_rows: bigint;
  input_bytes: string; output_bytes: string; duration_seconds: string;
  archived_input_bytes: string; archived_output_bytes: string; archived_session_time: string;
  latest_event: Date; high_water: bigint;
};
type ArchiveRow = {
  session_count: bigint; high_water: bigint;
  kind: 'archive';
  archived_input_bytes: bigint;
  archived_output_bytes: bigint;
  archived_total_bytes: bigint;
  archived_session_time: number | bigint;
};
type SummaryRow = {
  kind: 'summary';
  high_water?: bigint | null;
  session_count: bigint;
  identities: bigint;
  invalid_rows: bigint;
  active_count: bigint;
  input_count: bigint;
  output_count: bigint;
  duration_count: bigint;
  input_bytes: string;
  output_bytes: string;
  duration_seconds: string;
};

function archivedCounters(row?: ArchiveRow): ArchivedUserUsage {
  if (!row) {
    return { archivedInputBytes: 0n, archivedOutputBytes: 0n, archivedTotalBytes: 0n, archivedSessionTime: 0 };
  }
  if (row.session_count != null && !readExactDuration(row.session_count, 'archive_count')) {
    throw new ArchiveReviewRequired('Archive coverage requires review');
  }
  const archivedInputBytes = readExactCounter(row.archived_input_bytes, 'archived_input_bytes');
  const archivedOutputBytes = readExactCounter(row.archived_output_bytes, 'archived_output_bytes');
  const archivedTotalBytes = readExactCounter(row.archived_total_bytes, 'archived_total_bytes');
  if (archivedInputBytes + archivedOutputBytes !== archivedTotalBytes) {
    throw new ArchiveReviewRequired('Archived accounting totals do not reconcile');
  }
  const archivedSessionTime = readExactDuration(row.archived_session_time, 'archived_session_time');
  return { archivedInputBytes, archivedOutputBytes, archivedTotalBytes, archivedSessionTime };
}

/**
 * radacct has a unique, persisted high-water mark per session. Aggregate only
 * these rows, never raw packets. SUM returns DECIMAL; transport sums as decimal
 * strings to avoid rounding or overflowing BIGINT. Preserve missing readings.
 */
export async function readVoucherUsageWithin(db: Pick<Prisma.TransactionClient, '$queryRaw'>, username: string) {
  const rows = await db.$queryRaw<Array<SummaryRow | ArchiveRow | DetailRow>>`
    SELECT 'summary' AS kind, COUNT(*) AS session_count, COUNT(DISTINCT acctuniqueid) AS identities,
           COUNT(CASE WHEN acctuniqueid = '' OR acctuniqueid REGEXP '^[[:space:]]|[[:space:]]$'
                     OR acctinputoctets < 0 OR acctoutputoctets < 0 OR acctsessiontime < 0
                     THEN 1 END) AS invalid_rows,
           COUNT(*) - COUNT(acctstoptime) AS active_count,
           COUNT(acctinputoctets) AS input_count, COUNT(acctoutputoctets) AS output_count,
           COUNT(acctsessiontime) AS duration_count,
           CAST(COALESCE(SUM(acctinputoctets),0) AS CHAR) AS input_bytes,
           CAST(COALESCE(SUM(acctoutputoctets),0) AS CHAR) AS output_bytes,
           CAST(COALESCE(SUM(acctsessiontime),0) AS CHAR) AS duration_seconds,
           NULL AS archived_input_bytes, NULL AS archived_output_bytes,
           NULL AS archived_total_bytes, NULL AS archived_session_time,
           NULL AS latest_event, MIN(radacctid) AS high_water
      FROM radacct WHERE username = ${username}
    UNION ALL
    SELECT 'archive', CAST(archived_sessions_count AS SIGNED),NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
           CAST(archived_input_bytes AS CHAR),CAST(archived_output_bytes AS CHAR),
           CAST(archived_total_bytes AS CHAR),CAST(archived_session_time AS CHAR),
           NULL, last_archived_radacct_id
      FROM radacct_usage_archive WHERE username = ${username}
    UNION ALL
    SELECT 'detail', COUNT(*),NULL,
           COUNT(CASE WHEN a.acctuniqueid='' OR a.acctuniqueid REGEXP '^[[:space:]]|[[:space:]]$'
              OR a.acctsessionid='' OR a.nasipaddress='' OR a.acctstarttime IS NULL OR a.acctstoptime IS NULL
              OR BINARY a.username<>BINARY ${username}
              OR a.acctinputoctets IS NULL OR a.acctoutputoctets IS NULL OR a.acctsessiontime IS NULL
              OR a.acctinputoctets<0 OR a.acctoutputoctets<0 OR a.acctstoptime<a.acctstarttime
              OR (l.radacctid IS NOT NULL AND NOT (
                 BINARY l.username=BINARY a.username AND BINARY l.acctuniqueid=BINARY a.acctuniqueid
                 AND BINARY l.acctsessionid=BINARY a.acctsessionid AND l.nasipaddress=a.nasipaddress
                 AND l.acctstarttime <=> a.acctstarttime AND l.acctstoptime <=> a.acctstoptime
                 AND l.acctinputoctets <=> a.acctinputoctets AND l.acctoutputoctets <=> a.acctoutputoctets
                 AND l.acctsessiontime <=> a.acctsessiontime)) THEN 1 END),
           NULL,NULL,NULL,NULL,
           CAST(SUM(a.acctinputoctets) AS CHAR),CAST(SUM(a.acctoutputoctets) AS CHAR),CAST(SUM(a.acctsessiontime) AS CHAR),
           CAST(SUM(IF(l.radacctid IS NULL,a.acctinputoctets,0)) AS CHAR),
           CAST(SUM(IF(l.radacctid IS NULL,a.acctoutputoctets,0)) AS CHAR),NULL,
           CAST(SUM(IF(l.radacctid IS NULL,a.acctsessiontime,0)) AS CHAR),
           MAX(a.acctstoptime),MAX(a.radacctid)
      FROM radacct_archive a LEFT JOIN radacct l ON l.acctuniqueid=a.acctuniqueid
      WHERE a.username=${username} HAVING COUNT(*)>0`;
  let detail: DetailRow | undefined;
  let summary: SummaryRow | undefined;
  let archive: ArchiveRow | undefined;
  for (const row of rows) {
    if (row.kind === 'detail' && !detail) detail = row;
    else if (row.kind === 'archive' && !archive) archive = row;
    else if (row.kind === 'summary' && !summary) summary = row;
    else throw new Error('Unexpected or duplicate accounting row');
  }
  if (!summary) throw new Error('Missing accounting summary');
  const sessionCount = readExactDuration(summary.session_count, 'session_count');
  if (readExactDuration(summary.identities, 'identities') !== sessionCount ||
      readExactDuration(summary.invalid_rows, 'invalid_rows') !== 0) {
    throw new Error('Invalid accounting counter or session identity');
  }
  const count = (n: bigint, field: string) => {
    const value = readExactDuration(n, field);
    if (value > sessionCount) throw new Error('Invalid accounting count');
    return value;
  };
  const activeSessionCount = count(summary.active_count, 'active_count');
  const inputCount = count(summary.input_count, 'input_count');
  const outputCount = count(summary.output_count, 'output_count');
  const durationCount = count(summary.duration_count, 'duration_count');
  const totalInputBytes = readExactCounter(summary.input_bytes, 'input_bytes');
  const totalOutputBytes = readExactCounter(summary.output_bytes, 'output_bytes');
  const totalSessionTimeSeconds = readExactDuration(summary.duration_seconds, 'duration_seconds');
  // Detail mirrors can coexist with current sessions. A summary has no
  // session IDs: substitute detail only when its full coverage reconciles.
  // An aggregate alone cannot prove disjoint coverage if its range crosses
  // the first live row. Never sum that ambiguous overlap into the balance.
  if (archive && !detail && summary.high_water != null &&
      archive.high_water > 0n && archive.high_water >= summary.high_water) {
    throw new ArchiveReviewRequired('Archive coverage requires review');
  }
  let archivedUsage = archivedCounters(archive);
  if (detail) {
    if (Number(detail.invalid_rows) || (archive && (
        Number(archive.session_count) !== Number(detail.session_count) ||
        (archive.high_water > 0n && archive.high_water !== detail.high_water) ||
        archivedUsage.archivedInputBytes !== BigInt(detail.input_bytes) ||
        archivedUsage.archivedOutputBytes !== BigInt(detail.output_bytes) ||
        archivedUsage.archivedSessionTime !== Number(detail.duration_seconds)))) {
      throw new ArchiveReviewRequired('Archive coverage requires review');
    }
    const archivedInputBytes = readExactCounter(detail.archived_input_bytes, 'detail_input');
    const archivedOutputBytes = readExactCounter(detail.archived_output_bytes, 'detail_output');
    archivedUsage = { archivedInputBytes, archivedOutputBytes, archivedTotalBytes: archivedInputBytes + archivedOutputBytes,
      archivedSessionTime: readExactDuration(detail.archived_session_time, 'detail_time') };
  }
  if (!Number.isSafeInteger(totalSessionTimeSeconds + archivedUsage.archivedSessionTime)) {
    throw new Error('Unsafe combined accounting duration');
  }
  return {
    sessionCount, activeSessionCount, inputCount, outputCount, durationCount,
    hasArchive: !!archive || !!detail, lastArchivedEvent: detail?.latest_event ?? null, archivedUsage,
    liveUsage: { totalInputBytes, totalOutputBytes, totalBytes: totalInputBytes + totalOutputBytes, totalSessionTimeSeconds },
  };
}

export function readVoucherUsageSnapshot(username: string) {
  return prisma.$transaction(tx => readVoucherUsageWithin(tx, username), { isolationLevel: 'RepeatableRead' });
}

/**
 * Destructive retention is suspended until a per-session archive and replay-safe
 * FreeRADIUS integration have been qualified. Existing aggregates remain readable.
 */
export async function pruneClosedRadacctHistory(options?: {
  retentionDays?: number; batchSize?: number; maxBatches?: number; dryRun?: boolean;
}): Promise<RadacctRetentionResult> {
  const retentionDays = options?.retentionDays ?? resolveRetentionDays();
  const dryRun = options?.dryRun ?? false;
  return { retentionDays, archivedCount: 0, deletedCount: 0, batchesExecuted: 0, dryRun,
    skippedReason: 'RETENTION_SUSPENDED_PENDING_REPLAY_SAFE_ARCHIVE' };
}
