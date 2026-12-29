// Compare clocks and service observations supplied by the lab. This module
// never opens a network connection, selects a live route or accepts commands.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { summarize, standbyDecision } from '../backend/src/server/network/cloud-performance.ts'

function validate(ok) {
  if (!ok) throw Error('invalid evidence')
}
export function comparePaths(input) {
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
  const key = ['site', 'tenant', 'nas']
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
      lastSwitch: input.lastSwitch,
    })
    const collect = (rows) => {
      validate(Array.isArray(rows) && rows.length <= slots)
      const seen = new Set()
      for (const r of rows) {
        const slot = Math.floor((now - r.at) / interval)
        validate(
          Number.isSafeInteger(r.at) &&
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
          s.missing === 0 && s.p95 !== null && s.n === slots && !s.open && !s.censored && s.success >= 99.9,
      ) &&
      auth.answered > auth.rejects &&
      acct.rejects === 0
    return { gate, auth, acct, qualified }
  })
  const [a, b] = reports
  // Compare matched sampling windows, identical workloads and independent
  // packet counters. Prefer the current path on ties or conflicting indicators.
  const validCounters = (path) =>
    path.auth.every(
      (r) =>
        Number.isSafeInteger(r.sent) &&
        r.sent > 0 &&
        Number.isSafeInteger(r.lost) &&
        r.lost >= 0 &&
        r.lost <= r.sent,
    )
  const sameProfile =
    typeof primary.workload === 'string' && primary.workload.trim() && primary.workload === secondary.workload
  let advice = noData
  if (sameProfile && paths.every(validCounters) && reports.every((r) => r.qualified)) {
    const better =
      b.auth.p95 < a.auth.p95 &&
      b.auth.p95 < 250 &&
      b.auth.p50 <= a.auth.p50 &&
      b.acct.p95 <= a.acct.p95 &&
      b.auth.loss < 0.5 &&
      b.auth.loss <= a.auth.loss &&
      b.auth.variation <= a.auth.variation &&
      b.auth.timeouts <= a.auth.timeouts &&
      b.auth.success >= a.auth.success &&
      b.acct.success >= a.acct.success &&
      b.auth.incidents <= a.auth.incidents &&
      b.acct.incidents <= a.acct.incidents &&
      (b.auth.mttr ?? 0) <= (a.auth.mttr ?? 0)
    // Require an operator-supplied minimum meaningful difference in milliseconds.
    if (Number.isFinite(input.minimumGainMs) && input.minimumGainMs > 0) {
      advice =
        better && a.auth.p95 - b.auth.p95 >= input.minimumGainMs
          ? 'تحسّن زمن المصادقة في البديل دون تراجع المؤشرات المقارنة. راجع الكلفة والموارد قبل تجربة التحويل.'
          : 'احتفظ بالمسار الحالي. لم يتحقق تحسن كافٍ دون تراجع المؤشرات المقارنة.'
    }
  }
  return { slots, reports, advice }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(comparePaths(JSON.parse(readFileSync(0, 'utf8'))), null, 2))
  } catch {
    console.error('تعذّرت قراءة القياسات. راجع شكل البيانات وتوقيت العينات.')
    process.exitCode = 1
  }
}
