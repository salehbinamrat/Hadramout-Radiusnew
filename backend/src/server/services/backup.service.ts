import 'server-only'
import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError } from '@/server/logger';
import { prisma } from '@/server/db/client'
import { workloadGuard } from '@/server/runtime/workload-guard'
import { logActivity } from '@/server/services/activity-log.service'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { formatWIB, nowAden } from '@/lib/timezone'
import { BackupCheckError, openArchive, writeBackup } from '../crypto/backup-stream'
import { dumpDatabase, liveSchema, parseDbUrl, verifyCopy, withRestoreWorkspace } from './backup-mariadb'

// Never put successful backups in a world-writable temporary directory.
async function ensureBackupDir() {
  for (const dir of ['/var/backups/salfanet', join(homedir(), '.local', 'share', 'hadramout', 'backups')]) {
    try {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      const stat = await fs.lstat(dir)
      if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) ||
          await fs.realpath(/*turbopackIgnore: true*/ dir) !== dir) continue
      await fs.access(dir, fs.constants.W_OK)
      return dir
    } catch { /* try the application account's private directory */ }
  }
  throw Error('تعذّر فتح مجلد نسخ احتياطي آمن.')
}

export async function createBackup(
  type: 'auto' | 'manual' = 'manual',
  scope: 'full' | 'critical' = 'full',
) {
  const dir = await ensureBackupDir()
  const id = crypto.randomUUID()
  const timestamp = formatWIB(nowAden(), 'yyyy-MM-dd_HH-mm-ss')
  const company = await prisma.company.findFirst({ select: { name: true } })
  const slug = company?.name?.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'backup'
  const encrypted = process.env.BACKUP_ENCRYPTION_ENABLED !== 'false'
  const scopeTag = scope === 'critical' ? '_critical' : ''
  const filename = `${slug}${scopeTag}_${timestamp}_${id}.sql${encrypted ? '.gz.enc' : ''}`
  const filepath = join(dir, filename)
  const staging = join(dir, '.' + id + '.partial')
  let published = false
  let sha256: string | null = null
  try {
    const out = await fs.open(staging, 'wx+', 0o600)
    try {
      const digest = await dumpDatabase(dir, out, encrypted, scope)
      sha256 = typeof digest === 'string' ? digest : (digest as { sha256?: string } | null)?.sha256 ?? null
      await out.sync()
    } finally {
      await out.close()
    }
    await fs.rename(staging, filepath)
    published = true
    const { size } = await fs.stat(filepath)
    const backup = await prisma.backupHistory.create({
      data: { id, filename, filepath, filesize: size, type, scope, sha256, status: 'success', method: 'local', createdAt: nowAden() },
    })
    return { success: true, backup, filepath }
  } catch {
    if (published) await fs.unlink(filepath).catch(() => {})
    const message = 'تعذّر إنشاء النسخة. راجع المساحة ومفتاح التشفير وصلاحيات تصدير MariaDB.'
    await prisma.backupHistory.create({
      data: { id, filename, filepath: null, filesize: 0, type, scope, status: 'failed', method: 'local', error: message, createdAt: nowAden() },
    }).catch(() => {})
    throw Error(message)
  } finally {
    await fs.unlink(staging).catch(() => {})
  }
}

// Called only after the isolated import succeeds. Do not trust uploaded names,
// scope labels or timestamps. An uploaded archive cannot replace a scheduled dump.
export async function saveVerifiedUpload(sql: fs.FileHandle, sha256: string) {
  const dir = await ensureBackupDir()
  const id = crypto.randomUUID()
  const filename = `uploaded_${id}.sql.gz.enc`
  const filepath = join(dir, filename)
  const out = await fs.open(filepath, 'wx+', 0o600)
  try {
    const input = sql.createReadStream({ start: 0, autoClose: false })
    const digest = await writeBackup(dir, input, out, true)
    if (digest.sha256 !== sha256) throw new BackupCheckError('لم تتطابق بصمة النسخة المحفوظة مع نتيجة الفحص.')
    const { size } = await out.stat()
    await out.close()
    await prisma.backupHistory.create({
      data: { id, filename, filepath, filesize: size, type: 'upload', scope: 'uploaded', sha256,
        status: 'success', method: 'local', createdAt: nowAden() },
    })
    return filename
  } catch (error) {
    await out.close().catch(() => {})
    await fs.unlink(filepath).catch(() => {})
    if (error instanceof BackupCheckError || (error as NodeJS.ErrnoException)?.code === 'ENOSPC') throw error
    throw new BackupCheckError('نجح الفحص وتعذّر حفظ النسخة. راجع مفتاح التشفير وصلاحيات مجلد النسخ على الخادم.')
  }
}

