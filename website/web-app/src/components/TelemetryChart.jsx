import React from 'react'
import { formatPoint } from '../utils/chart'
import TimePlot from './TimePlot'
import { heading, note } from './styles'

/**
 * Latest value, lowest/average/highest and a TimePlot of one sensor metric.
 *
 * @param {Array} data - [{ value, recorded_at }]
 * @param {string} color - any CSS colour
 */
export default function TelemetryChart({ data = [], title, unit, color, loading = false, height = 190 }) {
  const points = data
    .filter((d) => d && typeof d.value === 'number' && !Number.isNaN(d.value))
    .map((d) => ({ value: d.value, t: new Date(d.recorded_at).getTime() }))
    .filter((p) => !Number.isNaN(p.t))
    .sort((a, b) => a.t - b.t)

  if (loading) return <div role="status" aria-label="Đang tải" className="h-48 rounded-lg bg-dark-900 animate-pulse" />

  if (points.length === 0) {
    return (
      <p className="rounded-lg bg-dark-900 p-6 text-center text-sm text-zinc-400">
        Chưa có số đo nào. Biểu đồ sẽ hiện khi cảm biến gửi dữ liệu.
      </p>
    )
  }

  const values = points.map((p) => p.value)
  const latest = points[points.length - 1]
  const show = (v) => `${(Math.round(v * 10) / 10).toLocaleString('vi-VN')} ${unit}`
  const stats = [
    ['Thấp nhất', Math.min(...values)],
    ['Trung bình', values.reduce((a, b) => a + b, 0) / values.length],
    ['Cao nhất', Math.max(...values)],
  ]

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 mb-2">
        <div>
          <h3 className={heading}>
            {title} <span style={{ color }}>{show(latest.value)}</span>
          </h3>
          <p className={note}>
            {points.length} lần đo, mới nhất {formatPoint(latest.t)}
          </p>
        </div>
        <dl className="flex gap-5 text-sm">
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt className={note}>{label}</dt>
              <dd className="font-medium text-zinc-100">{show(value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <TimePlot points={points} label={title} unit={unit} stroke={color} height={height} />
    </section>
  )
}
