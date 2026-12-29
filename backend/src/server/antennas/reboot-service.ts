import type { antennaNode } from '@prisma/client'
// Read-only diagnostics for installations that used the historical watchdog.
export interface AntennaHealthSummary {
  level: 'healthy' | 'warning' | 'critical' | 'offline'
  label: string
  reasons: string[]
}

export function computeAntennaHealth(params: {
  state: string
  signal: number | null
  ccq: number | null
  latencyMs: number | null
}): AntennaHealthSummary {
  if (['OFFLINE', 'UNREACHABLE'].includes(params.state)) {
    return { level: 'offline', label: 'منقطع', reasons: ['الأنتينا لا تستجيب حاليًا'] }
  }

  if (params.state === 'BLOCKED')
    return { level: 'warning', label: 'الفحص محظور', reasons: ['راجع سياسة الاتصال وهوية الجهاز'] }
  if (params.ccq === null && params.signal === null) {
    return {
      level: 'warning',
      label: 'القياسات غير متاحة',
      reasons: ['لا توجد قراءة لاسلكية كافية لتقييم الجودة'],
    }
  }

  const reasons: string[] = []
  let critical = false

  if (params.ccq !== null) {
    if (params.ccq < 65) {
      critical = true
      reasons.push(`جودة الربط منخفضة جدًا (CCQ ${params.ccq}%)`)
    } else if (params.ccq < 80) {
      reasons.push(`جودة الربط تحتاج متابعة (CCQ ${params.ccq}%)`)
    }
  }

  if (params.signal !== null) {
    if (params.signal < -82) {
      critical = true
      reasons.push(`الإشارة ضعيفة جدًا (${params.signal} dBm)`)
    } else if (params.signal < -75) {
      reasons.push(`الإشارة ضعيفة (${params.signal} dBm)`)
    }
  }

  if (params.latencyMs !== null && params.latencyMs > 100) {
    reasons.push(`زمن الاستجابة مرتفع (${Math.round(params.latencyMs)} ms)`)
  }

  if (critical) {
    return { level: 'critical', label: 'إشارة أو جودة ضعيفة', reasons }
  }
  if (reasons.length > 0) {
    return { level: 'warning', label: 'تحتاج متابعة', reasons }
  }
  if (params.state === 'ONLINE') {
    return { level: 'healthy', label: 'ممتاز', reasons: [] }
  }
  return { level: 'warning', label: 'قيد الفحص', reasons: [] }
}
const MAX_READING_AGE = 15 * 60 * 1000

export function watchdogReading(
  node: Pick<antennaNode, 'state' | 'maintenanceFrom' | 'maintenanceTo' | 'latest' | 'lastSeen'>,
  now: Date,
) {
  if (
    node.state !== 'ONLINE' ||
    !node.lastSeen ||
    !node.latest ||
    (node.maintenanceFrom && node.maintenanceFrom <= now && node.maintenanceTo && node.maintenanceTo > now)
  )
    return null
  const { ccq, signal, collectedAt, ssh, issue } = node.latest as Record<string, unknown>
  if (
    ssh !== true ||
    issue ||
    typeof collectedAt !== 'number' ||
    !Number.isFinite(collectedAt) ||
    [collectedAt, +node.lastSeen].some((t) => t > +now || +now - t > MAX_READING_AGE)
  )
    return null
  const quality = typeof ccq === 'number' && ccq >= 0 && ccq <= 100 ? ccq : null
  const power = typeof signal === 'number' && signal >= -130 && signal < 0 ? signal : null
  return (quality !== null && quality < 65) || (power !== null && power < -82)
    ? { ccq: quality, signal: power }
    : null
}
