/* global URL, setTimeout */
/**
 * In-memory mock of the backend REST API, used only by `npm run dev:mock`.
 * Nothing here is imported by src/, so it never reaches the production build.
 *
 * Each sample gateway shows one situation; switch between them in the sidebar:
 *   mock-home     normal use, with gaps in the readings and failed commands
 *   mock-offline  gateway and sensor stopped reporting
 *   mock-empty    new gateway without devices, schedules or events
 */
const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const ago = (ms) => new Date(Date.now() - ms).toISOString()

const RELAYS = [
  ['relay_1', 'fan_01', 'Quạt thông gió'],
  ['relay_2', 'heater_01', 'Sưởi nhiệt'],
  ['relay_3', 'dehumidifier_01', 'Máy hút ẩm'],
  ['relay_4', 'aux_01', 'Còi báo động'],
]
const relayOf = (id) => RELAYS.find(([relay, alias]) => id === relay || id === alias)?.[0]

function seed() {
  const device = (id, device_id, name, extra) => ({
    id,
    device_id,
    name,
    protocol: 'ble',
    mac_address: null,
    mqtt_topic: null,
    capabilities: [],
    created_at: ago(40 * DAY),
    ...extra,
  })
  const relays = (base, on, seenAgo, status) =>
    RELAYS.map(([relay, , name], i) =>
      device(base + i, relay, name, {
        device_type: 'actuator',
        protocol: 'relay',
        status,
        seenAgo,
        last_value: on.includes(relay) ? 1 : 0,
      })
    )
  const schedule = (id, type, hour, minute, extra) => ({
    id,
    type,
    hour,
    minute,
    repeat_days: null,
    one_time_date: null,
    enabled: true,
    target_device_id: null,
    action_command: null,
    title: null,
    buzzer: false,
    created_at: ago(20 * DAY),
    updated_at: ago(2 * DAY),
    ...extra,
  })
  const event = (id, event_type, device_id, agoMs, message) => ({
    id,
    event_type,
    device_id,
    payload: message ? { message } : null,
    occurred_at: ago(agoMs),
    synced_at: ago(agoMs),
  })

  // Relay changes at fixed times of today; those still in the future are left out
  const midnight = new Date().setHours(0, 0, 0, 0)
  const changes = [
    ['relay_3', 80, 'OFF', 'RULE_TRIGGER'],
    ['relay_2', 270, 'ON', 'RULE_TRIGGER'],
    ['relay_2', 390, 'OFF', 'RULE_TRIGGER'],
    ['relay_1', 552, 'ON', 'RULE_TRIGGER'],
  ]
    .map(([device_id, minute, state, reason], i) => {
      const at = midnight + minute * MIN
      return { ...event(300 + i, 'relay_state_changed', device_id, Date.now() - at), payload: { state, reason } }
    })
    .filter((e) => new Date(e.occurred_at) <= new Date())

  return {
    'mock-home': {
      gateway: { id: 'mock-home', name: 'Nhà mẫu', status: 'online', firmware_version: '2.4.0', timezone: 'ICT-7', role: 'owner' },
      devices: [
        device(1, 'sim-living', 'Cảm biến phòng khách', {
          device_type: 'sensor',
          status: 'online',
          seenAgo: 8 * SEC,
          last_value: climate(Date.now() - 8 * SEC).temp,
          mac_address: '02:00:00:00:00:01',
          capabilities: ['temperature', 'humidity'],
        }),
        device(2, 'sim-bedroom', 'Cảm biến phòng ngủ', {
          device_type: 'sensor',
          status: 'offline',
          seenAgo: 5 * HOUR,
          last_value: climate(Date.now() - 5 * HOUR).temp,
          mac_address: '02:00:00:00:00:02',
          capabilities: ['temperature', 'humidity'],
        }),
        ...relays(10, ['relay_1'], 30 * SEC, 'online'),
      ],
      schedules: [
        schedule(1, 'automation', 6, 30, { title: 'Tắt sưởi buổi sáng', target_device_id: 'heater_01', action_command: 'OFF', repeat_days: 'MON,TUE,WED,THU,FRI' }),
        schedule(2, 'alarm', 7, 0, { title: 'Báo thức đi học', buzzer: true, repeat_days: 'MON,TUE,WED,THU,FRI,SAT,SUN', enabled: false }),
        schedule(3, 'automation', 22, 15, { title: 'Bật quạt thông gió ban đêm cho phòng khách', target_device_id: 'fan_01', action_command: 'ON', repeat_days: 'MON,TUE,WED,THU,FRI,SAT,SUN' }),
        schedule(4, 'alarm', 5, 45, { title: 'Dậy tập thể dục', buzzer: true, repeat_days: 'SAT,SUN' }),
        schedule(5, 'automation', 13, 0, { title: 'Hút ẩm buổi trưa', target_device_id: 'dehumidifier_01', action_command: 'ON', repeat_days: 'MON,TUE,WED,THU,FRI,SAT,SUN' }),
        schedule(6, 'automation', 14, 30, { title: 'Dừng hút ẩm', target_device_id: 'dehumidifier_01', action_command: 'OFF', repeat_days: 'MON,TUE,WED,THU,FRI,SAT,SUN' }),
      ],
      events: [
        event(107, 'safety_interlock', 'heater_01', 14 * MIN, 'Command REJECTED: Device heater_01 state=ON error_code=3'),
        event(105, 'compressor_dwell_lock', 'dehumidifier_01', 2 * HOUR, 'Command REJECTED: Device dehumidifier_01 error_code=4'),
        event(104, 'device_disconnected', 'sim-bedroom', 5 * HOUR),
        event(103, 'telemetry_batch_backfill', null, 9 * HOUR),
        event(102, 'alarm_triggered', null, 26 * HOUR, 'Alarm triggered: Báo thức'),
        event(101, 'custom_event_from_new_firmware', 'relay_4', 50 * HOUR),
        ...changes,
      ].sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at)),
      rules: [
        { id: 1, sensor_device_id: 'sim-living', metric: 'temperature', condition_type: 'gt', threshold: 30, hysteresis: 0.5, cooldown_s: 60, target_device_id: 'fan_01', action_command: 'ON', enabled: true, created_at: ago(15 * DAY) },
        { id: 2, sensor_device_id: 'sim-living', metric: 'humidity', condition_type: 'gt', threshold: 75, hysteresis: 3, cooldown_s: 120, target_device_id: 'dehumidifier_01', action_command: 'ON', enabled: false, created_at: ago(12 * DAY) },
      ],
      alerts: [
        { id: 1, type: 'sensor_offline', severity: 'warning', status: 'open', device_id: 'sim-bedroom', value: null, message: "Sensor 'sim-bedroom' has sent no data for more than 5 min", opened_at: ago(5 * HOUR), closed_at: null },
        { id: 2, type: 'threshold', severity: 'critical', status: 'closed', device_id: 'sim-living', value: 31.2, message: 'sim-living temperature 31.2 > 30', opened_at: ago(30 * HOUR), closed_at: ago(28 * HOUR) },
      ],
      'alert-rules': [
        { id: 1, device_id: 'sim-living', metric: 'temperature', condition: 'gt', threshold: 30, hysteresis: 0.5, close_delay_s: 60, severity: 'critical', enabled: true },
        { id: 2, device_id: 'sim-bedroom', metric: 'humidity', condition: 'lt', threshold: 40, hysteresis: 2, close_delay_s: 120, severity: 'info', enabled: false },
      ],
      discovered: [{ mac_address: '02:00:00:00:00:09', name: 'sim-kitchen', temperature: 27.6, humidity: 58, rssi: -67, last_seen: ago(20 * SEC) }],
      members: [{ user_id: 7, username: 'nguoi-xem', role: 'viewer' }],
    },
    'mock-offline': {
      gateway: { id: 'mock-offline', name: 'Gateway mất kết nối', status: 'offline', firmware_version: null, timezone: 'ICT-7', role: 'owner', seenAgo: 3 * HOUR },
      devices: [
        device(20, 'sim-garage', 'Cảm biến nhà kho', {
          device_type: 'sensor',
          status: 'offline',
          seenAgo: 3 * HOUR,
          last_value: climate(Date.now() - 3 * HOUR).temp,
          capabilities: ['temperature', 'humidity'],
        }),
        ...relays(30, [], 3 * HOUR, 'offline'),
      ],
      schedules: [],
      events: [event(201, 'device_disconnected', 'sim-garage', 3 * HOUR)],
      rules: [],
      alerts: [],
      'alert-rules': [],
      members: [],
    },
    'mock-empty': {
      gateway: { id: 'mock-empty', name: 'Gateway mới', status: 'online', firmware_version: '2.4.0', timezone: 'ICT-7', role: 'owner' },
      devices: [],
      schedules: [],
      events: [],
      rules: [],
      alerts: [],
      'alert-rules': [],
      members: [],
    },
  }
}

