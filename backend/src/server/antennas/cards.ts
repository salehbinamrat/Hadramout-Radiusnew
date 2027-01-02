import { alive, fault, failedConnection, managementReady } from './health.ts'
import { delegatedRows, enrollmentSite, siteChoices } from './sites.ts'
import { subscriptionPanel } from './subscriptions.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import type { Access } from './service.ts'
import {
  storedConfig,
  credentials,
  ensure,
  id,
  scopeFilter,
  Denied,
  pin,
  validateCredentials,
} from './policy.ts'
import { independentNetwork as network, managementPanel } from './management.ts'
import { audit, bind, guard, json, keys, type Db } from './store.ts'
import { observeKey, ping, ssh } from './transport.ts'
import type { Last } from './worker.ts'

export function evidence(last: Last, now: number, age: number) {
  if (!last.collectedAt || last.collectedAt > now || now - last.collectedAt > age) return {}
  if (!last.ssh) {
    if (!last.snmpFallback || !last.snmp) return {}
    const v = last.snmpSignal
    return { uptime: last.uptime, signal: typeof v === 'number' && v < 0 && v >= -130 ? v : null }
  }
  const station = last.mode === 'Station'
  const count = last.mode === 'AP' ? last.count : null
  const linked = station ? last.associated : count != null ? count > 0 : null
  const value = station && linked ? (last.signal ?? last.snmpSignal) : null
  return {
    linked,
    signal: typeof value === 'number' && value < 0 && value >= -130 ? value : null,
    uptime: last.uptime,
  }
}
export async function cards(db: Db, a: Access, withSites = false) {
  ensure(a.grants.includes('view'))
  const sites = withSites ? await siteChoices(db, a) : []
  const [alerts, rows, h, management] = await Promise.all([
    subscriptionPanel(db, a.scope, sites),
    db.antennaNode.findMany({
      where: { ...scopeFilter(a.scope), state: { not: 'ARCHIVED' } },
      select: {
        id: true,
        routerId: true,
        fingerprint: true,
        identity: true,
        name: true,
        address: true,
        config: true,
        revision: true,
        lastSeen: true,
        updatedAt: true,
        latest: true,
        state: true,
        request: true,
        mac: true,
        rebootSchedule: true,
        events: {
          where: { kind: 'ALERT', code: 'UNREACHABLE' },
          take: 1,
          orderBy: { at: 'desc' },
          select: { at: true, resolved: true },
        },
      },
      orderBy: { name: 'asc' },
    }),
    db.appFlag.findUnique({ where: { key: 'antennas.heartbeat' } }),
    managementPanel(db, a, sites),
  ])
  const now = Date.now()
  const heartbeat = h ? Date.parse(h.value ?? '') : 0
  const online = alive(heartbeat, now)
  return {
    alerts,
    sites,
    heartbeat: heartbeat || null,
    serverTime: now,
    online,
    management,
    global: a.scope.isGlobal,
    grants: a.grants,
    items: (a.scope.isGlobal ? rows : await delegatedRows(db, rows)).map((n) => {
      const c = storedConfig.parse(n.config)
      const m = (n.latest ?? {}) as Last
      const s = n.rebootSchedule
      const at = (m as Last & { checkedAt?: number }).checkedAt ?? m.collectedAt
      const fresh = online && at && at <= now && now - at < Math.max(c.reach * 3000, 95000)
      const outage = n.events[0]
      const status = s?.lastRebootStatus
      const remote = n.identity as { model?: string; firmware?: string; build?: string } | null
      const managed = online && !!fresh && managementReady(n, c, m, now)
      const state =
        n.state === 'BLOCKED'
          ? 'BLOCKED'
          : status === 'SENT' || status === 'CLAIMED'
            ? 'REBOOTING'
            : !fresh
              ? 'UNKNOWN'
              : n.state === 'UNREACHABLE'
                ? 'OFFLINE'
                : m.issue || (!c.pingOnly && !managed)
                  ? 'DEGRADED'
                  : m.reach === true ||
                      ((m.ssh || (m.snmpFallback && m.snmp)) &&
                        m.collectedAt &&
                        m.collectedAt <= now &&
                        now - m.collectedAt <= c.poll * 1500)
                    ? 'ONLINE'
                    : 'UNKNOWN'
      return {
        id: n.id,
        name: n.name,
        routerId: n.routerId,
        link: c.link,
        assignable: a.scope.isGlobal && n.routerId === network && !c.routeStamp,
        model: remote?.model,
        firmware: remote?.firmware,
        build: remote?.build,
        fingerprint:
          a.grants.includes('manage_credentials') && pin.safeParse(n.fingerprint).success
            ? n.fingerprint
            : undefined,
        pingOnly: !!c.pingOnly,
        ping: fresh ? m.reach : null,
        mode: managed ? m.mode : undefined,
        stations:
          managed && m.mode === 'AP' && a.grants.includes('view_stations')
            ? m.stations?.map(({ mac, signal }) => ({ mac, signal }))
            : undefined,
        detail:
          fault(m.issue) ??
          (!online
            ? 'لا توجد نبضة حديثة للعامل.'
            : !fresh
              ? 'لا يوجد فحص حديث.'
              : c.pingOnly
                ? 'مراقبة وصول فقط دون قراءة الراديو.'
                : !managed
                  ? 'يلزم فحص إدارة حديث.'
                  : m.mode === 'AP'
                    ? 'الإشارة لكل محطة على حدة.'
                    : m.mode !== 'Station' || m.associated == null
                      ? 'لم تثبت حالة الارتباط.'
                      : !m.associated
                        ? 'المحطة غير مرتبطة.'
                        : m.signal == null && m.snmpSignal == null
                          ? 'القراءة لا تحتوي على إشارة.'
                          : undefined),
        address: n.address,
        area: c.areaLabel ?? c.site,
        port: c.port,
        revision: n.revision,
        state,
        lastSeen: n.lastSeen,
        at,
        pending: !!n.request,
        issue: m.issue,
        managed,
        ...(fresh && (managed || (state === 'DEGRADED' && m.snmpFallback))
          ? evidence(m, now, c.poll * 1500)
          : {}),
        outage,
        version: s?.updatedAt ?? null,
        rule: s?.rule,
        next: s?.rule && s.enabled ? s.nextRebootAt : null,
        count: s?.confirmedCount ?? 0,
        confirmed: s?.confirmedAt,
        status,
        legacy: !!s?.enabled && !s.rule,
      }
    }),
  }
}
const input = z.strictObject({
  id: id.optional(),
  revision: z.number().int().optional(),
  name: z.string().trim().min(1).max(100),
  address: z.ipv4(),
  area: z.string().trim().max(100).default(''),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().optional(),
  password: z.string().optional(),
  approval: pin.optional(),
  siteId: id.optional(),
  siteStamp: id.optional(),
  link: z.enum(['unknown', 'PtP', 'PtMP']).optional(),
  assign: z.boolean().optional(),
})
export async function enroll(db: Db, a: Access, data: unknown, renew?: () => Promise<void>) {
  const v = input.parse(data)
  ensure(a.grants.includes(v.id ? 'update' : 'create') && a.grants.includes('monitor'))
  const old = v.id
    ? await db.antennaNode.findFirst({
        where: { id: v.id, ...scopeFilter(a.scope), state: { not: 'ARCHIVED' } },
      })
    : null
  ensure(v.id ? old && old.revision === v.revision : a.scope.isGlobal)
  const nodeId = old?.id ?? randomUUID()
  const assign = !old || !!v.assign
  if (assign) {
    ensure(a.scope.isGlobal && a.scope.role === 'SUPER_ADMIN')
    ensure(v.siteId && v.siteStamp, 'اختر موقع الإدارة قبل تسجيل الجهاز. حدّث العميل إذا غاب الاختيار.', 400)
    ensure(
      !old ||
        (old.routerId === network &&
          !storedConfig.parse(old.config).routeStamp &&
          old.address === v.address &&
          !old.request &&
          !old.lease),
      'لا يمكن نقل هذا الجهاز مباشرة. راجع سجله وموقعه.',
      409,
    )
  } else ensure(!v.siteId && !v.siteStamp, 'يتطلب تغيير الموقع إسنادًا صريحًا.', 409)
  const site = assign ? await enrollmentSite(db, v.siteId!, v.siteStamp!) : null
  const path = {
    routerId: site?.routerId ?? old!.routerId,
    areaId: site?.areaId ?? old!.areaId,
    address: v.address,
  }
  const auth =
    v.username || v.password ? credentials.parse({ username: v.username, password: v.password }) : null
  const prev = old ? storedConfig.parse(old.config) : null
  const config = storedConfig.parse({
    ...prev,
    routeStamp: site ? v.siteStamp : prev?.routeStamp,
    link: v.link ?? prev?.link,
    site: prev?.site || v.area || v.name,
    areaLabel: v.area,
    port: v.port,
    ping: true,
    pingOnly: !auth && (prev?.pingOnly ?? true),
    reach: 30,
    limits: { ...prev?.limits, down: 3, up: 1 },
  })
  ensure(
    !old || old.state !== 'BLOCKED' || auth || (old.latest as Last | null)?.issue === 'POLICY',
    'أعد التحقق من الهوية وبيانات الإدارة',
    409,
  )
  const moved = !!old && (assign || v.address !== old.address || v.port !== prev?.port)
  ensure(!moved || auth || prev?.pingOnly, 'أدخل بيانات الإدارة مجددًا لتغيير عنوان الجهاز', 400)
  if (auth) {
    ensure(a.grants.includes('manage_credentials'))
    // Quick edit replaces the SSH credential only. Do not discard or send the
    // old private key, or lose independent SNMP credentials in the vault.
    if (old && config.snmp !== 'off') {
      const { snmpUser, auth: snmpAuth, privacy, community } = keys(old)
      Object.assign(auth, { snmpUser, auth: snmpAuth, privacy, community })
    }
    validateCredentials(config, auth)
  }
  if (assign && old) {
    const prior = await db.managementResource.findUnique({
      where: { kind_resourceId: { kind: 'antenna', resourceId: old.id } },
    })
    ensure(
      !prior ||
        (prior.routerId === path.routerId &&
          prior.organizationId === site?.organizationId &&
          prior.proof === old.fingerprint + '@' + old.createdAt.toISOString()),
      'يوجد تعارض مع إسناد سابق. راجع المالك قبل الفحص.',
      409,
    )
  }
  const source = await guard(db, { id: nodeId, ...path }, config)
  let fingerprint = old?.fingerprint ?? 'icmp-' + nodeId
  let mac = old?.mac ?? null
  if (!old || auth || moved) {
    const reach = await ping(v.address, source)
    if (auth) {
      const key = await observeKey(v.address, v.port, source).catch(failedConnection)
      await renew?.()
      const changed = !!old && !prev?.pingOnly && key !== old.fingerprint
      if (changed && !moved && old?.state !== 'BLOCKED') {
        await db.$transaction(async (tx) => {
          const blocked = await tx.antennaNode.updateMany({
            where: { id: nodeId, revision: v.revision, state: { not: 'BLOCKED' } },
            data: { state: 'BLOCKED', revision: { increment: 1 }, latest: { issue: 'FINGERPRINT' } },
          })
          if (blocked.count)
            await tx.antennaEvent.create({
              data: { nodeId, kind: 'CHANGE', code: 'FINGERPRINT', context: { due: 0 } },
            })
        })
        throw new Denied(
          'تغيرت هوية SSH. أوقفت الإدارة. حدّث البطاقة ثم أعد التحقق من الهوية عبر قناة موثوقة.',
          409,
        )
      }
      if ((key !== fingerprint || old?.state === 'BLOCKED' || moved) && v.approval !== key)
        return { verify: key, changed: changed || old?.state === 'BLOCKED' }
      ensure(source === (await guard(db, { id: nodeId, ...path }, config)))
      fingerprint = key
      const result = await ssh(
        { address: v.address, source, config, credentials: auth, fingerprint },
        false,
        mac,
      ).catch(failedConnection)
      mac = result.identity.mac
    } else ensure(reach.ok, 'تعذر التحقق بواسطة Ping. راجع المسار أو استخدم SSH', 409)
  }
  return db.$transaction(async (tx) => {
    await renew?.()
    ensure(source === (await guard(tx, { id: nodeId, ...path }, config)))
    if (site) await enrollmentSite(tx, site.routerId, v.siteStamp!)
    const values = {
      ...path,
      fingerprint,
      name: v.name,
      mac,
      config: json(config),
      state: 'PENDING',
      request: 'probe',
      requestedBy: a.scope.userId,
      nextCheck: new Date(),
    }
    const vault = auth ? bind(nodeId, auth) : ''
    if (old) {
      const changed = await tx.antennaNode.updateMany({
        where: { id: nodeId, revision: v.revision, state: { not: 'ARCHIVED' }, lease: null },
        data: {
          ...values,
          ...(auth ? { vault } : {}),
          revision: { increment: 1 },
          ...(moved || auth ? { latest: Prisma.DbNull, counters: Prisma.DbNull, lastSeen: null } : {}),
        },
      })
      ensure(changed.count, 'انتظر اكتمال الفحص وحدّث البطاقة', 409)
      if (moved || auth)
        await tx.antennaRebootSchedule.updateMany({
          where: { nodeId },
          data: { enabled: false, nextRebootAt: null },
        })
    } else await tx.antennaNode.create({ data: { id: nodeId, ...values, vault } })
    if (site?.organizationId || (assign && old) || (old && fingerprint !== old.fingerprint)) {
      const binding = await tx.managementResource.findUnique({
        where: { kind_resourceId: { kind: 'antenna', resourceId: nodeId } },
      })
      const createdAt =
        old?.createdAt ??
        (await tx.antennaNode.findUniqueOrThrow({ where: { id: nodeId }, select: { createdAt: true } }))
          .createdAt
      const proof = fingerprint + '@' + createdAt.toISOString()
      if (binding) {
        ensure(
          old &&
            binding.routerId === path.routerId &&
            (!site || binding.organizationId === site.organizationId) &&
            binding.proof === old.fingerprint + '@' + old.createdAt.toISOString(),
          'تغير إسناد الجهاز. راجع سجل المالك.',
          409,
        )
        const updated = await tx.managementResource.updateMany({
          where: { kind: 'antenna', resourceId: nodeId, proof: binding.proof },
          data: { proof },
        })
        ensure(updated.count === 1)
      } else if (site?.organizationId)
        await tx.managementResource.create({
          data: {
            kind: 'antenna',
            resourceId: nodeId,
            organizationId: site.organizationId,
            routerId: path.routerId,
            proof,
          },
        })
    }
    await audit(tx, nodeId, a.scope.userId, old ? 'UPDATE' : 'CREATE', {
      approved: !!auth,
      routerId: path.routerId,
      organizationId: site?.organizationId,
      reassigned: !!old && assign,
    })
    return { id: nodeId }
  }, { isolationLevel: 'Serializable' })
}
