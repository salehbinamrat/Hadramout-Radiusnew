import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/server/db/client'
import { requireAnyPermission } from '@/server/middleware/api-auth'
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit'
import { timingSafeSecretEqual } from '@/server/validation/request-validator'
import { parseBody } from '@/lib/parse-body'
import { logError } from '@/server/logger'

const validateVoucherSchema = z.object({
  code: z.string().trim().min(1).max(128).optional(),
  validateAll: z.boolean().optional(),
})

/**
 * POST /api/hotspot/vouchers/validate
 * Validate voucher expiry (single code or bulk expiry sweep).
 * Protected by either internal x-cron-key OR authenticated admin permission.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.moderate)
  if (limited) {
    return NextResponse.json(
      { success: false, error: 'Too many requests. Please try again later.' },
      { status: 429 }
    )
  }

  const cronKey = request.headers.get('x-cron-key')
  const isInternalCron = timingSafeSecretEqual(cronKey, process.env.CRON_API_KEY)
  if (!isInternalCron) {
    const authCheck = await requireAnyPermission(['vouchers.view', 'vouchers.generate', 'hotspot.manage'])
    if (!authCheck.authorized) return authCheck.response
  }

  const parsed = await parseBody(request, validateVoucherSchema)
  if (parsed.error) return parsed.error
  const { code, validateAll } = parsed.data

  try {
    if (validateAll) {
      const now = new Date()
      const expired = await prisma.hotspotVoucher.updateMany({
        where: {
          status: 'ACTIVE',
          expiresAt: { lt: now },
        },
        data: { status: 'EXPIRED' },
      })

      return NextResponse.json({
        success: true,
        expired_count: expired.count,
      })
    }

    if (!code) {
      return NextResponse.json({
        success: false,
        error: 'Code is required',
      }, { status: 400 })
    }

    const voucher = await prisma.hotspotVoucher.findUnique({
      where: { code },
      include: { profile: true },
    })

    if (!voucher) {
      return NextResponse.json({
        success: false,
        error: 'Voucher not found',
      }, { status: 404 })
    }

    const now = new Date()
    if (voucher.pausedAt) {
      return NextResponse.json({ success: true, is_valid: false, paused: true })
    }
    if (voucher.expiresAt && now > voucher.expiresAt && voucher.status === 'ACTIVE') {
      await prisma.hotspotVoucher.updateMany({
        where: { id: voucher.id, updatedAt: voucher.updatedAt, pausedAt: null },
        data: { status: 'EXPIRED' },
      })
      voucher.status = 'EXPIRED'
    }

    const isValid = voucher.status === 'ACTIVE' || voucher.status === 'WAITING'

    return NextResponse.json({
      success: true,
      is_valid: isValid,
      voucher,
    })
  } catch (error: unknown) {
    logError('Validate voucher error', { error })
    return NextResponse.json({
      success: false,
      error: 'Failed to validate voucher',
    }, { status: 500 })
  }
}