// Smooth daily curve plus small, repeatable noise, so a reload shows the same shape.
const noise = (n) => Math.sin(n * 12.9898) * 0.5 + Math.sin(n * 4.1414) * 0.5
function climate(t) {
  const phase = ((t % DAY) / DAY) * 2 * Math.PI
  const n = Math.floor(t / MIN)
  return {
    temp: 27 - 3.2 * Math.cos(phase - 0.6) + noise(n) * 0.25,
    hum: 64 + 9 * Math.cos(phase - 0.6) + noise(n + 7) * 0.8,
  }
}

function telemetry(device, query) {
  const end = Date.now() - device.seenAgo
  const bucket = query.get('bucket')
  if (bucket) {
    const step = bucket === '1d' ? DAY : HOUR
    const from = query.get('from') ? new Date(query.get('from')).getTime() : 0
    const count = bucket === '1d' ? 14 : 24 * 7
    const missing = bucket === '1d' ? [5, 6] : [6, 7, 40, 41, 42] // buckets without any reading
    const last = Math.floor(end / step) * step
    const data = []
    for (let i = count - 1; i >= 0; i--) {
      if (missing.includes(i)) continue
      const t = last - i * step
      if (t < from) continue
      const { temp, hum } = climate(t + (bucket === '1d' ? noise(t / DAY) * 6 * HOUR : 0))
      data.push({
        bucket: new Date(t).toISOString(),
        avgTemp: temp,
        minTemp: temp - 0.8,
        maxTemp: temp + 0.9,
        avgHumidity: hum,
        minHumidity: hum - 2,
        maxHumidity: hum + 2,
        count: 120,
      })
    }
    return { bucket, data }
  }

  const limit = Math.min(Number(query.get('limit')) || 100, 200)
  const rows = []
  let t = end
  for (let i = 0; rows.length < limit; i++) {
    const { temp, hum } = climate(t)
    const recorded_at = new Date(t).toISOString()
    rows.push({ id: 100000 - rows.length, device_id: device.device_id, value: Math.round(hum * 10) / 10, unit: '%', recorded_at })
    rows.push({ id: 100000 - rows.length, device_id: device.device_id, value: Math.round(temp * 10) / 10, unit: '°C', recorded_at })
    t -= i === 5 ? 14 * MIN : MIN // one stretch without readings
  }
  const page = rows.slice(0, limit)
  return query.has('cursor') ? { data: page, nextCursor: null } : page
}

