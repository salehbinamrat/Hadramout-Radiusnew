import { CronExpressionParser } from 'cron-parser'
import { NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { getAllScheduleConfigs, CRON_JOB_MAP } from '@/server/cron/jobs'
import { prisma } from '@/server/db/client'
import { safeErrorResponse } from '@/lib/api-response'
import { logActivity } from '@/server/services/activity-log.service'

// Heavy jobs must not be scheduled more frequently than every 15 minutes to prevent self-DoS
const HEAVY_CRON_JOBS = new Set([
  'telegram_backup',
  'backup_restore_drill',
  'radacct_retention',
  'invoice_generate',
  'invoice_reminder',
  'invoice_auto_cancel',
])

export async function GET() {
  const authCheck = await requirePermission('settings.cron', 'global')
  if (!authCheck.authorized) return authCheck.response

  try {
    const schedules = await getAllScheduleConfigs()
    return NextResponse.json({ success: true, schedules })
  } catch (error: unknown) {
    return safeErrorResponse(error)
  }
}

export async function PUT(request: Request) {
  const authCheck = await requirePermission('settings.cron', 'global')
  if (!authCheck.authorized) return authCheck.response

  try {
    const body = await request.json()
    const { jobType, schedule, enabled } = body

    if (typeof jobType !== 'string' || typeof schedule !== 'string' || (enabled !== undefined && typeof enabled !== 'boolean')) {
      return NextResponse.json({ error: 'jobType and schedule required' }, { status: 400 })
    }

    const def = CRON_JOB_MAP.get(jobType)
    if (!def) {
      return NextResponse.json({ error: `Unknown job type: ${jobType}` }, { status: 400 })
    }

    // Validate cron expression (basic check)
    const parts = schedule.trim().split(/\s+/)
    if (parts.length !== 5) {
      return NextResponse.json({ error: 'Invalid cron expression — must have 5 fields' }, { status: 400 })
    }

    try {
      const expr = CronExpressionParser.parse(schedule.trim(), { tz: 'UTC' })
      const firstRun = expr.next().toDate().getTime()
      const secondRun = expr.next().toDate().getTime()
      if (HEAVY_CRON_JOBS.has(jobType) && secondRun - firstRun < 15 * 60 * 1000) {
        return NextResponse.json(
          { error: 'هذه المهمة ثقيلة على قاعدة البيانات؛ الحد الأدنى المسموح به للفاصل الزمني هو 15 دقيقة.' },
          { status: 400 },
        )
      }
    } catch {
      return NextResponse.json({ error: 'جدول التشغيل غير صالح.' }, { status: 400 })
    }

    await prisma.cronScheduleConfig.upsert({
      where: { jobType },
      create: {
        jobType,
        schedule: schedule.trim(),
        enabled: enabled ?? def.defaultEnabled ?? true,
        updatedBy: authCheck.session.user?.email || 'admin',
      },
      update: {
        schedule: schedule.trim(),
        ...(enabled !== undefined && { enabled }),
        updatedBy: authCheck.session.user?.email || 'admin',
      },
    })

    await logActivity({
      userId: authCheck.userId,
      username: authCheck.session.user?.email || 'admin',
      userRole: (authCheck.session.user as { role?: string })?.role,
      action: 'UPDATE_CRON_SCHEDULE',
      description: `تعديل جدول المهمة ${jobType} إلى (${schedule.trim()})`,
      module: 'settings',
      status: 'success',
    }).catch(() => {})

    return NextResponse.json({
      success: true,
      message: `Schedule for ${jobType} updated. Restart cron runner to apply.`,
    })
  } catch (error: unknown) {
    return safeErrorResponse(error)
  }
}

export async function DELETE(request: Request) {
  const authCheck = await requirePermission('settings.cron', 'global')
  if (!authCheck.authorized) return authCheck.response

  try {
    const { searchParams } = new URL(request.url)
    const jobType = searchParams.get('jobType')
    if (!jobType || !CRON_JOB_MAP.has(jobType)) return NextResponse.json({ error: 'jobType required' }, { status: 400 })

    await prisma.cronScheduleConfig.deleteMany({ where: { jobType } })

    await logActivity({
      userId: authCheck.userId,
      username: authCheck.session.user?.email || 'admin',
      userRole: (authCheck.session.user as { role?: string })?.role,
      action: 'RESET_CRON_SCHEDULE',
      description: `إعادة جدول المهمة ${jobType} إلى الإعداد الافتراضي`,
      module: 'settings',
      status: 'success',
    }).catch(() => {})

    return NextResponse.json({
      success: true,
      message: `${jobType} reverted to default schedule. Restart cron runner to apply.`,
    })
  } catch (error: unknown) {
    return safeErrorResponse(error)
  }
}
