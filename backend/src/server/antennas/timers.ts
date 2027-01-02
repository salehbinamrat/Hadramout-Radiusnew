import { z } from 'zod'
import { Prisma, type antennaRebootSchedule, type antennaNode } from '@prisma/client'
import { fromZonedTime, formatInTimeZone } from 'date-fns-tz'
import { ensure, scopeFilter, storedConfig, id, enabled } from './policy.ts'
import { alive, managementReady } from './health.ts'
import { digest, json, audit, guard, withWorkerCredentials, type Db, type Tx } from './store.ts'
import { ssh } from './transport.ts'
import type { Access } from './service.ts'

const minute = 60000
export const timerRule = z.strictObject({
  mode: z.enum(['once', 'minutes', 'hours', 'daily', 'weekly', 'days']),
  date: z.iso.date().optional(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('03:00'),
  every: z.number().int().min(1).max(365).default(1),
  day: z.number().int().min(0).max(6).default(0),
  zone: z
    .string()
    .max(80)
    .default('Asia/Aden')
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone })
        return true
      } catch {
        return false
      }
    }),
})
type Rule = z.output<typeof timerRule>
const recurring = (r: Rule) => ['daily', 'weekly', 'days'].includes(r.mode)
export function nextTime(r: Rule, now: Date, after?: Date): Date | null {
  if (after && !recurring(r)) return null
  if (r.mode === 'minutes' || r.mode === 'hours')
    return new Date(+now + minute * r.every * (r.mode === 'hours' ? 60 : 1))
  const localDay = (d: Date) => Date.parse(formatInTimeZone(d, r.zone, 'yyyy-MM-dd') + 'T00:00Z')
  const day = 86400000
  let start = localDay(now)
  if (r.mode === 'once') {
    ensure(r.date, 'حدّد تاريخ التشغيل', 400)
    start = Date.parse(r.date + 'T00:00Z')
  }
  if (r.mode === 'days' && after) {
    const from = localDay(after)
    start = from + Math.max(1, Math.ceil((start - from) / (day * r.every))) * day * r.every
  }
  for (let i = 0; i < 16; i++) {
    const local = new Date(start + i * day * (r.mode === 'days' ? r.every : 1))
    if (r.mode === 'weekly' && local.getUTCDay() !== r.day) continue
    const wall = local.toISOString().slice(0, 10) + ' ' + r.time
    const at = fromZonedTime(wall, r.zone)
    if (at > now && formatInTimeZone(at, r.zone, 'yyyy-MM-dd HH:mm') === wall) return at
    if (r.mode === 'once') break
  }
  throw Error('INVALID_TIME')
}
const action = z.strictObject({
  id,
  mode: z.enum(['save', 'cancel', 'pause', 'resume', 'now']),
  rule: timerRule.optional(),
  version: z.iso.datetime().nullable(),
})
const busy = ['CLAIMED', 'SENT']
const locked = (tx: Tx, nodeId: string) =>
  tx.$queryRaw`SELECT id FROM antenna_nodes WHERE id=${nodeId} FOR UPDATE`