const withSeen = ({ seenAgo, ...d }) => ({ ...d, last_seen: seenAgo === undefined ? null : ago(seenAgo) })
const gatewayJson = (g) => {
  const seen = ago(g.seenAgo ?? 5 * SEC)
  return { ...g, seenAgo: undefined, last_seen: seen, lastSeen: seen }
}

const user = { id: 1, username: 'demo', email: 'demo@example.com', role: 'user' }
const fail = (status, code, message) => ({ status, body: { error: { code, message, status } } })
const ok = (body, status = 200) => ({ status, body })

export function createMockApi() {
  const db = seed()
  let signedIn = true
  let nextId = 1000

  const session = () => {
    signedIn = true
    return ok({ access_token: 'mock-token', user })
  }

  return function handle(method, url, body = {}) {
    const { pathname, searchParams } = new URL(url, 'http://mock.local')

    if (pathname === '/health') return ok({ status: 'ok', timestamp: new Date().toISOString() })
    if (pathname === '/auth/login' || pathname === '/auth/register') return session()
    if (pathname === '/auth/refresh') return signedIn ? session() : fail(401, 'UNAUTHORIZED', 'Signed out')
    if (pathname === '/auth/logout') {
      signedIn = false
      return ok({ message: 'ok' })
    }
    if (pathname === '/auth/me') return ok(user)
    if (pathname === '/api/v1/alerts') {
      const status = searchParams.get('status')
      const all = Object.entries(db).flatMap(([id, g]) => g.alerts.map((a) => ({ ...a, gateway_id: id })))
      return ok(all.filter((a) => !status || a.status === status))
    }

    const match = pathname.match(/^\/api\/v1\/gateways(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/)
    if (!match) return fail(404, 'NOT_FOUND', 'Không có trong dữ liệu giả lập')
    const [gatewayId, kind, itemId, action] = match.slice(1).map((s) => s && decodeURIComponent(s))

    if (!gatewayId) {
      return method === 'GET'
        ? ok(Object.values(db).map((g) => gatewayJson(g.gateway)))
        : fail(400, 'MOCK_ONLY', 'Dữ liệu giả lập không hỗ trợ thêm gateway')
    }
    const gw = db[gatewayId]
    if (!gw) return fail(404, 'GATEWAY_NOT_FOUND', 'Gateway không có trong dữ liệu giả lập')
    if (!kind) {
      if (method === 'PUT') Object.assign(gw.gateway, body)
      return ok(gatewayJson(gw.gateway))
    }

    if (kind === 'devices' && itemId === 'discovered') return ok(gw.discovered || [])
    if (kind === 'devices' && action === 'telemetry') {
      const device = gw.devices.find((d) => d.device_id === itemId)
      return device ? ok(telemetry(device, searchParams)) : fail(404, 'DEVICE_NOT_FOUND', 'Không tìm thấy thiết bị')
    }
    if (kind === 'devices' && action === 'command') {
      if (gw.gateway.status !== 'online') return fail(503, 'GATEWAY_OFFLINE', 'Gateway đang mất kết nối')
      const relay = gw.devices.find((d) => d.device_id === relayOf(itemId))
      if (!relay) return fail(404, 'DEVICE_NOT_FOUND', 'Không tìm thấy thiết bị')
      relay.last_value = body.command === 'ON' ? 1 : 0
      relay.seenAgo = 0
      const at = new Date().toISOString()
      const log = (event_type, device_id, payload) =>
        gw.events.unshift({ id: nextId++, event_type, device_id, payload, occurred_at: at, synced_at: at })
      log('command_ack', itemId, { success: true, state: body.command, message: `Command ACK: Device ${itemId} state=${body.command}` })
      log('relay_state_changed', relay.device_id, { state: body.command, reason: 'MANUAL_CMD' })
      return ok({ message: 'Command sent', device_id: itemId, command: body.command })
    }

    const list = gw[kind]
    if (!Array.isArray(list)) return fail(404, 'NOT_FOUND', 'Không có trong dữ liệu giả lập')
    if (!itemId) {
      if (method === 'POST') {
        const item = { id: nextId++, enabled: true, created_at: new Date().toISOString(), ...body }
        if (kind === 'devices') Object.assign(item, { device_type: body.device_type || 'sensor', status: 'unknown', last_value: null })
        list.push(item)
        return ok(item, 201)
      }
      let items = kind === 'devices' ? list.map(withSeen) : list
      if (kind === 'events' || kind === 'schedules') {
        const type = searchParams.get('type')
        if (type) items = items.filter((x) => (x.event_type || x.type) === type)
      }
      if (kind === 'events') {
        const from = searchParams.get('from')
        if (from) items = items.filter((x) => new Date(x.occurred_at) >= new Date(from))
        const offset = Number(searchParams.get('offset')) || 0
        items = items.slice(offset, offset + (Number(searchParams.get('limit')) || 50))
      }
      return ok(items.map((x) => ({ gateway_id: gatewayId, ...x })))
    }

    const index = list.findIndex((x) => String(kind === 'devices' ? x.device_id : x.id) === itemId)
    if (index < 0) return fail(404, 'NOT_FOUND', 'Không tìm thấy mục này')
    if (method === 'DELETE') list.splice(index, 1)
    else Object.assign(list[index], body)
    return ok(list[index] || { message: 'deleted' })
  }
}

/** Vite plugin: answers every API path in-process. Nothing is proxied. */
export function mockApiPlugin() {
  return {
    name: 'mock-api',
    configureServer(server) {
      const handle = createMockApi()
      server.middlewares.use((req, res, next) => {
        // The browser itself refuses to contact any other host while mock data is in use.
        res.setHeader('Content-Security-Policy', "connect-src 'self' ws://localhost:* ws://127.0.0.1:*")
        if (!/^\/(api|auth|health)(\/|\?|$)/.test(req.url)) return next()
        let raw = ''
        req.on('data', (chunk) => (raw += chunk))
        req.on('end', () => {
          let body
          try {
            body = raw ? JSON.parse(raw) : {}
          } catch {
            body = {}
          }
          const result = handle(req.method, req.url, body)
          setTimeout(() => {
            res.statusCode = result.status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify(result.body))
          }, 150)
        })
        return undefined
      })
    },
  }
}
