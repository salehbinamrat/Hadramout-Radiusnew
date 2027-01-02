import { NextRequest, NextResponse } from 'next/server'
import { delegatedRows } from '@/server/antennas/sites'
import { alive, fault } from '@/server/antennas/health'
import { evidence } from '@/server/antennas/cards'
import { storedConfig } from '@/server/antennas/policy'
import { prisma } from '@/server/db/client'
import { verifyTechnician } from '@/server/auth/technician-auth'
import { buildOperatorScope } from '@/server/auth/tenant-scope'
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

async function resolveTechnicianRouterIds(
  req: NextRequest,
): Promise<
  | { ok: true; areaIds?: string[]; techId: string; techName: string; routerIds: string[] | null }
  | { ok: false; response: NextResponse }
> {
  const tech = await verifyTechnician(req)
  if (!tech) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'انتهت الجلسة. سجّل الدخول مجدداً.' }, { status: 401, headers }),
    }
  }

  if (tech.isAdminUser) {
    const row = await prisma.adminUser.findUnique({
      where: { id: tech.id },
      select: {
        id: true,
        name: true,
        role: true,
        isActive: true,
        areaId: true,
        collectorRouterIds: true,
        area: { select: { isActive: true } },
      },
    })
    if (!row?.isActive || row.role !== 'TECHNICIAN') {
      return {
        ok: false,
        response: NextResponse.json({ error: 'صلاحية صيانة الانتينات غير متاحة.' }, { status: 403, headers }),
      }
    }
    const scope = buildOperatorScope(row)
    if (scope.isDenied || (row.areaId && !row.area?.isActive)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'اطلب ربط حساب الفني بمنطقة عمل أو راوتر نشط.' },
          { status: 403, headers },
        ),
      }
    }
    if (scope.allowedRouterIds?.length) {
      return {
        ok: true,
        areaIds: row.areaId ? [row.areaId] : undefined,
        techId: row.id,
        techName: row.name,
        routerIds: scope.allowedRouterIds,
      }
    }
    if (scope.allowedAreaId) {
      const users = await prisma.pppoeUser.findMany({
        where: { areaId: scope.allowedAreaId, routerId: { not: null } },
        select: { routerId: true },
        distinct: ['routerId'],
      })
      return {
        ok: true,
        areaIds: row.areaId ? [row.areaId] : undefined,
        techId: row.id,
        techName: row.name,
        routerIds: users.map((u) => u.routerId).filter((id): id is string => Boolean(id)),
      }
    }
    return {
      ok: true,
      areaIds: row.areaId ? [row.areaId] : undefined,
      techId: row.id,
      techName: row.name,
      routerIds: null,
    }
  }

  const areas = await prisma.technicianArea.findMany({
    where: { technicianId: tech.id, area: { isActive: true } },
    select: { areaId: true },
  })
  if (!areas.length) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'اطلب ربط حساب الفني بمنطقة عمل نشطة.' },
        { status: 403, headers },
      ),
    }
  }
  const users = await prisma.pppoeUser.findMany({
    where: { areaId: { in: areas.map((a) => a.areaId) }, routerId: { not: null } },
    select: { routerId: true },
    distinct: ['routerId'],
  })
  return {
    ok: true,
    areaIds: areas.map((a) => a.areaId),
    techId: tech.id,
    techName: tech.name,
    routerIds: users.map((u) => u.routerId).filter((id): id is string => Boolean(id)),
  }
}

export async function GET(request: NextRequest) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.moderate)
    if (limited) return NextResponse.json({ error: 'تجاوز حد الطلبات' }, { status: 429, headers })
    const auth = await resolveTechnicianRouterIds(request)
    if (!auth.ok) return auth.response

    if (auth.routerIds !== null && auth.routerIds.length === 0) {
      return NextResponse.json({ items: [] }, { headers })
    }

    const nodes = await prisma.antennaNode.findMany({
      where: {
        state: { not: 'ARCHIVED' },
        routerId: { in: auth.routerIds ?? [] },
        ...(auth.areaIds ? { areaId: { in: auth.areaIds } } : {}),
      },
      select: {
        id: true,
        name: true,
        address: true,
        config: true,
        routerId: true,
        latest: true,
        state: true,
        rebootSchedule: true,
      },
      orderBy: { name: 'asc' },
    })
    const now = Date.now()
    const h = await prisma.appFlag.findUnique({ where: { key: 'antennas.heartbeat' } })
    const online = !!h && alive(Date.parse(h.value ?? ''), now)
    return NextResponse.json(
      {
        serverTime: now,
        online,
        grants: ['view'],
        items: (await delegatedRows(prisma, nodes)).map((n) => {
          const m = (n.latest ?? {}) as Parameters<typeof evidence>[0] & { checkedAt?: number }
          const at = m.checkedAt ?? m.collectedAt
          const fresh = online && at && at <= now && now - at < 95000
          const c = storedConfig.parse(n.config)
          const s = n.rebootSchedule
          return {
            id: n.id,
            name: n.name,
            address: n.address,
            area: c.areaLabel ?? c.site,
            at,
            next: s?.rule && s.enabled ? s.nextRebootAt : null,
            detail: fault(m.issue),
            state:
              n.state === 'BLOCKED'
                ? 'BLOCKED'
                : !fresh
                  ? 'UNKNOWN'
                  : n.state === 'UNREACHABLE'
                    ? 'OFFLINE'
                    : m.issue
                      ? 'DEGRADED'
                      : m.reach ||
                          (m.ssh &&
                            m.collectedAt &&
                            m.collectedAt <= now &&
                            now - m.collectedAt <= c.poll * 1500)
                        ? 'ONLINE'
                        : 'UNKNOWN',
            ...(fresh && n.state !== 'BLOCKED' && n.state !== 'UNREACHABLE' && (!m.issue || m.snmpFallback)
              ? evidence(m, now, c.poll * 1500)
              : {}),
          }
        }),
      },
      { headers },
    )
  } catch {
    return NextResponse.json({ error: 'تعذر عرض الأجهزة' }, { status: 503, headers })
  }
}
