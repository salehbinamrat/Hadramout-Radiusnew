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

type ObservedPath = { proof: PathProof; auth: Sample[]; accounting: Sample[]; workload: string }
type Evidence = {
  now: number
  interval?: number
  days?: number
  lastSwitch: number
  minimumGainMs: number
  primary: ObservedPath
  secondary: ObservedPath
}

// Shared by the offline report and the panel. The caller must establish the source of the evidence.
function validate(ok: unknown): asserts ok {
  if (!ok) throw Error('invalid evidence')
}
export function comparePaths(input: Evidence) {
  const { now, interval = 60000, days = 7, primary, secondary } = input
  validate(
    Number.isSafeInteger(now) &&
      Number.isSafeInteger(interval) &&
      interval >= 1000 &&
      Number.isInteger(days) &&
      days >= 1 &&
      days <= 30,
  )
  const slots = Math.floor((days * 86400000) / interval)
  validate(slots >= 2 && slots <= 100000)
  const key = ['site', 'tenant', 'nas'] as const
  const noData = 'البيانات غير كافية لاختيار أفضل مسار.'
  const paths = [primary, secondary]
  if (
    !key.every((k) => primary.proof[k] && primary.proof[k] === secondary.proof[k]) ||
    primary.proof.gateway === secondary.proof.gateway
  )
    return { advice: 'تعارض هوية الموقع أو مسار البوابة.' }
  const reports = paths.map((path, i) => {
    const { proof } = path
    const gate = standbyDecision({
      now,
      interval,
      site: primary.proof.site,
      tenant: primary.proof.tenant,
      nas: primary.proof.nas,
      active: paths[1 - i].proof.gateway,
      target: proof,
      failback: true,
      failures: 0,
      lastSwitch: input.lastSwitch,
    })
    const collect = (rows: Sample[]) => {
      validate(Array.isArray(rows) && rows.length <= slots)
      const seen = new Set()
      for (const r of rows) {
        const slot = Math.floor((now - r.at) / interval)
        validate(
          Number.isSafeInteger(r.at) &&
            nonnegative(r.ms) && r.ms <= Number.MAX_SAFE_INTEGER &&
            slot >= 0 &&
            slot < slots &&
            !seen.has(slot) &&
            ['reply', 'reject', 'timeout', 'invalid', 'unavailable'].includes(r.outcome),
        )
        seen.add(slot)
      }
      const stats = summarize(rows, interval)
      return { ...stats, missing: slots - seen.size }
    }
    const auth = collect(path.auth),
      acct = collect(path.accounting)
    const qualified =
      gate === 'test-primary' &&
      [auth, acct].every(
        (s) =>
          s.missing === 0 && s.p95 !== null && s.n === slots && !s.open && !s.censored && (s.success ?? 0) >= 99.9,
      ) &&
      auth.answered > auth.rejects &&
      acct.rejects === 0
    return { gate, auth, acct, qualified }
  })
  const [a, b] = reports
  // Compare matched sampling windows, identical workloads and independent
  // packet counters. Prefer the current path on ties or conflicting indicators.
  const validCounters = (path: ObservedPath) =>
    path.auth.every(
      (r) =>
        nonnegative(r.sent) && Number.isSafeInteger(r.sent) &&
        r.sent > 0 &&
        nonnegative(r.lost) && Number.isSafeInteger(r.lost) &&
        r.lost <= r.sent &&
        (!['reply', 'reject'].includes(r.outcome) || r.lost < r.sent),
    )
  const sameProfile =
    typeof primary.workload === 'string' && primary.workload.trim() && primary.workload === secondary.workload
  // Reject materially offset clocks and differing accept/reject mixes. Never turn
  // a fast denial into a performance benefit against a successful authentication.
  const paired = (service: 'auth' | 'accounting') => {
    const byTime = (rows: Sample[]) => [...rows].sort((x, y) => x.at - y.at)
    const alternate = byTime(secondary[service])
    return byTime(primary[service]).every((x, i) => {
      const y = alternate[i]
      return y && Math.abs(x.at - y.at) < interval / 2 && (x.outcome === 'reject') === (y.outcome === 'reject')
    })
  }
  const complete = (report: typeof a) =>
    report.qualified && report.auth.p95 !== null && report.acct.p95 !== null &&
    report.auth.variation !== null && report.auth.loss !== null
  // With fewer than 20 observations the nearest-rank P95 equals the maximum.
  const insufficient = { slots, reports, advice: noData, decision: 'insufficient' as const }
  if (
    slots < 20 || !sameProfile || !paths.every(validCounters) || !complete(a) || !complete(b) ||
    !paired('auth') || !paired('accounting') || !Number.isFinite(input.minimumGainMs) || input.minimumGainMs <= 0
  ) return insufficient

  // Only consider an improvement when the other service and recovery metrics also hold.
  const better =
    b.auth.p95! < 250 && a.auth.p95! - b.auth.p95! >= input.minimumGainMs &&
    b.auth.p50! <= a.auth.p50! && b.acct.p95! <= a.acct.p95! &&
    b.auth.loss! < 0.5 && b.auth.loss! <= a.auth.loss! && b.auth.variation! <= a.auth.variation! &&
    b.auth.timeouts <= a.auth.timeouts && b.acct.timeouts <= a.acct.timeouts &&
    b.auth.success! >= a.auth.success! && b.acct.success! >= a.acct.success! &&
    b.auth.incidents <= a.auth.incidents && b.acct.incidents <= a.acct.incidents &&
    (b.auth.mttr ?? 0) <= (a.auth.mttr ?? 0) && (b.acct.mttr ?? 0) <= (a.acct.mttr ?? 0)
  return {
    slots, reports, decision: better ? 'review' as const : 'keep' as const,
    advice: better
      ? 'تحسّن زمن المصادقة في البديل دون تراجع المؤشرات المقارنة. راجع الكلفة والموارد قبل تجربة التحويل.'
      : 'احتفظ بالمسار الحالي. لم يتحقق تحسن كافٍ دون تراجع المؤشرات المقارنة.',
  }
}

