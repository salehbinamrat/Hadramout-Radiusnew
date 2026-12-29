import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { MikroTikConnection } from '@/server/services/mikrotik/client'

const SAFE_HOST_RE = /^[a-zA-Z0-9._:-]{1,253}$/
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

// POST - Test router connection
export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('routers.manage'))
  if (!authCheck.authorized) return authCheck.response

  const limited = await rateLimit(request, RateLimitPresets.strict)
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  try {
    const body = await request.json().catch(() => null)
    const ipAddress = typeof body?.ipAddress === 'string' ? body.ipAddress.trim() : ''
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const password = typeof body?.password === 'string' ? body.password : ''
    const primaryPort = Number(body?.port ?? 8728)

    if (!ipAddress || !SAFE_HOST_RE.test(ipAddress) || !username || !password) {
      return NextResponse.json(
        { error: 'عنوان الخادم واسم المستخدم وكلمة المرور مطلوبة وبصيغة صالحة.' },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }
    if (!Number.isInteger(primaryPort) || primaryPort < 1 || primaryPort > 65535) {
      return NextResponse.json(
        { error: 'منفذ API غير صالح (1-65535).' },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }

    // Test with the same transport and certificate checks as saved settings.
    const mtik = new MikroTikConnection({
      host: ipAddress,
      username,
      password,
      port: primaryPort,
      timeout: 8000,
      tls: primaryPort===8729,
      tlsAllowSelfSigned: false,
    })
    const result = await mtik.testConnection()

    if (result.success) {
      return NextResponse.json({ ...result, usedPort: primaryPort }, { headers: NO_STORE_HEADERS })
    }

    // Failed — return error with diagnosis
    const primaryError = result.message || ''
    return NextResponse.json({
      success: false,
      message: `Port ${primaryPort}: ${primaryError}`,
      diagnosis: primaryError.includes('timed out') || primaryError.includes('firewall')
        ? 'firewall_block'
        : primaryError.includes('ECONNREFUSED')
        ? 'port_refused'
        : primaryError.includes('wrong password') || primaryError.includes('cannot log in')
        ? 'auth_failed'
        : 'unknown',
    }, { headers: NO_STORE_HEADERS })

  } catch (error: unknown) {
    logError('Test router connection error:', error)
    return NextResponse.json({
      success: false,
      message: getErrorMessage(error) || 'Connection test failed',
    }, { headers: NO_STORE_HEADERS })
  }
}
