/** Physical relay for each logical alias the backend also stores as a device row. */
const ALIAS_TO_RELAY = {
  fan_01: 'relay_1',
  heater_01: 'relay_2',
  dehumidifier_01: 'relay_3',
  aux_01: 'relay_4',
  light_01: 'relay_4',
}

/** Drops alias rows whose physical relay is listed too, so one relay is shown once. */
export function withoutRelayAliases(devices) {
  const ids = new Set(devices.map((d) => d.device_id))
  return devices.filter((d) => !ids.has(ALIAS_TO_RELAY[d.device_id]))
}

/**
 * The sensor heard from most recently (never-heard ones last), or null.
 * `currentId` is kept while it is online, so the view does not jump between live sensors.
 */
export function latestSensor(devices, currentId) {
  const current = devices.find((d) => d.device_id === currentId && d.device_type === 'sensor')
  if (current?.status === 'online') return current
  const seen = (d) => (d.last_seen ? new Date(d.last_seen).getTime() || 0 : 0)
  return devices
    .filter((d) => d.device_type === 'sensor')
    .reduce((best, d) => (!best || seen(d) > seen(best) ? d : best), null)
}

/** Splits raw rows or hour/day buckets into separate temperature and humidity series. */
export function normalizeTelemetry(rows) {
  const round = (v) => Math.round(Number(v) * 100) / 100 // bucket averages have many decimals
  const temp = []
  const hum = []
  rows.forEach((d) => {
    if (!d) return
    const ts = d.bucket || d.recorded_at || d.recordedAt
    if (!ts) return
    const tVal = d.avgTemp ?? d.temperature
    const hVal = d.avgHumidity ?? d.humidity
    if (tVal !== undefined && tVal !== null) {
      temp.push({ value: round(tVal), unit: '°C', recorded_at: ts })
    }
    if (hVal !== undefined && hVal !== null) {
      hum.push({ value: round(hVal), unit: '%', recorded_at: ts })
    }
    if (tVal === undefined && hVal === undefined && d.value !== undefined && d.value !== null) {
      const num = Number(d.value)
      if (d.unit === 'C' || d.unit === '°C' || (!d.unit && num < 60)) {
        temp.push({ value: num, unit: d.unit || '°C', recorded_at: ts })
      } else if (d.unit === '%' || (!d.unit && num >= 60)) {
        hum.push({ value: num, unit: d.unit || '%', recorded_at: ts })
      }
    }
  })
  const byTime = (a, b) => new Date(a.recorded_at) - new Date(b.recorded_at)
  return { temp: temp.sort(byTime), hum: hum.sort(byTime) }
}
