import React, { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import useGatewayRole from '../components/useGatewayRole'
import ReadOnlyBadge from '../components/ReadOnlyBadge'
import RelayTimeline, { LANE_COLUMNS } from '../components/RelayTimeline'
import TimePlot from '../components/TimePlot'
import { link as linkStyle } from '../components/styles'
import { NoGateway } from '../components/ui'
import { formatPoint } from '../utils/chart'
import { describeEvent, formatRunDay, upcomingRuns } from '../utils/dashboard'
import { plannedRuns, relayHistory } from '../utils/relayTimeline'
import { latestSensor, nameOfDevice, normalizeTelemetry, relayOf, withoutRelayAliases } from '../utils/telemetry'
import {
  getActiveGateway,
  gatewaysAPI,
  devicesAPI,
  eventsAPI,
  schedulesAPI,
  telemetryAPI,
} from '../api/client'

// The 4 hardware relay channels of the gateway
const RELAYS = [
  { id: 'relay_1', target: 'fan_01' },
  { id: 'relay_2', target: 'heater_01' },
  { id: 'relay_3', target: 'dehumidifier_01' },
  { id: 'relay_4', target: 'aux_01' },
]

const RANGES = [
  { id: 'recent', label: 'Gần đây', bucket: '' },
  { id: 'today', label: 'Hôm nay', bucket: '1h', days: 0 },
  { id: 'week', label: '7 ngày', bucket: '1h', days: 7 },
  { id: 'month', label: '30 ngày', bucket: '1d', days: 30 },
]

const METRICS = [
  { id: 'temp', label: 'Nhiệt độ', unit: '°C', color: 'var(--temp)' },
  { id: 'hum', label: 'Độ ẩm', unit: '%', color: 'var(--hum)' },
]

const EVENT_LEVELS = {
  warning: { className: 'text-amber-400', label: 'Cảnh báo' },
  error: { className: 'text-rose-400', label: 'Lỗi' },
}

const MAX_EVENTS = 200 // the most the API returns in one request
const ONLINE_WINDOW_MS = 300_000

const telemetryRows = (payload) =>
  Array.isArray(payload) ? payload : payload?.buckets || payload?.items || payload?.data || []

/** Local midnight `offset` days from today. */
const midnight = (offset = 0) => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime()
}

const toPoints = (series) => series.map((p) => ({ t: new Date(p.recorded_at).getTime(), value: p.value }))

const commandOf = (schedule) => String(schedule.action_command || '').toUpperCase()

function ListSection({ title, link, linkText, children }) {
  return (
    <section className="min-w-0">
      <div className="flex items-baseline justify-between gap-4 pb-2.5">
        <h2 className="text-[17px] font-semibold text-zinc-100">{title}</h2>
        <Link to={link} className={linkStyle}>
          {linkText}
        </Link>
      </div>
      {children}
    </section>
  )
}

