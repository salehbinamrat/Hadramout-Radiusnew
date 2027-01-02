import { NextResponse, type NextRequest } from 'next/server'
import { ZodError } from 'zod'
import { prisma } from '@/server/db/client'
import { requirePermission } from '@/server/middleware/api-auth'
import { antennaRateLimit } from '@/server/middleware/rate-limit'
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope'
import { getUserPermissions } from '@/server/auth/permissions'
import { enabled, Denied, ensure, grants, InterfaceInspectionUnavailable } from '@/server/antennas/policy'
import { cards, enroll } from '@/server/antennas/cards'
import { timerAction } from '@/server/antennas/timers'
import { execute, readPanel } from '@/server/antennas/service'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
async function boundedInput(req: NextRequest) {
  const declared = req.headers.get('content-length')
  const limit = 32768
  ensure(
    declared === null || (/^\d+$/.test(declared) && Number(declared) <= limit),
    'حجم الطلب المعلن غير مقبول',
    413,
  )
  const reader = req.body?.getReader()
  ensure(reader, 'نص الطلب مفقود', 400)
  const buffer = new Uint8Array(limit)
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.byteLength > limit - size) {
        await reader.cancel().catch(() => {})
        throw new Denied('تجاوز حجم الطلب 32 كيلوبايت', 413)
      }
      buffer.set(value, size)
      size += value.byteLength
    }
    ensure(declared === null || size === Number(declared), 'طول الطلب لا يطابق البيانات المرسلة', 400)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)))
  } catch (error) {
    if (error instanceof Denied) throw error
    throw new Denied('بيانات الطلب غير مكتملة أو غير صالحة', 400)
  } finally {
    reader.releaseLock()
  }
}
async function handle(req: NextRequest) {
  if (!enabled()) return reply({ error: 'الوحدة غير مفعلة' }, 404)
  try {
    const auth = await requirePermission('antennas.view')
    if (!auth.authorized) return auth.response
    const write = req.method === 'POST'
    if (await antennaRateLimit(auth.userId, write)) return reply({ error: 'تجاوز حد الطلبات' }, 429)
    const scope = await resolveSessionOperatorScope(auth.session)
    ensure(scope.userId === auth.userId && !scope.isDenied)
    const permissions = await getUserPermissions(scope.userId)
    const access = { scope, grants: grants.filter((key) => permissions.includes('antennas.' + key)) }
    if (!write && req.nextUrl.searchParams.has('cards'))
      return reply({ success: true, ...(await cards(prisma, access, true)) })
    if (!write)
      return reply({ success: true, ...(await readPanel(prisma, access, req.nextUrl.searchParams)) })
    ensure(
      (req.headers.get('sec-fetch-site') === 'same-origin' ||
        (!req.headers.has('origin') &&
          !req.headers.has('sec-fetch-site') &&
          req.headers.get('x-hadramout-client') === 'admin-app')) &&
        req.headers.get('content-type')?.split(';')[0] === 'application/json',
      'تعذّر إثبات مصدر الطلب. افتح اللوحة من عنوان HTTPS موثوق على نفس الخادم.',
      403,
    )
    const input = await boundedInput(req)
    ensure(typeof input?.action === 'string', 'طلب غير صالح', 400)
    if (input.action === 'enroll') {
      const renew = async () => {
        const current = await requirePermission('antennas.view')
        ensure(current.authorized && current.userId === auth.userId)
        const live = await resolveSessionOperatorScope(current.session)
        const rights = await getUserPermissions(auth.userId)
        ensure(
          !live.isDenied &&
            live.userId === scope.userId &&
            live.isGlobal === scope.isGlobal &&
            live.allowedAreaId === scope.allowedAreaId &&
            live.role === scope.role &&
            scope.allowedRouterIds?.every((k) => live.allowedRouterIds?.includes(k)) !== false &&
            access.grants.every((k) => rights.includes('antennas.' + k)),
          'تغيّرت الصلاحيات أثناء الفحص',
          403,
        )
      }
      return reply({ success: true, ...(await enroll(prisma, access, input.data, renew)) })
    }
    if (input.action === 'timer')
      return reply({ success: true, ...(await timerAction(prisma, access, input.data)) })
    return reply({ success: true, ...(await execute(prisma, access, input.action, input.data)) })
  } catch (e) {
    if (e instanceof Denied || e instanceof InterfaceInspectionUnavailable)
      return reply({ error: e.message }, e.status)
    if (e instanceof ZodError) return reply({ error: 'راجع العنوان والحقول المطلوبة' }, 400)
    if ((e as { code?: string })?.code === 'P2034')
      return reply({ error: 'تزامن تعديل آخر. حدّث القائمة وراجع إسناد الجهاز.' }, 409)
    if ((e as { code?: string })?.code === 'P2002')
      return reply({ error: 'هوية أو عنوان مسجّل ضمن الشبكة' }, 409)
    return reply({ error: 'تعذر إتمام العملية بأمان' }, 503)
  }
}
export const GET = handle
export const POST = handle
