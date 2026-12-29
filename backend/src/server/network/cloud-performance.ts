// Keep measurements separated by path and service. A valid rejection is a transport reply.
export type Sample = {
  at: number
  outcome: 'reply' | 'reject' | 'timeout' | 'unavailable' | 'invalid'
  ms: number
  retries?: number
  sent?: number
  lost?: number
  dbMs?: number | null
  rx?: number | null
  tx?: number | null
  uptime?: number | null
  ramUsed?: number | null
  ramTotal?: number | null
  busyTicks?: number | null
  totalTicks?: number | null
}

const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const round = (x: number) => Math.round(100 * x) / 100
const mean = (v: number[]) => (v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null)
function difference(a: unknown, b: unknown) {
  return nonnegative(a) && nonnegative(b) && b >= a ? b - a : null
}
export function historicalSample(raw: string | null): Sample[] {
  try {
    const row = JSON.parse(raw ?? 'null')
    if (
      row?.source === 'agent-v1' &&
      nonnegative(row.at) &&
      nonnegative(row.ms) &&
      ['reply', 'timeout', 'unavailable', 'invalid'].includes(row.outcome)
    ) {
      const counter = (x: unknown) => (nonnegative(x) ? x : null)
      return [
        {
          at: row.at,
          outcome: row.outcome,
          ms: row.ms,
          rx: counter(row.rx),
          tx: counter(row.tx),
          uptime: counter(row.uptime),
          busyTicks: counter(row.busyTicks),
          totalTicks: counter(row.totalTicks),
        },
      ]
    }
  } catch {
    /* An incomplete audit row cannot qualify a path. */
  }
  return []
}
export function summarize(samples: Sample[], intervalMs?: number) {
  if (intervalMs !== undefined && (!Number.isSafeInteger(intervalMs) || intervalMs <= 0))
    throw Error('interval')
  const rows = [...samples].sort((a, b) => a.at - b.at)
  const times: number[] = [],
    changes: number[] = [],
    restored: number[] = [],
    between: number[] = []
  let prev: Sample | undefined,
    down: number | null = null,
    lastFailure: number | null = null,
    missing = 0,
    incidents = 0
  let rx = 0,
    tx = 0,
    windows = 0,
    bytesDuration = 0,
    lost = 0,
    sent = 0,
    retries = 0,
    attempts = 0,
    censored = 0
  const reply = (s: Sample) => s.outcome === 'reply' || s.outcome === 'reject'
  for (const row of rows) {
    if (!nonnegative(row.at) || !nonnegative(row.ms)) throw Error('sample')
    if (nonnegative(row.retries)) {
      retries += row.retries
      attempts += row.retries + 1
    }
    if (nonnegative(row.sent) && nonnegative(row.lost) && row.lost <= row.sent) {
      sent += row.sent
      lost += row.lost
    }
    const elapsed = prev ? row.at - prev.at : 0
    const gap = intervalMs ? Math.max(0, Math.round(elapsed / intervalMs) - 1) : 0
    if (gap) {
      missing += gap
      if (down !== null) censored++
      down = null
      lastFailure = null
    }
    if (reply(row)) {
      times.push(row.ms)
      if (prev && reply(prev) && !gap) changes.push(Math.abs(row.ms - prev.ms))
      if (down !== null) {
        restored.push(row.at - down)
        down = null
      }
    } else if (down === null) {
      incidents++
      if (lastFailure !== null) between.push(row.at - lastFailure)
      lastFailure = down = row.at
    }
    if (prev && elapsed > 0 && difference(prev.uptime, row.uptime) !== null) {
      const received = difference(prev.rx, row.rx),
        transmitted = difference(prev.tx, row.tx)
      if (received !== null && transmitted !== null) {
        rx += received
        tx += transmitted
        windows++
        bytesDuration += elapsed
      }
    }
    prev = row
  }
  const last = rows.at(-1),
    before = rows.at(-2)
  const busy = difference(before?.busyTicks, last?.busyTicks),
    total = difference(before?.totalTicks, last?.totalTicks)
  const cpu =
    busy !== null && total && busy <= total && difference(before?.uptime, last?.uptime) !== null
      ? round((100 * busy) / total)
      : null
  times.sort((a, b) => a - b)
  const p = (q: number) => (times.length ? round(times[Math.ceil(q * times.length) - 1]) : null)
  const n = rows.length,
    answered = times.length
  // Wilson 95% reference interval for independent trials only. Never extrapolate uptime.
  const r = n ? answered / n : 0,
    z = 1.959964
  const center = (answered + (z * z) / 2) / (n + z * z),
    margin = (z * Math.sqrt(n * r * (1 - r) + (z * z) / 4)) / (n + z * z)
  return {
    n,
    answered,
    missing: intervalMs ? missing : null,
    from: rows[0]?.at ?? null,
    to: last?.at ?? null,
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    variation: mean(changes),
    success: n ? 100 * r : null,
    wilson: n ? [100 * Math.max(0, center - margin), 100 * Math.min(1, center + margin)] : null,
    timeouts: rows.filter((s) => s.outcome === 'timeout').length,
    rejects: rows.filter((s) => s.outcome === 'reject').length,
    loss: sent ? (100 * lost) / sent : null,
    retryRate: attempts ? (100 * retries) / attempts : null,
    incidents,
    open: down !== null,
    censored,
    mttr: intervalMs ? mean(restored) : null,
    mtbf: intervalMs ? mean(between) : null,
    outageMs: intervalMs && restored.length ? restored.reduce((a, b) => a + b, 0) : null,
    longestMs: intervalMs && restored.length ? Math.max(...restored) : null,
    cpu,
    bytes: windows ? { rx, tx, bytesDuration } : null,
  }
}

// Lab only. Advice is never a routing command. Re-qualify every dimension on both transitions.
export type PathProof = {
  nas: string
  site: string
  tenant: string
  gateway: string
  observedAt: number
  passedSince: number
  isolation: boolean
  wanUnchanged: boolean
  authentication: boolean
  accounting: boolean
  routes: boolean
  sessions: boolean
  disconnect: boolean
  secure: boolean
  compatible: boolean
  identity: boolean
}
export function standbyDecision(input: {
  now: number
  site: string
  tenant: string
  nas: string
  active: string
  target: PathProof
  failures: number
  failback: boolean
  lastSwitch: number
  interval: number
}) {
  const { now, site, tenant, nas, active, target: t, interval } = input
  if (
    !Number.isSafeInteger(interval) ||
    interval < 1000 ||
    !nonnegative(now) ||
    !nonnegative(input.lastSwitch) ||
    !site ||
    !tenant ||
    !nas ||
    !active ||
    !t.gateway ||
    active === t.gateway ||
    t.nas !== nas ||
    t.site !== site ||
    t.tenant !== tenant ||
    ![
      t.isolation,
      t.wanUnchanged,
      t.authentication,
      t.accounting,
      t.routes,
      t.sessions,
      t.disconnect,
      t.secure,
      t.compatible,
      t.identity,
    ].every((x) => x === true)
  )
    return 'blocked'
  if (
    !nonnegative(t.observedAt) ||
    !nonnegative(t.passedSince) ||
    t.passedSince > t.observedAt ||
    now < t.observedAt ||
    now - t.observedAt > interval * 2
  )
    return 'stale'
  if (now - input.lastSwitch < interval * 10) return 'cooldown'
  if (
    input.failback
      ? t.observedAt - t.passedSince < 5 * interval
      : !Number.isSafeInteger(input.failures) || input.failures < 3
  )
    return 'hold'
  return input.failback ? 'test-primary' : 'test-standby'
}
