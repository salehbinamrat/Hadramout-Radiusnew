import { logWarn } from '@/server/logger';
import { alignmentAvailable } from './runtime.ts'
import { randomUUID } from 'node:crypto'
import { maxBatch, pollWindow, type PollWindow } from './poll-window.ts'
import type { antennaNode, Prisma } from '@prisma/client'
import { storedConfig as config, enabled, Denied, pin, InterfaceInspectionUnavailable, type Settings } from './policy.ts'
import { rate, stationMeasurements, type Counter } from './telemetry.ts'
import {
  continuity,
  evaluate,
  addHour,
  type Continuity,
  type Metrics,
  type Hour,
  type Condition,
} from './analysis.ts'
import {
  type Db,
  type Tx,
  type ReadCredentials,
  json,
  audit,
  digest,
  guard,
  keys,
  saveSnapshot,
  withWorkerCredentials,
} from './store.ts'
import { ssh, snmp, ping, httpsStatus } from './transport.ts'

export type Raw = Awaited<ReturnType<typeof ssh>>
type Collector = { ssh: typeof ssh; snmp: typeof snmp; ping: typeof ping; httpsStatus: typeof httpsStatus }
export type Last = Metrics & { verifiedWebPort?: number; stations?: Raw['clients']; capabilities?: Raw['capabilities'] }
type Track = Continuity & {
  wireless?: Counter | null
  lan?: Counter | null
  errors?: number
  stationBaseline?: number
  backupDue?: number
}
class DuplicateRadio extends Error {
  readonly actor: string
  constructor(actor: string) {
    super('DUPLICATE')
    this.actor = actor
  }
}
const fatal = ['AUTH', 'FINGERPRINT', 'IDENTITY', 'UNSUPPORTED', 'POLICY']
const nowOrEarlier = (d: Date | null, at: Date) => d !== null && +d <= +at
export function maintaining(n: Pick<antennaNode, 'maintenanceFrom' | 'maintenanceTo'>, at: Date) {
  return nowOrEarlier(n.maintenanceFrom, at) && n.maintenanceTo !== null && +n.maintenanceTo > +at
}
export async function events(
  tx: Tx,
  n: antennaNode,
  rules: Record<string, Condition>,
  at: Date,
  notify: boolean,
) {
  if (Object.values(rules).every((value) => value === undefined)) return
  const open = await tx.antennaEvent.findMany({
    where: { nodeId: n.id, kind: 'ALERT', resolved: null },
    select: { code: true, id: true },
  })
  const active = new Map(open.map((v) => [v.code, v.id]))
  const pending: Prisma.antennaEventCreateManyInput[] = []
  for (const [code, condition] of Object.entries(rules)) {
    if (condition === undefined || condition === active.has(code)) continue
    if (condition) {
      pending.push({
        nodeId: n.id,
        code,
        kind: 'ALERT',
        activeKey: n.id + ':' + code,
        at,
        context: { due: 0 },
      })
    } else {
      const parent = active.get(code)!
      const closed = await tx.antennaEvent.updateMany({
        where: { id: parent, resolved: null },
        data: { resolved: at, activeKey: null },
      })
      if (closed.count)
        pending.push({
          nodeId: n.id,
          code,
          kind: 'RECOVERY',
          at,
          context: { due: 0, parent, muted: !notify },
        })
    }
  }
  if (pending.length) await tx.antennaEvent.createMany({ data: pending })
}
export function backupWanted(c: Settings, previous: Track, now: number, request: string | null) {
  return request === 'backup' || (c.backup !== 'off' && (previous.backupDue ?? 0) <= now)
}
const io = { ssh, snmp, ping, httpsStatus }
export async function sample(
  db: Db,
  n: antennaNode,
  transport: Collector = io,
  readCredentials: ReadCredentials = keys,
) {
  const c = config.parse(n.config),
    previous = (n.latest ?? {}) as Last,
    t = (n.counters ?? {}) as Track
  const authHeld = previous.issue === 'AUTH' && c.areaLabel !== undefined
  const start = Date.now()
  const fast = alignmentAvailable() && (n.fastUntil?.getTime() ?? 0) > start && !t.errors
  const confirm = c.ping && (t.failures ?? 0) === c.limits.down - 1
  const pull = !!n.request || fast || !t.nextPoll || start >= t.nextPoll || confirm
  let source: string | undefined
  let radio: Raw | null = null,
    issue: string | null = null
  let probe: Awaited<ReturnType<typeof ping>> | null = null
  let indexMissing = false, fallback = false
  let verifiedWebPort: number | undefined
  let web: boolean | null = null,
    sn: Awaited<ReturnType<typeof snmp>> | null = null
  const backup = n.request !== 'owner-probe' && backupWanted(c, t, start, n.request)
  // An unavailable database must defer this attempt before any I/O. Only
  // an actual policy denial may persist a BLOCKED state.
  try {
    source = await guard(db, n, c)
  } catch (err) {
    if (!(err instanceof Denied)) throw err
    issue = 'POLICY'
  }
  if (!issue) {
    try {
      const reach = c.ping ? transport.ping(n.address,source).catch(() => null) : Promise.resolve(null)
      if (authHeld) issue = 'AUTH'
      if (pull && !c.pingOnly && !authHeld) {
        const target = {
          source,
          address: n.address,
          fingerprint: n.fingerprint,
          credentials: await readCredentials(n),
          config: c,
        }
        try {
          radio = await transport.ssh(target, backup, n.mac)
        } catch (e) {
          const code = (e as Error).message
          fallback = (code === 'SSH' || code === 'TIMEOUT') && c.snmp === 'v3' && !!n.mac &&
            n.state !== 'BLOCKED' && pin.safeParse(n.fingerprint).success
          issue = [...fatal, 'SSH', 'STATUS', 'TIMEOUT', 'REFUSED', 'ROUTE'].includes(code) ? code : 'SSH'
        }
        // A changed key or rejected identity must never trigger fallback authentication.
        if ((radio || fallback) && !fast) {
          const https = radio && c.https
            ? transport.httpsStatus(n.address, c.httpsPort,source).then(
                (data) => {
                  if (data.mac && data.mac !== radio?.identity.mac) return false
                  verifiedWebPort = c.httpsPort
                  return true
                },
                (error) => {
                  if (error?.message === 'HTTPS_LOGIN') verifiedWebPort = c.httpsPort
                  return false
                },
              )
            : null
          if (c.snmp !== 'off' && c.ifIndex > 255) indexMissing = true
          else if (c.snmp !== 'off')
            sn = await transport.snmp(target, fallback ? n.mac! : undefined).catch((e) => {
              indexMissing = e?.message === 'SNMP_INDEX'
              return null
            })
          web = await https
        }
      }
      probe = await reach
    } catch {
      issue = 'POLICY'
    }
  }
  const at = new Date(),
    ts = +at
  const stop = !!issue && fatal.includes(issue) && !(issue === 'AUTH' && c.areaLabel !== undefined)
  const lan = rate(t.lan, radio?.lan, c.poll * 3)
  const measurementAt = radio?.wireless?.at ?? ts
  const m: Last = {
    at: measurementAt,
    collectedAt: ts,
    reach: probe?.ok ?? null,
    latency: probe?.latency ?? null,
  }
  if (pull) {
    // Keep raw observations tied to the exact device, build, operating mode
    // and link. Older samples without this evidence cannot enter a field run.
    if (radio?.identity.build && radio.radio.mode && c.link !== 'unknown') {
      m.fieldSeries = digest(JSON.stringify([n.id, radio.identity, radio.radio.mode, c.link])).slice(0, 32)
      m.fieldLink = c.link
      m.radioAt = radio.radioAt
    }
    Object.assign(m, radio?.radio ?? {}, rate(t.wireless, radio?.wireless, c.poll * 3), {
      ssh: c.pingOnly ? undefined : !!radio,
      issue,
      lanRxMbps: lan.rxMbps,
      lanTxMbps: lan.txMbps,
      stations: stationMeasurements(previous.stations, radio?.clients ?? null, c.poll * 3),
      capabilities: radio?.capabilities ?? previous.capabilities,
      ...(radio?.wireless ? { counterAt: measurementAt, counterInterface: radio.wireless.iface } : {}),
      ...(sn && 'fallback' in sn ? { snmpFallback: true, uptime: sn.uptime } : {}),
      ...(c.snmp !== 'off' && (radio || fallback) && !fast ? { snmpIndexMissing: indexMissing } : {}),
      snmp: c.snmp !== 'off' && (radio || fallback) && !fast && !indexMissing ? !!sn : null,
      snmpSignal: sn?.signal ?? null,
      snmpNoise: sn?.noise ?? null,
      https: web,
      verifiedWebPort,
    })
  }
  if (m.seconds != null && t.wireless) m.counterStart = t.wireless.at
  const d = continuity(t, m, previous, c, ts)
  if (c.pingOnly && m.reach == null || issue === 'AUTH' && !m.reach) d.unreachable = undefined
  m.loss = d.loss
  if (m.uptime != null) m.restarts = d.boots.length
  const errors = c.pingOnly ? 0 : pull ? (radio ? 0 : (t.errors ?? 0) + 1) : (t.errors ?? 0)
  const interval =
    fast && radio && alignmentAvailable()
      ? 2
      : Math.min(Math.max(c.poll, 900), c.poll * 2 ** Math.min(errors, 4))
  const nextPoll = pull ? ts + interval * 1000 : t.nextPoll!
  const nextCheck = new Date(
    stop ? ts + 86400000 : Math.min(nextPoll, c.ping ? ts + c.reach * 1000 : Infinity),
  )
  const tracking: Track = {
    ...t,
    ...d,
    errors,
    nextPoll,
    ...(pull ? { wireless: radio?.wireless ?? null, lan: radio?.lan ?? null, lastPoll: ts } : {}),
  }
  const observed = radio
  return db.$transaction(
    async (tx) => {
      // Backups need the lock before any snapshot/audit writes. All other
      // samples acquire it once below, with the actual measurements.
      const fence = { id: n.id, revision: n.revision, lease: n.lease, leaseUntil: { gt: new Date() } }
      if (observed && backup) {
        const locked = await tx.antennaNode.updateMany({ where: fence, data: { nextCheck } })
        if (!locked.count) return false
      }
      // An echo timeout cannot open an outage on its own, including during SSH backoff.
      const rules: Record<string, Condition> = {
        UNREACHABLE: d.unreachable === true && !pull && !c.pingOnly ? undefined : d.unreachable,
      }
      if (pull || stop) {
        for (const k of [...fatal, 'SSH', 'STATUS', 'TIMEOUT', 'REFUSED', 'ROUTE']) rules[k] = issue === k
        rules.NO_DATA = !!observed && m.signal == null && !observed.wireless
      }
      if (observed && backup) {
        const body = observed.snapshot
        if (body && body.split('\n').filter((v) => /^[\w.-]+=/.test(v)).length >= 2 && !body.includes('\0')) {
          const changed = await saveSnapshot(
            tx,
            n.id,
            n.requestedBy ?? 'worker',
            observed.identity,
            body,
            c.retain,
          )
          m.backupFailed = false
          if (changed)
            await tx.antennaEvent.create({
              data: {
                nodeId: n.id,
                code: 'CONFIG',
                kind: 'CHANGE',
                at,
                context: { due: 0, muted: !c.alerts || maintaining(n, at) },
              },
            })
          const next = new Date(ts)
          if (c.backup === 'monthly') next.setUTCMonth(next.getUTCMonth() + 1)
          else next.setUTCDate(next.getUTCDate() + (c.backup === 'weekly' ? 7 : 1))
          tracking.backupDue = +next
        } else {
          m.backupFailed = true
          tracking.backupDue = ts + 3600000
          await audit(tx, n.id, n.requestedBy ?? 'worker', 'BACKUP_FAILED')
        }
      } else if (pull && backup && !observed) {
        m.backupFailed = true
        tracking.backupDue = ts + 3600000
      }
      Object.assign(rules, evaluate(m, previous, c))
      if (m.count != null) {
        if (rules.STATIONS && previous.count != null && !tracking.stationBaseline)
          tracking.stationBaseline = previous.count
        if (tracking.stationBaseline) {
          rules.STATIONS = m.count <= tracking.stationBaseline / 2
          if (!rules.STATIONS) delete tracking.stationBaseline
        }
      }
      const last = pull
        ? m
        : { ...previous, reach: m.reach, latency: m.latency, loss: m.loss, ...(issue ? { issue } : {}) }
      if (n.maintenanceTo && maintaining(n, at) && rules.UNREACHABLE) rules.UNREACHABLE = undefined
      const state = stop
        ? 'BLOCKED'
        : rules.UNREACHABLE === true
          ? 'UNREACHABLE'
          : n.state === 'UNREACHABLE' && d.unreachable !== false
            ? 'UNREACHABLE'
            : n.state === 'UNREACHABLE' && !pull
              ? previous.ssh
                ? 'ONLINE'
                : 'DEGRADED'
              : pull
                ? observed
                  ? 'ONLINE'
                  : 'DEGRADED'
                : n.state
      const saved = await tx.antennaNode
        .updateMany({
          where: fence,
          data: {
            lease: null,
            leaseUntil: null,
            nextCheck,
            state,
            counters: json(tracking),
            latest: json({...last,checkedAt:ts}),
            request: null,
            requestedBy: null,
            ...(probe?.ok || m.snmpFallback ? {lastSeen:at} : {}),
            ...(observed
              ? { mac: observed.identity.mac, identity: json(observed.identity), lastSeen: at }
              : {}),
            ...(m.backupFailed === false ? { lastBackup: at } : {}),
          },
        })
        .catch((err: unknown) => {
          // MAC is the only unique value changed by this update. A duplicate
          // sample timestamp or alert must not block a healthy radio.
          if (observed && (err as { code?: string })?.code === 'P2002')
            throw new DuplicateRadio(n.requestedBy ?? 'worker')
          throw err
        })
      if (!saved.count) {
        if (observed && backup) throw Error('BACKUP_FENCE')
        return false
      }
      if (issue === 'AUTH' || issue === 'FINGERPRINT') {
        await tx.antennaRebootSchedule.updateMany({where:{nodeId:n.id,enabled:true},data:{enabled:false,nextRebootAt:null}})
      }
      if (n.request)
        await audit(
          tx,
          n.id,
          n.requestedBy ?? 'worker',
          issue ?? (m.backupFailed ? 'BACKUP_FAILED' : 'READ_OK'),
          { request: n.request },
        )
      await events(tx, n, rules, at, c.alerts && !maintaining(n, at))
      if (!pull || c.pingOnly) return true
      const { stations: _stations, ...metrics } = m
      await tx.antennaSample.createMany({
        data: { nodeId: n.id, at: new Date(measurementAt), metrics: json(metrics) },
      })
      const key = { nodeId: n.id, at: new Date(measurementAt - (measurementAt % 3600000)) }
      const prev = await tx.antennaHour.findUnique({
        where: { nodeId_at: key },
        select: { id: true, summary: true },
      })
      const summary = json(
        addHour(prev?.summary as unknown as Hour | undefined, m, c.countTraffic ? c.trafficGroup : null),
      )
      // The node write serialises collectors. We already know which hourly
      // row exists, so no extra upsert lookup or readback is needed.
      if (prev) {
        const updated = await tx.antennaHour.updateMany({ where: { id: prev.id }, data: { summary } })
        if (!updated.count) throw Error('HOUR_CHANGED')
      } else await tx.antennaHour.createMany({ data: { ...key, summary } })
      return true
    },
    { timeout: 10000 },
  )
}

