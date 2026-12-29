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
    if (!write && req.nextUrl.searchParams.has("cards")) return reply({success:true,...await cards(prisma,access)})
    if (!write)
      return reply({ success: true, ...(await readPanel(prisma, access, req.nextUrl.searchParams)) })
    ensure(
      (req.headers.get('sec-fetch-site') === 'same-origin' ||
          (!req.headers.has('origin') && !req.headers.has('sec-fetch-site') && req.headers.get('x-hadramout-client')==='admin-app')) &&
        req.headers.get('content-type')?.split(';')[0] === 'application/json',
    )
    const size = Number(req.headers.get('content-length'))
    ensure(size > 0 && size <= 32768, 'حجم طلب غير مقبول', 413)
    const input = await req.json().catch(() => null)
    ensure(typeof input?.action === 'string', 'طلب غير صالح', 400)
    if (input.action==='enroll') return reply({success:true,...await enroll(prisma,access,input.data)})
    if (input.action==='timer') return reply({success:true,...await timerAction(prisma,access,input.data)})
    return reply({ success: true, ...(await execute(prisma, access, input.action, input.data)) })
  } catch (e) {
    if (e instanceof Denied || e instanceof InterfaceInspectionUnavailable) return reply({ error: e.message }, e.status)
    if (e instanceof ZodError) return reply({ error: 'راجع العنوان والحقول المطلوبة' }, 400)
    if ((e as { code?: string })?.code === 'P2002')
      return reply({ error: 'هوية أو عنوان مسجّل ضمن الشبكة' }, 409)
    return reply({ error: 'تعذر إتمام العملية بأمان' }, 503)
  }
}
export const GET = handle
export const POST = handle
