import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access'
import { workloadGuard } from '@/server/runtime/workload-guard'
import { withScratchFile } from '@/server/crypto/backup-stream'
import { liveSchema, verifyCopy, withRestoreWorkspace } from '@/server/services/backup-mariadb'
import { receiveBackupPart, saveBackupUpload, uploadFailure } from '@/server/services/backup-upload'
import { saveVerifiedUpload } from '@/server/services/backup.service'
import { logActivity } from '@/server/services/activity-log.service'

export const maxDuration = 300

/** Rehearse .sql, .sql.gz and .sql.gz.enc uploads. Cutover is an offline operation. */
export async function POST(request: NextRequest) {
  const auth = await requireGlobalOperation(requirePermission('settings.edit'))
  if (!auth.authorized) return auth.response
  const actor = { userId: auth.userId, username: auth.session?.user?.name || auth.userId,
    action: 'backup_restore_preview', module: 'system' as const, request }
  const lease = workloadGuard.acquire('db_backup', auth.userId)
  if (!lease.acquired) return NextResponse.json(
    { success: false, error: lease.messageAr },
    { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(lease.retryAfterSeconds ?? 15) } },
  )
  try {
    const command = request.headers.get('x-backup-upload')
    let proof: Awaited<ReturnType<typeof verifyCopy>>
    if (command !== null) {
      const part = await receiveBackupPart(request, auth.userId, command)
      if (!part.file) {
        return NextResponse.json({ ...part, verified: false, applied: false },
          { headers: { 'Cache-Control': 'private, no-store' } })
      }
      try {
        if (part.save) actor.action = 'backup_upload'
        proof = await withRestoreWorkspace(async dir => verifyCopy(dir, part.file, part.suffix,
          await liveSchema(), undefined, part.save ? saveVerifiedUpload : undefined))
      } finally {
        await part.file.close()
      }
    } else {
      // The administration app and older dashboards still use preview-only multipart.
      proof = await withRestoreWorkspace(dir => withScratchFile(dir, async file => {
        const suffix = await saveBackupUpload(request, dir, file)
        return verifyCopy(dir, file, suffix, await liveSchema())
      }))
    }
    const message = proof.savedFilename
      ? 'نجح الفحص وحُفظت النسخة مشفّرة في السجل. لم تُستبدل بيانات الخادم.'
      : 'نجح الاستيراد في قاعدة اختبار معزولة. لم تُستبدل بيانات الخادم.'
    await logActivity({ ...actor, description: message, status: 'success', metadata: proof })
    return NextResponse.json({ success: true, applied: false, verified: true, message, ...proof },
      { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const { status, message } = uploadFailure(error)
    await logActivity({ ...actor, description: message, status: 'error' })
    return NextResponse.json({ success: false, verified: false, applied: false, error: message },
      { status, headers: { 'Cache-Control': 'private, no-store' } })
  } finally {
    lease.release?.()
  }
}