// A field capture has a short validity window, even for long sample periods.
// The clock, installation, selected site, source and active gateway come from the server.
export function fieldComparison(
  raw: unknown,
  scope: Pick<PathProof, 'tenant' | 'site' | 'nas' | 'gateway'>,
  now: number,
) {
  const input = raw as Evidence & { source: string }
  const { primary, secondary, interval = 60000 } = input
  validate(input.source === 'field-v1' && input.now <= now &&
    Number.isSafeInteger(primary.proof.observedAt) && Number.isSafeInteger(secondary.proof.observedAt))
  validate(typeof secondary.proof.gateway === 'string' && /^gw_[a-f0-9]{24}$/.test(secondary.proof.gateway))
  const identity = ['tenant', 'site', 'nas', 'gateway'] as const
  validate(identity.every(k => scope[k] && primary.proof[k] === scope[k]))
  const ttl = Math.min(180000, 2 * interval)
  const expires = Math.min(input.now, primary.proof.observedAt, secondary.proof.observedAt) + ttl
  validate(expires > now)
  const result = comparePaths(input)
  validate(result.reports && result.decision)
  if (result.decision === 'insufficient') {
    const reason = result.reports.some(r => r.gate !== 'test-primary')
      ? 'لم تثبت أهلية المسارين أو استقرارهما. راجع فحوص العزل والهوية والمحاسبة.'
      : 'راجع اكتمال العينات وتزامنها وتطابق الحمل وعدادات الفقد وحد التحسن المطلوب.'
    return { decision: result.decision, advice: result.advice + ' ' + reason }
  }
  const metrics = (index: number) => {
    const { auth, acct } = result.reports[index]
    return {
      auth: auth.p95, accounting: acct.p95, loss: auth.loss, timeouts: auth.timeouts,
      accountingTimeouts: acct.timeouts, recovery: auth.mttr, variation: auth.variation,
    }
  }
  return {
    decision: result.decision, advice: result.advice, secondary: secondary.proof.gateway,
    minimumGainMs: input.minimumGainMs, expires, current: metrics(0), alternate: metrics(1), slots: result.slots, at: input.now, interval,
  }
}
