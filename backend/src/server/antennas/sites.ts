import { createHash } from 'node:crypto'
import { z } from 'zod'
import { independentNetwork } from './management.ts'
import { verifySourceRoute } from './source-route.ts'
import { ensure, type Settings } from './policy.ts'
import type { Access } from './service.ts'
import type { Tx } from './store.ts'

const routes = z.record(
  z.string(),
  z.strictObject({
    source: z.ipv4(),
    device: z.string().regex(/^[a-zA-Z0-9_.-]{1,15}$/),
  }),
)
// Operator-provisioned source routing only. Never install routes or accept
// an interface, source IP, gateway or a shell command from a client.
function configured(raw = process.env.ANTENNA_SITE_ROUTES) {
  let input: unknown
  try {
    input = JSON.parse(raw ?? '{}')
  } catch {
    input = null
  }
  const config = routes.safeParse(input)
  ensure(config.success, 'تعذر التحقق من مسارات الإدارة على الخادم.', 409)
  return config.data
}
export function assertLegacyRoute(routerId: string) {
  ensure(!Object.hasOwn(configured(), routerId), 'يلزم اعتماد موقع الجهاز من نموذج إدارة الانتينات.', 409)
}
export function routeFor(routerId: string, raw = process.env.ANTENNA_SITE_ROUTES) {
  if (routerId === independentNetwork) return
  const config = configured(raw)
  ensure(Object.hasOwn(config, routerId), 'لم يُثبّت مسار قياس لهذا الموقع على الخادم.', 409)
  const path = config[routerId]
  ensure(
    !Object.entries(config).some(
      ([key, value]) => key !== routerId && (value.source === path.source || value.device === path.device),
    ),
    'مسار الموقع مشترك. يلزم مصدر وواجهة معزولان.',
    409,
  )
  return path
}
export function routeStamp(routerId: string, networkId: string, organizationId: string, assignedAt: Date) {
  return createHash('sha256')
    .update(
      JSON.stringify([routerId, networkId, organizationId, assignedAt.toISOString(), routeFor(routerId)]),
    )
    .digest('hex')
}
export async function sourceFor(db: Tx, row: { address: string; routerId: string }, c: Settings) {
  if (!c.routeStamp || row.routerId === independentNetwork) return
  const member = await db.radiusMember.findUnique({
    where: { routerId: row.routerId },
    select: {
      assignedAt: true,
      networkId: true,
      network: { select: { organization: { select: { id: true, active: true } } } },
    },
  })
  const org = member?.network.organization
  ensure(
    member &&
      org?.active &&
      routeStamp(row.routerId, member.networkId, org.id, member.assignedAt) === c.routeStamp,
    'تغيّر المالك أو مسار الموقع. أوقف الفحص حتى مراجعة الإسناد.',
    409,
  )
  const path = routeFor(row.routerId)!
  // Net-SNMP transport currently has no per-site source binding.
  ensure(c.snmp === 'off', 'مسار SNMP لهذا الموقع غير موثّق.', 409)
  return verifySourceRoute(path, row.address)
}
export async function siteChoices(db: Tx, a: Access) {
  if (!a.scope.isGlobal || a.scope.role !== 'SUPER_ADMIN') return []
  const members = await db.radiusMember.findMany({
    where: { router: { isActive: true }, network: { organization: { active: true } } },
    select: {
      routerId: true,
      assignedAt: true,
      networkId: true,
      router: { select: { name: true } },
      network: { select: { name: true, organization: { select: { id: true, name: true } } } },
    },
    orderBy: { routerId: 'asc' },
  })
  return [
    { id: independentNetwork, name: 'موقع الإدارة المحلي المستقل', stamp: 'local' },
    ...members.map((m) => {
      const org = m.network.organization!
      let stamp: string | null = null
      try {
        stamp = routeStamp(m.routerId, m.networkId, org.id, m.assignedAt)
      } catch {
        /* Unconfigured, not selectable. */
      }
      return { id: m.routerId, name: [org.name, m.network.name, m.router.name].join(' / '), stamp }
    }),
  ]
}
export async function enrollmentSite(db: Tx, routerId: string, stamp: string) {
  if (routerId === independentNetwork) {
    ensure(stamp === 'local')
    return { routerId, areaId: independentNetwork, organizationId: null }
  }
  const member = await db.radiusMember.findUnique({
    where: { routerId },
    select: {
      assignedAt: true,
      networkId: true,
      router: { select: { isActive: true } },
      network: { select: { organization: { select: { id: true, active: true } } } },
    },
  })
  const org = member?.network.organization
  ensure(
    member?.router.isActive &&
      org?.active &&
      stamp === routeStamp(routerId, member.networkId, org.id, member.assignedAt),
    'الموقع غير متاح أو تغيّر إسناده. حدّث الخيارات.',
    409,
  )
  return { routerId, areaId: 'network:' + member.networkId, organizationId: org.id }
}

// Scope by router first. A transferred router ID alone cannot carry a device,
// its samples or an enrollment offer into a new owner's delegated view.
export async function delegatedRows<T extends { routerId: string; config: unknown }>(db: Tx, rows: T[]) {
  const stamp = (row: T) => (row.config as { routeStamp?: unknown } | null)?.routeStamp
  const ids = [...new Set(rows.filter((row) => stamp(row) != null).map((row) => row.routerId))]
  if (!ids.length) return rows
  const active = await db.radiusMember.findMany({
    where: { routerId: { in: ids }, router: { isActive: true }, network: { organization: { active: true } } },
    select: {
      routerId: true,
      assignedAt: true,
      networkId: true,
      network: { select: { organizationId: true } },
    },
  })
  const expected = new Map<string, string>()
  for (const m of active) {
    if (!m.network.organizationId) continue
    try {
      expected.set(m.routerId, routeStamp(m.routerId, m.networkId, m.network.organizationId, m.assignedAt))
    } catch {
      /* Defer scoped access until the configured route is restored. */
    }
  }
  return rows.filter((row) => stamp(row) == null || stamp(row) === expected.get(row.routerId))
}
