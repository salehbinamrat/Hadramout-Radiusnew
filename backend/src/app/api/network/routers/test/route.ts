import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { probeRouterApi } from '@/server/services/router-settings'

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

    if (!ipAddress || !SAFE_HOST_RE.test(ipAddress) || !username || username.length > 191 || !password.trim() || password.length > 191) {
      return NextResponse.json(
        { error: 'عنوان الراوتر واسم المستخدم وكلمة المرور مطلوبة وبصيغة صالحة.' },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }
    if (!Number.isInteger(primaryPort) || primaryPort < 1 || primaryPort > 65535) {
      return NextResponse.json(
        { error: 'منفذ API غير صالح (1-65535).' },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }

    const result = await probeRouterApi({ipAddress, username, password, port: primaryPort})
    return NextResponse.json(result, { headers: NO_STORE_HEADERS })
  } catch {
    logError('Router connection test failed')
    return NextResponse.json({ success: false, message: 'تعذّر اختبار اتصال الراوتر.' },
      { status: 500, headers: NO_STORE_HEADERS })
  }
}