function Dashboard() {
  const gatewayId = getActiveGateway()
  const { isViewer } = useGatewayRole()
  const [gateway, setGateway] = useState(null)
  const [devices, setDevices] = useState([])
  const [events, setEvents] = useState([])
  const [todayEvents, setTodayEvents] = useState(null) // null until loaded
  const [schedules, setSchedules] = useState([])
  const [chart, setChart] = useState(null) // { range, rows }
  const [liveRows, setLiveRows] = useState([]) // newest single readings, never averages
  const [liveSensor, setLiveSensor] = useState(null)
  const liveSensorId = useRef(null)
  const [range, setRange] = useState('today')
  const [metricId, setMetricId] = useState('temp')
  const [loadError, setLoadError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastRefreshed, setLastRefreshed] = useState(null)
  const lastRequest = useRef(0)

  const [relayStates, setRelayStates] = useState({}) // a missing key means the state is unknown
  const [relayPending, setRelayPending] = useState({})
  const [actionMessage, setActionMessage] = useState(null) // { text, isError }

  // Re-render once a minute for the clock and the "now" line
  const [, setMinute] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setMinute(Math.floor(Date.now() / 60000)), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (gatewayId) {
      loadData()
      const interval = setInterval(loadData, 20000)
      return () => clearInterval(interval)
    }
  }, [gatewayId, range])

  const loadData = async () => {
    if (!gatewayId) return
    const request = ++lastRequest.current
    const isOutdated = () => request !== lastRequest.current
    setRefreshing(true)
    try {
      const today = new Date(midnight()).toISOString()
      const [gwRes, devRes, eventRes, todayRes, schedRes] = await Promise.all([
        gatewaysAPI.get(gatewayId).catch(() => null),
        devicesAPI.list(gatewayId).catch(() => null),
        eventsAPI.list(gatewayId, { limit: 6 }).catch(() => null),
        eventsAPI.list(gatewayId, { from: today, limit: MAX_EVENTS }).catch(() => null),
        schedulesAPI.list(gatewayId).catch(() => null),
      ])
      if (isOutdated()) return

      // A failed request keeps what is on screen; showing zeros would look like real data
      const failed = !gwRes || !devRes || !eventRes || !todayRes || !schedRes
      setLoadError(failed)
      if (gwRes) setGateway(gwRes.data)
      if (eventRes) setEvents(eventRes.data || [])
      if (todayRes) setTodayEvents(todayRes.data || [])
      if (schedRes) setSchedules(schedRes.data || [])
      if (!failed) setLastRefreshed(Date.now())
      if (!devRes) return
      const devList = devRes.data || []
      setDevices(withoutRelayAliases(devList))

      // Resolve relay states from physical IDs (relay_1..4) and aliases via latest last_seen
      const latestByRelay = {}
      devList.forEach((d) => {
        const relayId = relayOf(d.device_id)
        if (!relayId || d.last_value === null || d.last_value === undefined) return
        const ts = (d.last_seen && new Date(d.last_seen).getTime()) || 0
        const prev = latestByRelay[relayId]
        if (!prev || ts >= prev.ts) latestByRelay[relayId] = { ts, value: Number(d.last_value) === 1 }
      })
      setRelayStates((prev) => ({
        ...prev,
        ...Object.fromEntries(Object.entries(latestByRelay).map(([id, entry]) => [id, entry.value])),
      }))

      // Chart the sensor that is actually reporting, not just the first one in the list
      const sensor = latestSensor(devList, liveSensorId.current)
      liveSensorId.current = sensor?.device_id ?? null
      setLiveSensor(sensor)
      if (!sensor) {
        setChart({ range, rows: [] })
        setLiveRows([])
        return
      }
      const { bucket, days } = RANGES.find((r) => r.id === range)
      const list = (params) => telemetryAPI.list(gatewayId, sensor.device_id, params)
      const [chartRes, liveRes] = await Promise.all([
        list(bucket ? { bucket, from: new Date(midnight(-days)).toISOString() } : { limit: 30 }),
        bucket ? list({ limit: 10 }) : null,
      ])
      if (isOutdated()) return
      const rows = telemetryRows(chartRes.data)
      setChart({ range, rows })
      setLiveRows(liveRes ? telemetryRows(liveRes.data) : rows)
    } catch (err) {
      console.error('Failed to load dashboard data:', err)
      if (!isOutdated()) setLoadError(true)
    } finally {
      if (!isOutdated()) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }

  // The switch and its timeline change at once and go back if the command fails
  const handleToggleRelay = async (relay) => {
    const previous = relayStates[relay.id]
    const next = !previous
    const verb = next ? 'bật' : 'tắt'
    const name = nameOfDevice(relay.id, devices).toLowerCase()
    const change = {
      id: `local-${Date.now()}`,
      event_type: 'relay_state_changed',
      device_id: relay.id,
      occurred_at: new Date().toISOString(),
      payload: { state: next ? 'ON' : 'OFF', reason: 'MANUAL_CMD' },
    }

    setRelayStates((prev) => ({ ...prev, [relay.id]: next }))
    setTodayEvents((prev) => prev && [change, ...prev])
    setRelayPending((prev) => ({ ...prev, [relay.id]: true }))
    setActionMessage(null)
    try {
      await devicesAPI.sendCommand(gatewayId, relay.target, next ? 'ON' : 'OFF')
      setActionMessage({ text: `Đã gửi lệnh ${verb} ${name}` })
      setTimeout(() => setActionMessage(null), 3500)
    } catch (err) {
      setRelayStates((prev) => ({ ...prev, [relay.id]: previous }))
      setTodayEvents((prev) => prev && prev.filter((e) => e.id !== change.id))
      setActionMessage({ text: `Không ${verb} được ${name}: ${err.message || 'không rõ lý do'}`, isError: true })
      setTimeout(() => setActionMessage(null), 6000)
    } finally {
      setRelayPending((prev) => ({ ...prev, [relay.id]: false }))
    }
  }

  if (!gatewayId) return <NoGateway />

  if (loading && !gateway) {
    return (
      <div className="max-w-6xl mx-auto animate-pulse" role="status" aria-label="Đang tải">
        <div className="h-7 w-48 bg-dark-900 rounded" />
        <div className="h-4 w-72 bg-dark-900 rounded mt-3" />
        <div className="h-64 bg-dark-900 rounded mt-10" />
        <div className="h-64 bg-dark-900 rounded mt-6" />
      </div>
    )
  }

  const now = Date.now()
  const dayStart = midnight()
  const dayEnd = midnight(1)

  const lastSeen = gateway?.lastSeen || gateway?.last_seen
  const lastSeenAt = lastSeen ? new Date(lastSeen).getTime() : null
  const isOnline = gateway?.status === 'online' && (!lastSeenAt || now - lastSeenAt <= ONLINE_WINDOW_MS)
  const firmware = gateway?.firmware_version || gateway?.firmwareVersion
  const onlineCount = devices.filter((d) => d.status === 'online').length

  // Big readings show nothing rather than the last value of a sensor that went silent
  const isLive = liveSensor?.status === 'online'
  const live = normalizeTelemetry(liveRows)
  const metric = METRICS.find((m) => m.id === metricId)
  const { bucket, days } = RANGES.find((r) => r.id === range)

  // Rows of the previous range must not be drawn on the axis of the new one
  const chartReady = chart?.range === range
  const points = chartReady ? toPoints(normalizeTelemetry(chart.rows)[metricId]) : []
  if (range === 'today') {
    // An hourly average is drawn at the start of its hour; end the line at the newest reading
    const newest = toPoints(live[metricId]).pop()
    if (newest && newest.t >= dayStart && newest.t > (points[points.length - 1]?.t ?? 0)) points.push(newest)
  }
  const domain =
    range === 'today'
      ? [dayStart, dayEnd]
      : bucket && points.length > 0
        ? [Math.min(midnight(-days), points[0].t), Math.max(now, points[points.length - 1].t)]
        : undefined

  const deviceName = (id) => nameOfDevice(id, devices)

  const runs = upcomingRuns(schedules, new Date(now), schedules.length)

  // With a full page of events, anything older than the last one is unknown
  const historyFrom =
    todayEvents?.length >= MAX_EVENTS
      ? Math.min(...todayEvents.map((e) => new Date(e.occurred_at).getTime()))
      : dayStart
  // Nothing is known about an offline gateway after it was last heard
  const historyTo = isOnline || !lastSeenAt ? now : lastSeenAt
  const lanes = RELAYS.map((relay) => {
    const isOn = relayStates[relay.id]
    return {
      ...relay,
      name: deviceName(relay.id),
      isOn,
      isPending: Boolean(relayPending[relay.id]),
      historyFrom,
      history:
        todayEvents && isOn !== undefined && historyTo > historyFrom
          ? relayHistory(
              todayEvents.filter((e) => relayOf(e.device_id) === relay.id),
              isOn,
              historyFrom,
              historyTo
            )
          : null,
      plans: plannedRuns(
        runs
          .filter(({ schedule }) => relayOf(schedule.target_device_id) === relay.id)
          .filter(({ schedule }) => ['ON', 'OFF'].includes(commandOf(schedule)))
          .map(({ schedule, run }) => ({ t: run.getTime(), command: commandOf(schedule) })),
        dayEnd
      ),
      onToggle: () => handleToggleRelay(relay),
    }
  })

  const scheduleText = (s) => {
    const device = s.target_device_id && deviceName(s.target_device_id).toLowerCase()
    const verb = { ON: 'Bật', OFF: 'Tắt' }[commandOf(s)]
    const action = device && verb ? `${verb} ${device}` : ''
    return { main: s.title || action || 'Không có tiêu đề', detail: s.title ? action : '' }
  }

  return (
    <div className="max-w-6xl mx-auto text-[15px] leading-normal">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-zinc-100 truncate">{gateway?.name || gatewayId}</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {isOnline ? (
              'Đang kết nối'
            ) : (
              <span className="font-medium text-rose-400">
                Mất kết nối{lastSeenAt ? ` từ ${formatPoint(lastSeenAt, '', now)}` : ''}
              </span>
            )}
            {' · '}
            {devices.length ? `${onlineCount}/${devices.length} thiết bị trực tuyến` : 'Chưa có thiết bị'}
            {firmware && ` · Firmware ${firmware}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {isViewer && <ReadOnlyBadge />}
          <div className="lg:text-right">
            <p className="text-zinc-100 first-letter:uppercase">
              {new Date(now).toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' })}
              <span className="font-semibold tabular-nums ml-2">{formatPoint(now, '', now)}</span>
            </p>
            {lastRefreshed && (
              <p className="text-[13px] text-zinc-400 tabular-nums">
                Cập nhật lúc {new Date(lastRefreshed).toLocaleTimeString('vi-VN')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={loadData}
            disabled={refreshing}
            className="w-10 h-10 flex items-center justify-center rounded-lg border border-zinc-700 text-zinc-400 hover:text-zinc-100 hover:bg-dark-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            aria-label="Làm mới dữ liệu"
            title="Làm mới dữ liệu"
          >
            <ArrowPathIcon className={`w-5 h-5 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} />
          </button>
        </div>
      </header>

      {loadError && (
        <p role="alert" className="mt-5 px-4 py-2.5 rounded-lg text-sm bg-amber-500/10 text-amber-300">
          Không tải được một phần dữ liệu. Số liệu bên dưới có thể đã cũ; trang tự thử lại sau 20 giây.
        </p>
      )}

      <section aria-label="Nhiệt độ và độ ẩm" className={`mt-8 grid ${LANE_COLUMNS} gap-y-5`}>
        <div>
          <div role="group" aria-label="Số đo trên biểu đồ" className="flex lg:flex-col items-start gap-x-8 gap-y-5">
            {METRICS.map((m) => {
              const selected = m.id === metricId
              const newest = isLive ? live[m.id][live[m.id].length - 1] : null
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setMetricId(m.id)}
                  className={`text-left border-b-[3px] pb-1.5 transition-colors rounded-t focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    selected ? 'border-current' : 'border-transparent text-zinc-400 hover:text-zinc-100'
                  }`}
                  style={selected ? { color: m.color } : undefined}
                >
                  <span className="block">{m.label}</span>
                  <span className="block text-[44px] lg:text-[52px] leading-[1.1] font-medium tabular-nums whitespace-nowrap">
                    {newest ? newest.value.toLocaleString('vi-VN', { maximumFractionDigits: 1 }) : '—'}
                    {newest && <span className="text-2xl ml-1">{m.unit}</span>}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="mt-3 text-[13px] text-zinc-400 lg:pr-4">
            {!liveSensor ? 'Chưa có cảm biến' : isLive ? liveSensor.name : `${liveSensor.name} mất kết nối`}
          </p>
        </div>

        <div className="min-w-0 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 mb-2 lg:pl-10">
            <div role="group" aria-label="Khoảng thời gian" className="flex gap-1 -ml-2.5">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={range === r.id}
                  onClick={() => setRange(r.id)}
                  className={`px-2.5 py-1.5 rounded-md text-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    range === r.id
                      ? 'bg-dark-900 text-zinc-100 font-medium'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-dark-900/60'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <span className="text-[13px] text-zinc-400">
              {{ '1h': 'Trung bình mỗi giờ', '1d': 'Trung bình mỗi ngày' }[bucket] || 'Từng lần đo'}
            </span>
          </div>
          <div className="lg:mr-16 min-h-[240px]">
            {points.length > 0 ? (
              <TimePlot
                key={`${range}-${metricId}`}
                points={points}
                label={metric.label}
                unit={metric.unit}
                bucket={bucket}
                stroke={metric.color}
                domain={domain}
                now={range === 'today' ? now : undefined}
                height={240}
              />
            ) : (
              <p className="h-[240px] flex items-center justify-center text-center px-6 rounded-lg bg-dark-900 text-sm text-zinc-400">
                {chartReady || loadError
                  ? 'Chưa có số đo nào trong khoảng này. Biểu đồ sẽ hiện khi cảm biến gửi dữ liệu.'
                  : 'Đang tải số đo…'}
              </p>
            )}
          </div>
        </div>
      </section>

      <div className="mt-8">
        <RelayTimeline
          lanes={lanes}
          dayStart={dayStart}
          dayEnd={dayEnd}
          now={now}
          isStale={!isOnline}
          readOnly={isViewer}
        />
      </div>

      <div className="mt-12 grid lg:grid-cols-2 gap-x-14 gap-y-10">
        <ListSection title="Sắp chạy" link="/schedules" linkText={`Tất cả lịch (${schedules.length})`}>
          {runs.length === 0 ? (
            <p className="py-4 border-t border-zinc-800 text-zinc-400">
              {schedules.length === 0
                ? 'Chưa có lịch nào. Tạo lịch để tự bật tắt thiết bị hoặc đặt báo thức.'
                : 'Không có lịch nào sắp chạy: các lịch hiện có đều đã tắt hoặc đã qua.'}
            </p>
          ) : (
            <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
              {runs.slice(0, 5).map(({ schedule, run }) => {
                const { main, detail } = scheduleText(schedule)
                return (
                  <li key={schedule.id} className="flex items-baseline gap-4 py-2.5">
                    <time dateTime={run.toISOString()} className="w-12 flex-shrink-0 font-medium text-zinc-100">
                      {formatPoint(run.getTime(), '', run.getTime())}
                    </time>
                    <span className="flex-1 min-w-0 text-zinc-100">
                      {main}
                      {detail && <span className="block text-[13px] text-zinc-400">{detail}</span>}
                    </span>
                    <span className="text-sm text-zinc-400 whitespace-nowrap">{formatRunDay(run, new Date(now))}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </ListSection>

        <ListSection title="Vừa xảy ra" link="/events" linkText="Tất cả sự kiện">
          {events.length === 0 ? (
            <p className="py-4 border-t border-zinc-800 text-zinc-400">
              Chưa có sự kiện. Lệnh điều khiển và cảnh báo sẽ xuất hiện tại đây.
            </p>
          ) : (
            <ul className="divide-y divide-zinc-800 border-t border-zinc-800">
              {events.map((event) => {
                const { level, label } = describeEvent(event.event_type, event.payload)
                const flag = EVENT_LEVELS[level]
                const at = new Date(event.occurred_at)
                return (
                  <li key={event.id} className="flex items-baseline gap-4 py-2.5">
                    <time
                      dateTime={event.occurred_at}
                      title={at.toLocaleString('vi-VN')}
                      className="w-12 flex-shrink-0 font-medium text-zinc-100"
                    >
                      {formatPoint(at.getTime(), '', now)}
                    </time>
                    <span className="flex-1 min-w-0 text-zinc-100">
                      {label}
                      {event.device_id && (
                        <span className="block text-[13px] text-zinc-400">{deviceName(event.device_id)}</span>
                      )}
                    </span>
                    {flag && <span className={`text-sm font-medium whitespace-nowrap ${flag.className}`}>{flag.label}</span>}
                  </li>
                )
              })}
            </ul>
          )}
        </ListSection>
      </div>

      {/* Stays in view while scrolling, so a phone user sees the result of the switch */}
      <div role="status" className="sticky bottom-0 z-10 flex justify-center pointer-events-none">
        {actionMessage && (
          <p
            className={`px-4 py-2.5 rounded-lg text-sm font-medium text-white shadow-lg ${
              actionMessage.isError ? 'bg-rose-500' : 'bg-zinc-200'
            }`}
          >
            {actionMessage.text}
          </p>
        )}
      </div>
    </div>
  )
}

export default Dashboard
