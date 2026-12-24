import React, { useEffect, useRef, useState } from 'react'
import { BUCKET_MS, formatDuration, formatPoint, formatTick, splitAtGaps, timeTicks, valueTicks } from '../utils/chart'

export const PLOT_PAD = { left: 40, right: 14 }
const TOP = 12
const BOTTOM = 26
const MAX_DOTS = 60 // more points than this would merge into a thick line

/**
 * Line plot of [{ t, value }] (ascending, not empty) on a real time axis.
 * Periods without readings stay empty instead of being joined by a line.
 * Pointer, touch and arrow keys show single values.
 *
 * @param {[number, number]} domain - fixed time range; the data range when omitted
 * @param {number} now - for a one-day domain: marks the current time and labels the axis 0h-24h
 */
export default function TimePlot({ points, label, unit, bucket = '', stroke, fill, domain, now, height = 190 }) {
  const ref = useRef(null)
  const [width, setWidth] = useState(500)
  const [activeTime, setActiveTime] = useState(null)

  // Draw at the real pixel width so text keeps its size on every screen
  useEffect(() => {
    const observer = new window.ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width)
    })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])

  const show = (v) => `${(Math.round(v * 10) / 10).toLocaleString('vi-VN')} ${unit}`
  const latest = points[points.length - 1]
  const values = points.map((p) => p.value)
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)

  // A single point still needs a non-empty range around it
  const alone = points[0].t === latest.t
  const [from, to] = domain || (alone ? [latest.t - 60000, latest.t + 60000] : [points[0].t, latest.t])
  const plotWidth = Math.max(width - PLOT_PAD.left - PLOT_PAD.right, 50)
  const plotHeight = height - TOP - BOTTOM
  const baseline = TOP + plotHeight
  const right = PLOT_PAD.left + plotWidth
  const yTicks = valueTicks(minVal, maxVal)
  const yMin = yTicks[0]
  const yMax = yTicks[yTicks.length - 1]
  const x = (t) => PLOT_PAD.left + ((t - from) / (to - from)) * plotWidth
  const y = (v) => baseline - ((v - yMin) / (yMax - yMin)) * plotHeight

  const { segments, gaps } = splitAtGaps(points, BUCKET_MS[bucket])
  const line = (seg) => seg.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t)},${y(p.value)}`).join(' ')
  const area = (seg) =>
    `${line(seg)} L ${x(seg[seg.length - 1].t)},${baseline} L ${x(seg[0].t)},${baseline} Z`
  const dots = points.length <= MAX_DOTS ? points : segments.filter((s) => s.length === 1).flat()

  const xTicks = timeTicks(from, to, plotWidth < 340 ? 4 : 8)
  const tickStep = xTicks.length > 1 ? xTicks[1] - xTicks[0] : 60000

  const activeIndex = activeTime === null ? -1 : points.findIndex((p) => p.t === activeTime)
  const active = points[activeIndex]
  const selectNearest = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    const t = from + ((e.clientX - box.left - PLOT_PAD.left) / plotWidth) * (to - from)
    setActiveTime(points.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).t)
  }
  const handleKeyDown = (e) => {
    const start = activeIndex < 0 ? points.length : activeIndex
    const target = { ArrowLeft: start - 1, ArrowRight: start + 1, Home: 0, End: points.length - 1 }[e.key]
    if (e.key === 'Escape') setActiveTime(null)
    if (target === undefined) return
    e.preventDefault()
    setActiveTime(points[Math.min(Math.max(target, 0), points.length - 1)].t)
  }

  const summary =
    `${label}: ${points.length} điểm, từ ${formatPoint(points[0].t, bucket)} đến ${formatPoint(latest.t, bucket)}. ` +
    `Thấp nhất ${show(minVal)}, cao nhất ${show(maxVal)}, mới nhất ${show(latest.value)}.` +
    (gaps.length ? ` ${gaps.length} khoảng không có dữ liệu.` : '')

  return (
    <div ref={ref} className="relative">
      <svg
        role="img"
        aria-label={summary}
        tabIndex={0}
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block select-none touch-pan-y rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        onPointerMove={selectNearest}
        onPointerDown={selectNearest}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setActiveTime(null)}
        onKeyDown={handleKeyDown}
        onBlur={() => setActiveTime(null)}
      >
        {yTicks.map((v) => (
          <g key={v}>
            <line
              x1={PLOT_PAD.left}
              x2={right}
              y1={y(v)}
              y2={y(v)}
              className="stroke-zinc-800"
              strokeDasharray={v === yMin ? undefined : '3 3'}
            />
            <text x={PLOT_PAD.left - 8} y={y(v) + 4} textAnchor="end" fontSize="12" className="fill-zinc-400 tabular-nums">
              {v.toLocaleString('vi-VN')}
            </text>
          </g>
        ))}

        {xTicks.map((t) => {
          const px = x(t)
          const anchor = px < PLOT_PAD.left + 18 ? 'start' : px > right - 18 ? 'end' : 'middle'
          return (
            <g key={t}>
              <line x1={px} x2={px} y1={baseline} y2={baseline + 4} className="stroke-zinc-700" />
              <text x={px} y={height - 6} textAnchor={anchor} fontSize="12" className="fill-zinc-400 tabular-nums">
                {now ? `${Math.round((t - from) / 3600000)}h` : formatTick(t, tickStep)}
              </text>
            </g>
          )
        })}

        {gaps.map((g) => {
          const w = x(g.to) - x(g.from)
          const center = x(g.from) + w / 2
          return (
            <g key={g.from}>
              <rect x={x(g.from)} y={TOP} width={w} height={plotHeight} className="fill-zinc-800" fillOpacity="0.45" />
              {w > 72 && (
                <text textAnchor="middle" fontSize="12" className="fill-zinc-400">
                  <tspan x={center} y={TOP + plotHeight / 2}>
                    Mất dữ liệu
                  </tspan>
                  <tspan x={center} dy="16">
                    {formatDuration(g.to - g.from - (BUCKET_MS[bucket] || 0))}
                  </tspan>
                </text>
              )}
            </g>
          )
        })}

        {now && <line x1={x(now)} x2={x(now)} y1={TOP} y2={baseline} className="stroke-zinc-100" strokeWidth="2" />}

        {segments.map((seg) => (
          <g key={seg[0].t}>
            {fill && <path d={area(seg)} fill={fill} />}
            <path d={line(seg)} fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ))}
        {dots.map((p, i) => (
          <circle key={i} cx={x(p.t)} cy={y(p.value)} r="2" fill={stroke} />
        ))}
        <circle cx={x(latest.t)} cy={y(latest.value)} r="4" fill={stroke} />

        {active && (
          <g pointerEvents="none">
            <line x1={x(active.t)} x2={x(active.t)} y1={TOP} y2={baseline} className="stroke-zinc-500" />
            <circle cx={x(active.t)} cy={y(active.value)} r="5" fill={stroke} />
          </g>
        )}
      </svg>

      {active && (
        <div
          role="status"
          className="absolute top-0 z-10 pointer-events-none px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs shadow-lg whitespace-nowrap"
          style={{
            left: x(active.t),
            transform: `translateX(${x(active.t) > width / 2 ? 'calc(-100% - 10px)' : '10px'})`,
          }}
        >
          <div className="font-semibold text-zinc-100 tabular-nums">{show(active.value)}</div>
          <div className="text-zinc-400 tabular-nums">{formatPoint(active.t, bucket)}</div>
        </div>
      )}
    </div>
  )
}