const active: Prisma.antennaNodeWhereInput = { state: { notIn: ['ARCHIVED', 'BLOCKED'] } }
export async function tick(db: Db, concurrency = 4, transport: Collector = io, window?: PollWindow) {
  if (!enabled()) return 0
  const limit = Number.isInteger(concurrency) ? Math.max(1, Math.min(concurrency, maxBatch)) : 1
  const at = new Date(),
    due = { ...active, nextCheck: { lte: at }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: at } }] }
  const rows = await db.antennaNode.findMany({
    where: due,
    orderBy: [{ nextCheck: 'asc' }, { id: 'asc' }],
    take: window ? maxBatch : limit,
    select: { id: true, revision: true },
  })
  if (!rows.length) return 0
  const collect = window ?? pollWindow(0)
  let inspectionFailures = 0
  const result = await withWorkerCredentials((readCredentials) =>
    collect(rows, limit, async (row) => {
      if (!enabled()) return false
      const lease = randomUUID()
      const claim = await db.antennaNode.updateMany({
        where: { ...due, ...row },
        data: { lease, leaseUntil: new Date(Date.now() + 60000) },
      })
      if (!claim.count) return false
      try {
        const n = await db.antennaNode.findFirstOrThrow({ where: { id: row.id, lease } })
        if (n.request === 'owner-probe') {
          const { probeActor } = await import('../owners/authority.ts')
          let actor: string
          try {
            actor = await probeActor(db, n)
          } catch (error) {
            if (!(error instanceof Error) || error.message !== 'MANAGEMENT_DENIED') throw error
            await db.$transaction(async tx => {
              const cleared = await tx.antennaNode.updateMany({
                where: { ...row, lease, leaseUntil: { gt: new Date() }, request:n.request, requestedBy:n.requestedBy },
                data: { request:null, requestedBy:null, lease:null, leaseUntil:null, nextCheck:new Date(Date.now()+60000) },
              })
              if (cleared.count) await audit(tx,n.id,'worker','PROBE_DENIED')
            })
            return false
          }
          return await sample(db, { ...n, requestedBy:actor }, transport, readCredentials)
        }
        return await sample(db, n, transport, readCredentials)
      } catch (e) {
        const release = { lease: null, leaseUntil: null, nextCheck: new Date(Date.now() + 60000) }
        if (e instanceof DuplicateRadio) {
          // The sample transaction rolled back. Only the current owner may
          // quarantine the conflicting record, together with its audit entry.
          await db.$transaction(async (tx) => {
            const blocked = await tx.antennaNode.updateMany({
              where: { ...row, lease, leaseUntil: { gt: new Date() } },
              data: {
                ...release,
                state: 'BLOCKED',
                request: null,
                requestedBy: null,
                latest: json({ issue: 'DUPLICATE' }),
              },
            })
            if (blocked.count) await audit(tx, row.id, e.actor, 'DUPLICATE')
          })
        } else {
          await db.antennaNode.updateMany({
            where: { ...row, lease, leaseUntil: { gt: new Date() } },
            data: release,
          })
        }
        if (e instanceof InterfaceInspectionUnavailable) inspectionFailures++
        throw Error('COLLECT')
      }
    }),
  )
  if (inspectionFailures) logWarn('[antennas] local interface inspection unavailable; collection deferred')
  if (result.failed > inspectionFailures) logWarn('[antennas] collection failed; retry is bounded')
  return result.completed
}
