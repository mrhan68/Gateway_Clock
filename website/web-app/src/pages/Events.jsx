import React, { useState, useEffect, useCallback } from 'react'
import { btnPrimary, btnSecondary, checkbox, heading, input, link, list, note } from '../components/styles'
import { EmptyState, Field, LoadingRows, NoGateway, Page, PageHeader, Tabs } from '../components/ui'
import { getActiveGateway, eventsAPI, devicesAPI } from '../api/client'
import { describeEvent } from '../utils/dashboard'
import { switchReason } from '../utils/relayTimeline'
import { nameOfDevice } from '../utils/telemetry'

const LEVELS = {
  warning: { className: 'text-amber-400', label: 'Cảnh báo' },
  error: { className: 'text-rose-400', label: 'Lỗi' },
}

const QUICK_FILTERS = [
  { id: '', label: 'Tất cả' },
  { id: 'relay_state_changed', label: 'Rơ-le' },
  { id: 'command_ack', label: 'Kết quả lệnh' },
  { id: 'rule_executed', label: 'Quy tắc' },
  { id: 'schedule_triggered', label: 'Lịch' },
  { id: 'alarm_triggered', label: 'Báo thức' },
  { id: 'error', label: 'Lỗi' },
]

/** The payload as an object when it holds JSON, else as it came; null when there is none. */
function parsePayload(payload) {
  if (typeof payload !== 'string') return payload ?? null
  try {
    return JSON.parse(payload)
  } catch {
    return payload || null
  }
}

function summarize(event, payload) {
  if (!payload) return ''
  if (typeof payload !== 'object') return String(payload)
  if (event.event_type === 'relay_state_changed') return switchReason({ payload }) || payload.reason || ''
  if (payload.message) return payload.message
  if (payload.command) return `lệnh ${payload.command}`
  if (payload.action_command) return `lệnh ${payload.action_command}`
  if (payload.rule_id) return `quy tắc số ${payload.rule_id}`
  if (payload.target_device_id) return `thiết bị ${payload.target_device_id}`
  return Object.entries(payload)
    .slice(0, 2)
    .map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
    .join(', ')
}