async function checkEvidence(tx: Tx, node: antennaNode) {
  const heartbeat = await tx.appFlag.findUnique({ where: { key: 'antennas.heartbeat' } })
  const now = Date.now()
  ensure(alive(Date.parse(heartbeat?.value ?? ''), now), 'عامل المراقبة غير جاهز. تحقق من آخر نبضة.', 409)
  const cfg = storedConfig.parse(node.config)
  ensure(
    node.vault && managementReady(node, cfg, (node.latest ?? {}) as import('./worker.ts').Last, now),
    'يلزم فحص SSH حديث وموثّق قبل التحكم.',
    409,
  )
}
function receipt(node: antennaNode, attempt: Date, sent: Date) {
  return (
    'dispatch:' +
    digest(
      JSON.stringify([node.id, node.routerId, node.address, node.mac, node.fingerprint, +attempt, +sent]),
    )
  )
}
export async function timerAction(db: Db, a: Access, input: unknown) {
  const v = action.parse(input)
  const actor = a.scope.userId
  ensure(a.grants.includes(v.mode === 'now' ? 'reboot' : 'schedule'))
  if (v.mode === 'now') {
    const node = await db.antennaNode.findFirst({
      where: { ...scopeFilter(a.scope), id: v.id, state: { not: 'ARCHIVED' } },
    })
    ensure(node)
    await checkEvidence(db, node)
    return { result: await attempt(db, node, actor, null, v.version) }
  }
  await db.$transaction(async (tx) => {
    await locked(tx, v.id)
    const node = await tx.antennaNode.findFirst({
      where: { ...scopeFilter(a.scope), id: v.id, state: { not: 'ARCHIVED' } },
      include: { rebootSchedule: true },
    })
    ensure(node)
    const old = node.rebootSchedule
    ensure(
      (old?.updatedAt.toISOString() ?? null) === v.version && !busy.includes(old?.lastRebootStatus ?? ''),
      'تغير المؤقت أو توجد عملية جارية',
      409,
    )
    const active = ['save', 'resume'].includes(v.mode)
    if (active) await checkEvidence(tx, node)
    const rule = v.mode === 'cancel' ? null : v.mode === 'save' ? v.rule : timerRule.parse(old?.rule)
    ensure(rule || !active, 'حدّد الموعد', 400)
    let next: Date | null = null
    try {
      if (active && rule) next = nextTime(rule, new Date())
    } catch {
      ensure(false, 'اختر موعداً مستقبلياً صالحاً', 400)
    }
    const data = {
      enabled: active,
      watchdogEnabled: false,
      nextRebootAt: next,
      createdBy: actor,
      rule: rule ? json(rule) : Prisma.DbNull,
      deviceOs: 'airos',
    }
    await tx.antennaRebootSchedule.upsert({
      where: { nodeId: v.id },
      create: { nodeId: v.id, ...data },
      update: data,
    })
    await audit(tx, v.id, actor, 'TIMER_' + v.mode.toUpperCase(), { next })
  })
  return { result: 'SAVED' }
}

