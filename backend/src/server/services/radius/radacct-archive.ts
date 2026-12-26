import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { resolveRetentionDays } from '@/server/services/radius/radacct-retention';

const log = createLogger('radacct-archive');

export interface RadacctArchiveOptions {
  /** Minimum age in days for closed sessions (defaults to RADACCT_RETENTION_DAYS or 90). */
  retentionDays?: number;
  /** Maximum rows copied per batch (clamped 100..10000, default 1000). */
  batchSize?: number;
  /** Maximum batches per run (clamped 1..50, default 10). */
  maxBatches?: number;
  /** When true, only counts eligible rows without writing. */
  dryRun?: boolean;
  /**
   * Safety guard: destructive deletion from live `radacct` is disabled by default.
   * Keep false until FreeRADIUS replay-safe archival is validated on live hardware.
   */
  allowDelete?: boolean;
}

export interface RadacctArchiveResult {
  retentionDays: number;
  cutoffIso: string;
  eligibleCount: number;
  archivedCount: number;
  deletedCount: number;
  batchesExecuted: number;
  dryRun: boolean;
  deleteEnabled: boolean;
}

const ARCHIVE_COLUMNS = `
  radacctid, acctsessionid, acctuniqueid, username, groupname, realm,
  nasipaddress, nasportid, nasporttype, acctstarttime, acctupdatetime, acctstoptime,
  acctinterval, acctsessiontime, acctauthentic, connectinfo_start, connectinfo_stop,
  acctinputoctets, acctoutputoctets, calledstationid, callingstationid, acctterminatecause,
  servicetype, framedprotocol, framedipaddress, framedipv6address, framedipv6prefix,
  framedinterfaceid, delegatedipv6prefix
`;

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), min), max);
}

/**
 * Copies stopped FreeRADIUS accounting rows older than `retentionDays` into
 * `radacct_archive` idempotently (via UNIQUE `acctuniqueid` + `INSERT IGNORE`).
 *
 * Non-destructive by default (`allowDelete: false`).
 */
export async function archiveClosedRadacctBatch(
  options: RadacctArchiveOptions = {},
): Promise<RadacctArchiveResult> {
  const retentionDays = options.retentionDays ?? resolveRetentionDays();
  const batchSize = clampInt(options.batchSize, 1000, 100, 10000);
  const maxBatches = clampInt(options.maxBatches, 10, 1, 50);
  const dryRun = options.dryRun ?? false;
  const deleteEnabled = options.allowDelete === true && !dryRun;

  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const cutoffIso = cutoff.toISOString();

  const countRows = await prisma.$queryRaw<Array<{ cnt: bigint | number }>>`
    SELECT COUNT(*) AS cnt
    FROM radacct
    WHERE acctstoptime IS NOT NULL
      AND acctstoptime < ${cutoff}
  `;
  const eligibleCount = Number(countRows[0]?.cnt ?? 0);

  if (dryRun || eligibleCount === 0) {
    log.info(
      { retentionDays, cutoffIso, eligibleCount, dryRun },
      'radacct archive dry-run or nothing eligible',
    );
    return {
      retentionDays,
      cutoffIso,
      eligibleCount,
      archivedCount: 0,
      deletedCount: 0,
      batchesExecuted: 0,
      dryRun,
      deleteEnabled,
    };
  }

  let archivedCount = 0;
  let deletedCount = 0;
  let batchesExecuted = 0;

  for (let i = 0; i < maxBatches; i++) {
    const idRows = await prisma.$queryRaw<Array<{ radacctid: bigint }>>`
      SELECT r.radacctid
      FROM radacct r
      LEFT JOIN radacct_archive a ON a.acctuniqueid = r.acctuniqueid
      WHERE r.acctstoptime IS NOT NULL
        AND r.acctstoptime < ${cutoff}
        AND a.radacctid IS NULL
      ORDER BY r.acctstoptime ASC, r.radacctid ASC
      LIMIT ${batchSize}
    `;

    if (idRows.length === 0) break;
    batchesExecuted++;

    const minId = idRows[0].radacctid;
    const maxId = idRows[idRows.length - 1].radacctid;
    const ids = idRows.map((row) => row.radacctid);

    const idList = Prisma.join(ids);
    const cols = Prisma.raw(ARCHIVE_COLUMNS);
    const inserted = await prisma.$executeRaw`
      INSERT IGNORE INTO radacct_archive (${cols})
      SELECT ${cols}
      FROM radacct
      WHERE acctstoptime IS NOT NULL
        AND acctstoptime < ${cutoff}
        AND radacctid IN (${idList})
    `;
    archivedCount += Number(inserted ?? 0);

    if (deleteEnabled) {
      const removed = await prisma.$executeRaw`
        DELETE r FROM radacct r
        INNER JOIN radacct_archive a ON a.acctuniqueid = r.acctuniqueid
        WHERE r.acctstoptime IS NOT NULL
          AND r.acctstoptime < ${cutoff}
          AND r.radacctid IN (${idList})
      `;
      deletedCount += Number(removed ?? 0);
    } else if (inserted === 0 && minId === maxId) {
      break;
    }
  }

  log.info(
    { retentionDays, cutoffIso, eligibleCount, archivedCount, deletedCount, batchesExecuted, deleteEnabled },
    'radacct archive run completed',
  );

  return {
    retentionDays,
    cutoffIso,
    eligibleCount,
    archivedCount,
    deletedCount,
    batchesExecuted,
    dryRun,
    deleteEnabled,
  };
}