function Events() {
  const gatewayId = getActiveGateway()
  const [devices, setDevices] = useState([]) // only used for names
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [copiedId, setCopiedId] = useState(null)

  const [filters, setFilters] = useState({
    type: '',
    from: '',
    to: '',
    limit: 50,
  })

  useEffect(() => {
    if (!gatewayId) return
    devicesAPI
      .list(gatewayId)
      .then((res) => setDevices(res.data || []))
      .catch(console.error)
  }, [gatewayId])

  const fetchEvents = useCallback(
    async (targetGatewayId, currentFilters, offset = 0, isAppend = false) => {
      if (!targetGatewayId) return
      setLoading(true)
      setError(null)

      try {
        const params = {
          limit: currentFilters.limit || 50,
          offset,
        }
        if (currentFilters.type && currentFilters.type.trim()) {
          params.type = currentFilters.type.trim()
        }
        if (currentFilters.from) {
          const fromDate = new Date(currentFilters.from)
          if (!isNaN(fromDate.getTime())) {
            params.from = fromDate.toISOString()
          }
        }
        if (currentFilters.to) {
          const toDate = new Date(currentFilters.to)
          if (!isNaN(toDate.getTime())) {
            params.to = toDate.toISOString()
          }
        }

        const res = await eventsAPI.list(targetGatewayId, params)
        const data = res.data || []

        if (isAppend) {
          setEvents((prev) => [...prev, ...data])
        } else {
          setEvents(data)
        }

        setHasMore(data.length >= (currentFilters.limit || 50))
      } catch (err) {
        console.error('Failed to load events:', err)
        setError(err?.message || 'Không thể tải nhật ký sự kiện từ máy chủ')
      } finally {
        setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    if (gatewayId) {
      fetchEvents(gatewayId, filters, 0, false)
    }
  }, [gatewayId, fetchEvents])

  useEffect(() => {
    if (!autoRefresh || !gatewayId) return
    const interval = setInterval(() => {
      fetchEvents(gatewayId, filters, 0, false)
    }, 10000)
    return () => clearInterval(interval)
  }, [autoRefresh, gatewayId, filters, fetchEvents])

  const handleFilterChange = (e) => {
    setFilters((prev) => ({ ...prev, [e.target.name]: e.target.value }))
  }

  const handleApplyFilters = () => {
    fetchEvents(gatewayId, filters, 0, false)
  }

  const handleQuickFilter = (type) => {
    const updated = { ...filters, type }
    setFilters(updated)
    fetchEvents(gatewayId, updated, 0, false)
  }

  const handleClearFilters = () => {
    const reset = { type: '', from: '', to: '', limit: 50 }
    setFilters(reset)
    fetchEvents(gatewayId, reset, 0, false)
  }

  const handleLoadMore = () => {
    fetchEvents(gatewayId, filters, events.length, true)
  }

  const handleCopyJson = (eventId, jsonText) => {
    if (typeof window !== 'undefined' && window.navigator?.clipboard) {
      window.navigator.clipboard.writeText(jsonText)
      setCopiedId(eventId)
      setTimeout(() => setCopiedId(null), 2000)
    }
  }

  if (!gatewayId) return <NoGateway />

  const hasFilter = Boolean(filters.type || filters.from || filters.to)
  const days = []
  events.forEach((event) => {
    const day = new Date(event.occurred_at).toDateString()
    if (days[days.length - 1]?.day !== day) days.push({ day, items: [] })
    days[days.length - 1].items.push(event)
  })
  const dayTitle = (day) => {
    const date = new Date(day)
    if (day === new Date().toDateString()) return 'Hôm nay'
    return date.toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })
  }

  const renderEvent = (event) => {
    const payload = parsePayload(event.payload)
    const { level, label } = describeEvent(event.event_type, payload)
    const flag = LEVELS[level]
    const json = payload === null ? '' : typeof payload === 'object' ? JSON.stringify(payload, null, 2) : String(payload)
    return (
      <li key={event.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-baseline gap-x-4 py-3">
        <time dateTime={event.occurred_at} className="font-medium text-zinc-100">
          {new Date(event.occurred_at).toLocaleTimeString('vi-VN')}
        </time>
        <div className="min-w-0">
          <h3 className="text-zinc-100 [overflow-wrap:anywhere]">{label}</h3>
          <p className={`${note} break-words`}>
            {[event.device_id ? nameOfDevice(event.device_id, devices) : 'Toàn hệ thống', summarize(event, payload)]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {json && (
            <details className="mt-1">
              <summary className="cursor-pointer w-fit text-[13px] text-emerald-400 hover:underline underline-offset-4 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
                Dữ liệu gốc
              </summary>
              <div className="mt-2 rounded-lg bg-dark-900 p-3">
                <pre className="text-[13px] font-mono text-zinc-200 overflow-x-auto max-h-48">{json}</pre>
                <button type="button" onClick={() => handleCopyJson(event.id, json)} className={`${link} mt-2`}>
                  {copiedId === event.id ? 'Đã sao chép' : 'Sao chép'}
                </button>
              </div>
            </details>
          )}
        </div>
        {flag && <span className={`text-sm font-medium ${flag.className}`}>{flag.label}</span>}
      </li>
    )
  }

  return (
    <Page>
      <PageHeader
        title="Sự kiện"
        summary={events.length > 0 && `${events.length} sự kiện đã tải, mới nhất trước`}
        onRefresh={() => fetchEvents(gatewayId, filters, 0, false)}
        refreshing={loading}
      >
        <label className="flex items-center gap-2.5 text-sm text-zinc-200 px-1">
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={(e) => setAutoRefresh(e.target.checked)}
            className={checkbox}
          />
          Tự làm mới mỗi 10 giây
        </label>
      </PageHeader>

      <Tabs label="Loại sự kiện" value={filters.type} onChange={handleQuickFilter} options={QUICK_FILTERS} />

      <details className="mt-2 mb-7">
        <summary className="cursor-pointer w-fit py-1 text-sm text-emerald-400 hover:underline underline-offset-4 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
          Lọc theo thời gian hoặc mã
        </summary>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleApplyFilters()
          }}
          className="mt-3 grid sm:grid-cols-2 lg:grid-cols-4 gap-4 rounded-lg bg-dark-900 p-4"
        >
          <Field label="Từ lúc">
            <input name="from" type="datetime-local" value={filters.from} onChange={handleFilterChange} className={input} />
          </Field>
          <Field label="Đến lúc">
            <input name="to" type="datetime-local" value={filters.to} onChange={handleFilterChange} className={input} />
          </Field>
          <Field label="Mã loại sự kiện">
            <input
              name="type"
              type="text"
              placeholder="command_ack"
              value={filters.type}
              onChange={handleFilterChange}
              className={input}
              spellCheck={false}
            />
          </Field>
          <Field label="Số sự kiện mỗi lần tải">
            <select name="limit" value={filters.limit} onChange={handleFilterChange} className={input}>
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
            <button type="submit" disabled={loading} className={btnPrimary}>
              Áp dụng
            </button>
            <button type="button" onClick={handleClearFilters} disabled={loading} className={btnSecondary}>
              Đặt lại
            </button>
          </div>
        </form>
      </details>

      {error && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300"
        >
          {error}
          <button
            type="button"
            onClick={() => fetchEvents(gatewayId, filters, 0, false)}
            className="font-medium underline underline-offset-4"
          >
            Thử lại
          </button>
        </div>
      )}

      {loading && events.length === 0 ? (
        <LoadingRows count={6} />
      ) : events.length === 0 ? (
        !error && (
          <EmptyState
            title={hasFilter ? 'Không có sự kiện nào khớp' : 'Chưa có sự kiện'}
            action={
              hasFilter && (
                <button type="button" onClick={handleClearFilters} className={btnSecondary}>
                  Xóa bộ lọc
                </button>
              )
            }
          >
            {hasFilter
              ? 'Thử chọn loại khác hoặc nới khoảng thời gian.'
              : 'Kết quả lệnh, quy tắc, lịch và cảnh báo của gateway sẽ hiện ở đây.'}
          </EmptyState>
        )
      ) : (
        <div className="space-y-8">
          {days.map(({ day, items }) => (
            <section key={day}>
              <h2 className={`${heading} mb-2.5 first-letter:uppercase`}>{dayTitle(day)}</h2>
              <ul className={list}>{items.map(renderEvent)}</ul>
            </section>
          ))}
          {hasMore && (
            <button type="button" onClick={handleLoadMore} disabled={loading} className={btnSecondary}>
              {loading ? 'Đang tải…' : `Tải thêm ${filters.limit} sự kiện`}
            </button>
          )}
        </div>
      )}
    </Page>
  )
}

export default Events