async function authorized(db: Db, node: antennaNode, actor: string, scheduled: boolean) {
  if (!enabled() || !actor) return false
  const { getUserPermissions } = await import('../auth/permissions')
  const { resolveSessionOperatorScope } = await import('../auth/resolve-operator-scope')
  const grants = await getUserPermissions(actor)
  if (
    !grants.includes('antennas.view') ||
    !grants.includes(scheduled ? 'antennas.schedule' : 'antennas.reboot')
  )
    return false
  const scope = await resolveSessionOperatorScope({ user: { id: actor } })
  return (
    !scope.isDenied &&
    !!(await db.antennaNode.count({
      where: {
        ...scopeFilter(scope),
        id: node.id,
        revision: node.revision,
        state: { notIn: ['ARCHIVED', 'BLOCKED'] },
      },
    }))
  )
}
async function notice(tx: Tx, nodeId: string, code: string) {
  await tx.antennaEvent.create({ data: { nodeId, kind: 'CHANGE', code, context: { due: 0 } } })
}
type Schedule = antennaRebootSchedule
async function attempt(
  db: Db,
  node: antennaNode,
  actor: string,
  due: Schedule | null,
  version: string | null,
) {
  const nodeId = node.id
  const stamp = await db.$transaction(async (tx) => {
    await locked(tx, nodeId)
    const now = new Date()
    const s = await tx.antennaRebootSchedule.findUnique({ where: { nodeId } })
    ensure((s?.updatedAt.toISOString() ?? null) === version, 'تم تحديث المؤقت، حدّث الصفحة', 409)
    const taken =
      busy.includes(s?.lastRebootStatus ?? '') || +(s?.attemptAt ?? s?.lastRebootAt ?? 0) > +now - 15 * minute
    if (due) {
      ensure(s?.enabled && s.nextRebootAt && s.nextRebootAt <= now && s.rule && s.deviceOs === 'airos')
      const next = nextTime(timerRule.parse(s.rule), now, s.nextRebootAt)
      const skip = taken || +now - +s.nextRebootAt > 45000
      await tx.antennaRebootSchedule.update({
        where: { nodeId },
        data: { enabled: !!next, nextRebootAt: next },
      })
      if (skip) {
        await audit(tx, nodeId, actor, 'REBOOT_SKIPPED', { due: s.nextRebootAt })
        await notice(tx, nodeId, 'REBOOT_SKIPPED')
        return null
      }
    }
    ensure(!taken, 'انتظر 15 دقيقة بين عمليتين', 409)
    const data = {
      attemptAt: now,
      sentAt: null,
      priorUptime: null,
      lastRebootTrigger: due ? 'SCHEDULE' : 'MANUAL',
      lastRebootStatus: 'CLAIMED',
      lastRebootError: null,
    }
    await tx.antennaRebootSchedule.upsert({ where: { nodeId }, create: { nodeId, ...data }, update: data })
    await audit(tx, nodeId, actor, 'REBOOT_CLAIMED', { trigger: data.lastRebootTrigger })
    return now
  })
  if (!stamp) return 'SKIPPED'
  const where = { nodeId, attemptAt: stamp, lastRebootStatus: 'CLAIMED' }
  let issued = false
  try {
    ensure(
      (node.latest as { issue?: string } | null)?.issue !== 'AUTH' &&
        node.vault &&
        node.mac &&
        (await authorized(db, node, actor, !!due)),
    )
    await checkEvidence(db, node)
    const config = storedConfig.parse(node.config)
    const source = await guard(db, node, config)
    await withWorkerCredentials(async (read) => {
      await ssh(
        {
          address: node.address,
          source,
          config,
          fingerprint: node.fingerprint,
          credentials: await read(node),
        },
        false,
        node.mac,
        async (uptime) => {
          ensure(await authorized(db, node, actor, !!due))
          ensure(source === (await guard(db, node, config)))
          await db.$transaction(async (tx) => {
            const current = await tx.antennaNode.findFirst({ where: { id: nodeId, revision: node.revision } })
            ensure(current)
            await checkEvidence(tx, current)
            const sentAt = new Date()
            ensure(+sentAt - +stamp < 30000)
            const saved = await tx.antennaNode.updateMany({
              where: {
                id: nodeId,
                revision: node.revision,
                state: 'ONLINE',
                request: null,
                lease: null,
                OR: [{ maintenanceTo: null }, { maintenanceTo: { lt: sentAt } }],
              },
              data: {
                maintenanceFrom: sentAt,
                maintenanceTo: new Date(+sentAt + 5 * minute),
                nextCheck: new Date(+sentAt + 15000),
                request: 'probe',
                revision: { increment: 1 },
                lease: null,
                leaseUntil: null,
              },
            })
            ensure(saved.count)
            ensure(
              (
                await tx.antennaRebootSchedule.updateMany({
                  where,
                  data: { sentAt, priorUptime: uptime, lastRebootStatus: 'SENT' },
                })
              ).count,
            )
            await tx.antennaEvent.create({
              data: {
                nodeId,
                kind: 'AUDIT',
                actor,
                code: 'REBOOT_DISPATCH',
                at: sentAt,
                activeKey: receipt(node, stamp, sentAt),
              },
            })
          })
          issued = true
        },
      )
    })
  } catch (e) {
    if (!issued || (e instanceof Error && ['CHANNEL', 'REJECTED'].includes(e.message))) {
      await db.$transaction(async (tx) => {
        const fail = await tx.antennaRebootSchedule.updateMany({
          where: { ...where, lastRebootStatus: issued ? 'SENT' : 'CLAIMED' },
          data: { lastRebootStatus: 'FAILED' },
        })
        if (fail.count) {
          if (issued)
            await tx.antennaNode.updateMany({
              where: { id: nodeId, revision: node.revision + 1 },
              data: { maintenanceFrom: null, maintenanceTo: null },
            })
          await notice(tx, nodeId, 'REBOOT_FAILED')
          await audit(tx, nodeId, actor, 'REBOOT_FAILED')
        }
      })
      return 'FAILED'
    }
    // A lost connection after dispatch is ambiguous. Never retry the command.
  }
  return 'SENT'
}

