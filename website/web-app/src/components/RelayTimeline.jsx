import React from 'react'
import { formatDuration, formatPoint } from '../utils/chart'
import { describeEvent } from '../utils/dashboard'
import { PLOT_PAD } from './TimePlot'
import { Switch } from './ui'

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24]
// Same columns as the chart row above, so one hour is at the same place in both
export const LANE_COLUMNS = 'lg:grid-cols-[13rem_minmax(0,1fr)_4rem]'
const inset = { left: PLOT_PAD.left, right: PLOT_PAD.right }

const clock = (t) => formatPoint(t, '', t)

function laneNote({ isOn, history, historyFrom, dayStart, isStale }) {
  if (isOn === undefined) return 'Chưa có trạng thái'
  if (isStale) return `Lần cuối ghi nhận: ${isOn ? 'bật' : 'tắt'}`
  const state = isOn ? 'Bật' : 'Tắt'
  if (!history || history.incomplete) return `Đang ${state.toLowerCase()}`
  if (history.since) return `${state} từ ${clock(history.since)}${history.reason ? `, ${history.reason}` : ''}`
  if (historyFrom > dayStart) return `${state} từ trước ${clock(historyFrom)}`
  return isOn ? 'Bật từ trước hôm nay' : 'Hôm nay chưa bật'
}

function laneSummary(name, history, plans) {
  const parts = [
    ...(history?.runs || []).map((r) => `bật ${clock(r.from)} đến ${clock(r.to)}`),
    ...(history?.blocked || []).map((b) => `${clock(b.t)} ${describeEvent(b.type).label.toLowerCase()}`),
    ...plans.map((p) =>
      p.to
        ? `sẽ bật ${clock(p.from)} đến ${clock(p.to)}`
        : `sẽ ${p.command === 'ON' ? 'bật' : 'tắt'} lúc ${clock(p.from)}`
    ),
  ]
  return `${name} hôm nay: ${parts.length ? parts.join('; ') : 'không có hoạt động'}`
}

/**
 * One row per relay over today's 00:00-24:00: when it was on, what was refused, what is scheduled.
 *
 * @param {Array} lanes - [{ id, name, isOn, isPending, history, historyFrom, plans, onToggle }];
 *   `history` comes from relayHistory() and is null while unknown
 * @param {boolean} isStale - the gateway is offline, so states are only the last known ones
 */
export default function RelayTimeline({ lanes, dayStart, dayEnd, now, isStale, readOnly }) {
  const pct = (t) => `${((t - dayStart) / (dayEnd - dayStart)) * 100}%`
  const width = (from, to) => `max(${((to - from) / (dayEnd - dayStart)) * 100}%, 3px)`

  return (
    <section aria-labelledby="relay-heading">
      <div className={`grid ${LANE_COLUMNS} items-end pb-2`}>
        <h2 id="relay-heading" className="text-[17px] font-semibold text-zinc-100">
          Rơ-le hôm nay
        </h2>
        <div className="relative h-5 mt-3 lg:mt-0" aria-hidden="true">
          <div className="absolute inset-y-0" style={inset}>
            {HOURS.map((h) => (
              <span
                key={h}
                className={`absolute -translate-x-1/2 text-xs text-zinc-400 tabular-nums ${
                  h % 6 ? 'hidden sm:inline' : ''
                }`}
                style={{ left: `${(h / 24) * 100}%` }}
              >
                {h}h
              </span>
            ))}
          </div>
        </div>
      </div>

      <ul className="border-b border-zinc-800">
        {lanes.map(({ id, name, isOn, isPending, history, historyFrom, plans, onToggle }) => (
          <li
            key={id}
            className={`grid grid-cols-[minmax(0,1fr)_auto] ${LANE_COLUMNS} items-center border-t border-zinc-800 py-2 lg:py-0 lg:min-h-[4.25rem]`}
          >
            <div className="min-w-0 pr-3">
              <h3 className="text-[15px] font-medium text-zinc-100">{name}</h3>
              <p className="text-[13px] text-zinc-400">
                {isPending ? 'Đang gửi lệnh…' : laneNote({ isOn, history, historyFrom, dayStart, isStale })}
              </p>
            </div>

            <div
              role="img"
              aria-label={laneSummary(name, history, plans)}
              className="relative order-last lg:order-none col-span-2 lg:col-span-1 h-9 lg:h-full"
            >
              <div className="absolute inset-y-0" style={inset}>
                <div className="absolute inset-x-0 top-1/2 h-px bg-zinc-800" />
                {(history?.runs || []).map((r) => (
                  <div
                    key={r.from}
                    title={`Bật ${clock(r.from)}–${clock(r.to)} (${formatDuration(r.to - r.from)})`}
                    className="absolute top-1/2 -translate-y-1/2 h-6 rounded bg-emerald-500"
                    style={{ left: pct(r.from), width: width(r.from, r.to) }}
                  />
                ))}
                {plans.map((p) =>
                  p.to ? (
                    <div
                      key={p.from}
                      title={`Sẽ bật ${clock(p.from)}–${clock(p.to)}`}
                      className="absolute top-1/2 -translate-y-1/2 h-6 rounded border-2 border-dashed border-emerald-500 bg-dark-950"
                      style={{ left: pct(p.from), width: width(p.from, p.to) }}
                    />
                  ) : (
                    <div
                      key={p.from}
                      className={`absolute top-1/2 -translate-y-1/2 h-6 flex items-center px-1.5 border-dashed border-emerald-500 bg-dark-950 text-xs text-zinc-300 whitespace-nowrap ${
                        p.from - dayStart > (dayEnd - dayStart) * 0.75 ? '-translate-x-full border-r-2' : 'border-l-2'
                      }`}
                      style={{ left: pct(p.from) }}
                    >
                      {p.command === 'ON' ? 'Bật' : 'Tắt'} {clock(p.from)}
                    </div>
                  )
                )}
                <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-zinc-100" style={{ left: pct(now) }} />
                {(history?.blocked || []).map((b) => (
                  <div
                    key={b.t}
                    title={`${clock(b.t)} ${describeEvent(b.type).label}`}
                    className="absolute top-1/2 w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 border-2 border-dark-950"
                    style={{ left: pct(b.t) }}
                  />
                ))}
              </div>
            </div>

            <div className="justify-self-end">
              <Switch name={name} isOn={Boolean(isOn)} isPending={isPending} readOnly={readOnly} onToggle={onToggle} />
            </div>
          </li>
        ))}
      </ul>

      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-[13px] text-zinc-400">
        <li className="flex items-center gap-2">
          <span className="w-5 h-3 rounded-sm bg-emerald-500" /> Đã bật
        </li>
        <li className="flex items-center gap-2">
          <span className="w-5 h-3 rounded-sm border-2 border-dashed border-emerald-500" /> Theo lịch
        </li>
        <li className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Lệnh bị chặn hoặc hoãn
        </li>
        <li className="flex items-center gap-2">
          <span className="w-0.5 h-3.5 bg-zinc-100" /> Bây giờ, {clock(now)}
        </li>
      </ul>
    </section>
  )
}
