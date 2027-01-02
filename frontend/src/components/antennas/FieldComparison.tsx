import { useState } from 'react'
import { apiAdmin } from '@/lib/api'
import { FieldCheck } from '../../app/admin/antennas/FieldCheck'
import type { Device, Metric } from '../../app/admin/antennas/data'
import { labels } from '../../app/admin/antennas/data'
import { fieldMetrics } from '../../app/admin/antennas/field'

export function FieldComparison({ id }: { id: string }) {
  const [result, setResult] = useState<{ device: Device; history: Metric[] }>()
  const [loading, wait] = useState(false)
  const [error, fail] = useState('')
  const [metric, select] = useState('signal')
  async function load() {
    if (loading) return
    wait(true)
    setResult(undefined)
    fail('')
    try {
      const receipt = await apiAdmin<{ device: Device; history: Metric[]; serverTime: number }>(
        '/api/antennas?id=' + encodeURIComponent(id),
        { cache: 'no-store' },
      )
      if (receipt.device.id !== id || !Array.isArray(receipt.history)) throw Error()
      setResult(receipt)
    } catch {
      fail('تعذّرت قراءة سجل القياسات. راجع صلاحية التشخيص.')
    } finally {
      wait(false)
    }
  }
  return (
    <details>
      <summary>التحقق الميداني من القياسات</summary>
      <p>سجل الساعة الأخيرة. قارن 30 قراءة متزامنة من الجهاز والإصدار والرابط نفسه.</p>
      <button disabled={loading} onClick={load}>
        {loading ? 'جارٍ التحميل…' : 'تحميل قياسات الساعة الأخيرة'}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <select aria-label="مؤشر المقارنة" value={metric} onChange={(e) => select(e.target.value)}>
            {fieldMetrics.map((m) => (
              <option key={m} value={m}>
                {labels[m]}
              </option>
            ))}
          </select>
          <FieldCheck key={metric} device={result.device} history={result.history} metric={metric} />
        </>
      )}
    </details>
  )
}