/**
 * Delete backup file and database record
 */
export async function deleteBackup(id: string) {
  try {
    const backup = await prisma.backupHistory.findUnique({
      where: { id },
    });
    
    if (!backup) {
      throw new Error('Backup not found');
    }
    
    if (backup.filepath) {
      try {
        await fs.unlink(backup.filepath);
        logInfo('[Delete] File deleted:', backup.filepath);
      } catch (_err) {
        logError('[Delete] File not found or already deleted:', backup.filepath);
      }
    }
    
    await prisma.backupHistory.delete({
      where: { id },
    });
    
    logInfo('[Delete] Backup record deleted:', id);
    
    return {
      success: true,
      message: 'Backup deleted successfully',
    };
  } catch (error: unknown) {
    logError('[Delete] Error:', error);
    throw new Error('Delete failed: ' + getErrorMessage(error));
  }
}

/**
 * Get backup history from database
 */
export async function getBackupHistory(limit: number = 50) {
  return await prisma.backupHistory.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

/**
 * Get database health information
 */
export async function getDatabaseHealth() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('DATABASE_URL not configured');
  }

  const { user: _user, password: _password, host: _host, database } = parseDbUrl(dbUrl);

  try {
    const sizeResult = await prisma.$queryRaw<any[]>`
      SELECT 
        ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) as size_mb
      FROM information_schema.tables 
      WHERE table_schema = ${database}
    `;
    const sizeMB = sizeResult[0]?.size_mb || 0;
    
    const tableResult = await prisma.$queryRaw<any[]>`
      SELECT COUNT(*) as count
      FROM information_schema.tables 
      WHERE table_schema = ${database}
    `;
    const tableCount = Number(tableResult[0]?.count || 0);
    
    const connResult = await prisma.$queryRaw<any[]>`
      SHOW STATUS LIKE 'Threads_connected'
    `;
    const connections = connResult[0]?.Value || '0';
    
    const maxConnResult = await prisma.$queryRaw<any[]>`
      SHOW VARIABLES LIKE 'max_connections'
    `;
    const maxConnections = maxConnResult[0]?.Value || '100';
    
    const uptimeResult = await prisma.$queryRaw<any[]>`
      SHOW STATUS LIKE 'Uptime'
    `;
    const uptimeSeconds = parseInt(uptimeResult[0]?.Value || '0');
    const uptimeDays = Math.floor(uptimeSeconds / 86400);
    const uptimeHours = Math.floor((uptimeSeconds % 86400) / 3600);
    const uptime = `${uptimeDays}d ${uptimeHours}h`;
    
    const lastBackup = await prisma.backupHistory.findFirst({
      where: { status: 'success', type: { not: 'upload' } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    
    // Determine health status
    let status: 'healthy' | 'warning' | 'error' = 'healthy';
    const connPercent = (parseInt(connections) / parseInt(maxConnections)) * 100;
    
    if (connPercent > 80) {
      status = 'warning';
    }
    if (connPercent > 95) {
      status = 'error';
    }
    
    return {
      success: true,
      health: {
        status,
        size: `${sizeMB} MB`,
        tables: tableCount,
        connections: `${connections}/${maxConnections}`,
        lastBackup: lastBackup?.createdAt.toISOString() || null,
        uptime,
      },
    };
  } catch (error: unknown) {
    logError('[Health] Error:', error);
    return {
      success: false,
      health: {
        status: 'error' as const,
        size: 'N/A',
        tables: 0,
        connections: 'N/A',
        lastBackup: null,
        uptime: 'N/A',
      },
      error: getErrorMessage(error),
    };
  }
}

/**
 * Cleanup old backups (keep last N)
 */
/**
 * GFS (Grandfather-Father-Son) retention cleanup:
 * Keeps newest `keepLast` daily backups + 1 per week for `keepWeekly` weeks
 * + 1 per month for `keepMonthly` months.
 */
export async function cleanupOldBackups(
  keepLast: number = 7,
  keepWeekly: number = 4,
  keepMonthly: number = 3,
) {
  try {
    const allBackups = await prisma.backupHistory.findMany({
      where: { status: 'success', type: { not: 'upload' } },
      orderBy: { createdAt: 'desc' },
    });

    const keepIds = new Set<string>();
    const keptWeeks = new Set<string>();
    const keptMonths = new Set<string>();

    for (let i = 0; i < allBackups.length; i++) {
      const b = allBackups[i];
      if (i < Math.max(1, keepLast)) {
        keepIds.add(b.id);
        continue;
      }
      const d = new Date(b.createdAt);
      const year = d.getUTCFullYear();
      const monthKey = `${year}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const startOfYear = new Date(Date.UTC(year, 0, 1));
      const weekNum = Math.ceil((((d.getTime() - startOfYear.getTime()) / 86400000) + startOfYear.getUTCDay() + 1) / 7);
      const weekKey = `${year}-W${String(weekNum).padStart(2, '0')}`;

      if (keepWeekly > 0 && keptWeeks.size < keepWeekly && !keptWeeks.has(weekKey)) {
        keptWeeks.add(weekKey);
        keepIds.add(b.id);
        continue;
      }
      if (keepMonthly > 0 && keptMonths.size < keepMonthly && !keptMonths.has(monthKey)) {
        keptMonths.add(monthKey);
        keepIds.add(b.id);
      }
    }

    const toDelete = allBackups.filter(b => !keepIds.has(b.id));
    
    logInfo(`[Cleanup] Found ${allBackups.length} backups, will delete ${toDelete.length} old backups`);
    
    let deleted = 0;
    for (const backup of toDelete) {
      try {
        await deleteBackup(backup.id);
        deleted++;
      } catch (err) {
        logError(`[Cleanup] Failed to delete ${backup.id}:`, err);
      }
    }
    
    logInfo(`[Cleanup] Deleted ${deleted}/${toDelete.length} old backups`);
    
    return {
      success: true,
      deleted,
      total: toDelete.length,
    };
  } catch (error: unknown) {
    logError('[Cleanup] Error:', error);
    throw new Error('Cleanup failed: ' + getErrorMessage(error));
  }
}

/** Report success only after a real import in a separate socket-only MariaDB. */
export async function runBackupRestoreDrill(actor?: { userId: string; username: string }) {
  const latest = await prisma.backupHistory.findFirst({
    where: { status: 'success', type: { not: 'upload' } }, orderBy: { createdAt: 'desc' },
  })
  const filename = latest?.filename ?? null
  const slot = workloadGuard.acquire('db_backup', 'scheduled-drill')
  try {
    if (!slot.acquired || !latest?.filepath) throw Error('Unavailable')
    const archive = await openArchive(latest.filepath)
    try {
      const expected = await liveSchema()
      // Legacy backups can lack a recorded plaintext digest. Distinguish an
      // isolated import from verification against the specific history row.
      const historyMatched = latest.sha256 !== null
      const proof = await withRestoreWorkspace(dir => latest.sha256 === null
        ? verifyCopy(dir, archive, latest.filename, expected)
        : verifyCopy(dir, archive, latest.filename, expected, { sha256: latest.sha256 }))
      const scope = latest.scope
      const messageAr = historyMatched
        ? 'نجح الاستيراد المعزول وتطابقت بصمة البيانات مع سجل النسخة.'
        : 'نجح الاستيراد المعزول ولا تتوفر بصمة سابقة للمطابقة.'
      await logActivity({
        ...(actor ?? {username:'system'}), action: 'backup_restore_drill', module: 'system', description: messageAr,
        status: 'success', metadata: { filename, scope, historyMatched, ...proof },
      })
      return { success: true, filename, scope, historyMatched, ...proof, messageAr }
    } finally {
      await archive.close()
    }
  } catch {
    const messageAr = !slot.acquired ? (slot.messageAr ?? 'المهمة مشغولة.') :
      !latest?.filepath ? 'لا توجد نسخة احتياطية ناجحة متاحة للفحص.' :
      'فشل الاستيراد المعزول أو التحقق من النسخة. راجع مخطط القاعدة والمفتاح والمساحة وأدوات MariaDB.'
    await logActivity({
      ...(actor ?? {username:'system'}), action: 'backup_restore_drill', module: 'system', description: messageAr,
      status: 'error', metadata: { filename },
    })
    return { success: false, filename, encrypted: !!filename?.endsWith('.enc'), verifiedBytes: 0, sha256: null, messageAr }
  } finally {
    if (slot.acquired) slot.release?.()
  }
}
