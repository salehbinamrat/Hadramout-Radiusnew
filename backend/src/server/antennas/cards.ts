import { subscriptionPanel } from './subscriptions.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import type { Access } from './service.ts'
import { storedConfig, credentials, ensure, id, scopeFilter, Denied, pin } from './policy.ts'
import { independentNetwork as network, managementPanel } from './management.ts'
import { audit, bind, guard, json, type Db } from './store.ts'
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
export async function cards(db: Db, a: Access) {
  ensure(a.grants.includes('view'))
  const [alerts, rows, h, management] = await Promise.all([
    subscriptionPanel(db, a.scope, [{ id: network }]),
    db.antennaNode.findMany({
      where: { ...scopeFilter(a.scope), state: { not: 'ARCHIVED' } },
      select: {
        id: true,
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
    managementPanel(db, a, [{ id: network }]),
  ])
  const now = Date.now()
  const heartbeat = h ? Date.parse(h.value ?? '') : 0
  const online = heartbeat <= now && now - heartbeat < 45000
  return {
    alerts,
    serverTime: now,
    online,
    management,
    global: a.scope.isGlobal,
    grants: a.grants,
    items: rows.map((n) => {
      const c = storedConfig.parse(n.config)
      const m = (n.latest ?? {}) as Last
      const s = n.rebootSchedule
      const at = (m as Last & { checkedAt?: number }).checkedAt ?? m.collectedAt
      const fresh = online && at && at <= now && now - at < Math.max(c.reach * 3000, 95000)
      const outage = n.events[0]
      const status = s?.lastRebootStatus
      const state =
        status === 'SENT' || status === 'CLAIMED'
          ? 'REBOOTING'
          : !fresh
            ? 'UNKNOWN'
            : n.state === 'UNREACHABLE'
              ? 'OFFLINE'
              : m.reach === true || ((m.ssh || (m.snmpFallback && m.snmp)) && m.collectedAt && m.collectedAt <= now && now - m.collectedAt <= c.poll * 1500)
                ? 'ONLINE'
                : 'UNKNOWN'
      return {
        id: n.id,
        name: n.name,
        address: n.address,
        area: c.areaLabel ?? c.site,
        port: c.port,
        revision: n.revision,
        state,
        lastSeen: n.lastSeen,
        at,
        pending: !!n.request,
        issue: m.issue,
        managed: !!n.mac && m.issue !== 'AUTH' && !c.pingOnly && n.state !== 'BLOCKED',
        ...(fresh && state === 'ONLINE' ? evidence(m, now, c.poll * 1500) : {}),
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
})
export async function enroll(db: Db, a: Access, data: unknown) {
  const v = input.parse(data)
  ensure(a.grants.includes(v.id ? 'update' : 'create') && a.grants.includes('monitor'))
  const old = v.id
    ? await db.antennaNode.findFirst({
        where: { id: v.id, ...scopeFilter(a.scope), state: { not: 'ARCHIVED' } },
      })
    : null
  ensure(v.id ? old && old.revision === v.revision : a.scope.isGlobal)
  const nodeId = old?.id ?? randomUUID()
  const path = { routerId: old?.routerId ?? network, areaId: old?.areaId ?? network, address: v.address }
  const auth =
    v.username || v.password ? credentials.parse({ username: v.username, password: v.password }) : null
  const prev = old ? storedConfig.parse(old.config) : null
  const config = storedConfig.parse({
    ...prev,
    site: prev?.site || v.area || v.name,
    areaLabel: v.area,
    port: v.port,
    ping: true,
    pingOnly: !auth && (prev?.pingOnly ?? true),
    reach: 30,
    limits: { ...prev?.limits, down: 3, up: 1 },
  })
  ensure(!old || old.state !== 'BLOCKED' || auth, 'أعد التحقق من الهوية وبيانات الإدارة', 409)
  const moved = !!old && (v.address !== old.address || v.port !== prev?.port)
  ensure(!moved || auth || prev?.pingOnly, 'أدخل بيانات الإدارة مجددًا لتغيير عنوان الجهاز', 400)
  if (auth) ensure(a.grants.includes('manage_credentials'))
  await guard(db, path, config)
  let fingerprint = old?.fingerprint ?? 'icmp-' + nodeId
  let mac = old?.mac ?? null
  if (!old || auth || moved) {
    const reach = await ping(v.address)
    if (auth) {
      const key = await observeKey(v.address, v.port).catch(() => {
        throw new Denied('تعذر قراءة هوية SSH. تحقق من المنفذ ومسار الخادم', 409)
      })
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
      if (key !== fingerprint && v.approval !== key) return { verify: key }
      fingerprint = key
      const result = await ssh(
        { address: v.address, config, credentials: auth, fingerprint },
        false,
        mac,
      ).catch(() => {
        throw new Denied('تعذر التحقق من هوية airOS أو بيانات الدخول', 409)
      })
      mac = result.identity.mac
    } else ensure(reach.ok, 'تعذر التحقق بواسطة Ping. راجع المسار أو استخدم SSH', 409)
  }
  return db.$transaction(async (tx) => {
    await guard(tx, path, config)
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
    await audit(tx, nodeId, a.scope.userId, old ? 'UPDATE' : 'CREATE', { approved: !!auth })
    return { id: nodeId }
  })
}