export function bootConfirmed(
  sent: Date,
  prior: number | null,
  latest: { ssh?: boolean; collectedAt?: number; uptime?: number | null },
  now: Date,
) {
  const { collectedAt, uptime } = latest
  if (
    !latest.ssh ||
    !collectedAt ||
    !Number.isFinite(collectedAt) ||
    !Number.isFinite(+now) ||
    !Number.isFinite(+sent) ||
    !Number.isFinite(prior) ||
    !Number.isFinite(uptime) ||
    collectedAt > +sent + 5 * minute ||
    collectedAt > +now ||
    collectedAt <= +sent ||
    prior == null ||
    uptime == null ||
    uptime < 0
  )
    return false
  return uptime < prior && uptime * 1000 <= collectedAt - +sent
}
async function reconcile(db: Db, s: Schedule & { node: antennaNode }, now: Date) {
  const sent = s.sentAt
  const match =
    sent &&
    s.attemptAt &&
    s.lastRebootStatus === 'SENT' &&
    +s.attemptAt <= +sent &&
    +sent - +s.attemptAt < 30000 &&
    s.node.state === 'ONLINE' &&
    Number(s.node.maintenanceFrom) === +sent &&
    bootConfirmed(sent, s.priorUptime, (s.node.latest ?? {}) as Parameters<typeof bootConfirmed>[2], now)
  if (!match && +now - Number(sent ?? s.attemptAt) < (sent ? 5 * minute : minute)) return
  await db.$transaction(async (tx) => {
    await locked(tx, s.nodeId)
    const confirmed = !!(
      match &&
      sent &&
      s.attemptAt &&
      (await tx.antennaEvent.findFirst({
        where: {
          activeKey: receipt(s.node, s.attemptAt, sent),
          nodeId: s.nodeId,
          code: 'REBOOT_DISPATCH',
          node: { revision: s.node.revision, state: 'ONLINE', maintenanceFrom: sent },
        },
        select: { id: true },
      }))
    )
    if (!confirmed && sent && +now - +sent < 5 * minute) return
    const status = confirmed ? 'CONFIRMED' : sent ? 'UNKNOWN' : 'FAILED'
    const updated = await tx.antennaRebootSchedule.updateMany({
      where: { id: s.id, attemptAt: s.attemptAt, sentAt: sent, lastRebootStatus: s.lastRebootStatus },
      data: {
        lastRebootStatus: status,
        ...(confirmed ? { confirmedAt: now, confirmedCount: { increment: 1 }, lastRebootAt: sent } : {}),
      },
    })
    if (!updated.count) return
    if (sent)
      await tx.antennaNode.updateMany({
        where: { id: s.nodeId, maintenanceFrom: sent },
        data: { maintenanceFrom: null, maintenanceTo: null },
      })
    await notice(
      tx,
      s.nodeId,
      sent && !confirmed && Number(s.node.lastSeen) <= +sent ? 'REBOOT_LATE' : 'REBOOT_' + status,
    )
    await audit(tx, s.nodeId, 'worker', 'REBOOT_' + status)
  })
}
export async function runDueAntennaReboots(db: Db) {
  const now = new Date()
  const pending = await db.antennaRebootSchedule.findMany({
    where: { lastRebootStatus: { in: busy } },
    include: { node: true },
    orderBy: { attemptAt: 'asc' },
  })
  for (const s of pending) await reconcile(db, s, now)
  // Old schedules lack a verified owner and wall-clock policy. Require explicit re-enrolment.
  const due = await db.antennaRebootSchedule.findMany({
    where: { enabled: true, rule: { not: Prisma.DbNull }, deviceOs: 'airos', nextRebootAt: { lte: now } },
    include: { node: true },
    orderBy: { nextRebootAt: 'asc' },
    take: 8,
  })
  for (let i = 0; i < due.length; i += 2)
    await Promise.allSettled(
      due.slice(i, i + 2).map((s) => attempt(db, s.node, s.createdBy ?? '', s, s.updatedAt.toISOString())),
    )
}
