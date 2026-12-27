import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access'
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit'
import { MikroTikConnection } from '@/server/services/mikrotik/client'
import { logger } from '@/server/logger'
import { getErrorMessage } from '@/lib/error-utils'

const SAFE_HOST_RE = /^[a-zA-Z0-9._:-]{1,253}$/

// POST - Test MikroTik connection
export async function POST(request: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  const limited = await rateLimit(request, RateLimitPresets.strict)
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  try {
    const body = await request.json().catch(() => null)
    const host = typeof body?.host === 'string' ? body.host.trim() : ''
    const username = typeof body?.username === 'string' ? body.username.trim() : ''
    const password = typeof body?.password === 'string' ? body.password : ''
    const parsedPort = Number(body?.apiPort ?? 8728)

    if (!host || !SAFE_HOST_RE.test(host) || !username || username.length > 128) {
      return NextResponse.json(
        { success: false, message: 'بيانات الخادم أو اسم المستخدم غير صالحة.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      )
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return NextResponse.json(
        { success: false, message: 'منفذ API غير صالح (1-65535).' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      )
    }

    const mtik = new MikroTikConnection({
      host,
      username,
      password,
      port: parsedPort,
      timeout: 15000,
    })

    const result = await mtik.testConnection()
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logger.warn({ err: getErrorMessage(error) }, 'vpn-server test connection failed')
    return NextResponse.json(
      { success: false, message: 'تعذّر الاتصال بخادم MikroTik. تحقق من العنوان والمنفذ وبيانات الدخول.' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }
}
