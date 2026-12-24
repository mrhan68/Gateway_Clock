// Run: npm test (node --test, no extra dependency)
import test from 'node:test'
import assert from 'node:assert/strict'
import { latestSensor, normalizeTelemetry, withoutRelayAliases } from './telemetry.js'

test('temperature and humidity rows never share a series', () => {
  const rows = [
    { value: 60, unit: '%', recorded_at: '2026-12-24T02:28:03Z' },
    { value: 32, unit: 'C', recorded_at: '2026-12-24T02:28:03Z' },
    { value: 25, unit: 'C', recorded_at: '2026-12-24T02:28:00Z' },
  ]
  const { temp, hum } = normalizeTelemetry(rows)
  assert.deepEqual(temp.map((p) => p.value), [25, 32])
  assert.deepEqual(hum.map((p) => p.value), [60])
})

test('the sensor heard most recently is chosen, not the first in the list', () => {
  const devices = [
    { device_id: 'relay_1', device_type: 'actuator', last_seen: '2026-12-24T03:00:00Z' },
    { device_id: 'old', device_type: 'sensor', last_seen: '2026-12-20T08:53:11Z' },
    { device_id: 'never', device_type: 'sensor', last_seen: null },
    { device_id: 'live', device_type: 'sensor', last_seen: '2026-12-24T02:28:18Z' },
  ]
  assert.equal(latestSensor(devices).device_id, 'live')
  assert.equal(latestSensor([]), null)
})

test('the shown sensor stays while online and is left once it goes silent', () => {
  const list = (statusA) => [
    { device_id: 'a', device_type: 'sensor', status: statusA, last_seen: '2026-12-24T02:00:00Z' },
    { device_id: 'b', device_type: 'sensor', status: 'online', last_seen: '2026-12-24T02:00:05Z' },
  ]
  assert.equal(latestSensor(list('online'), 'a').device_id, 'a')
  assert.equal(latestSensor(list('offline'), 'a').device_id, 'b')
  assert.equal(latestSensor(list('online'), 'gone').device_id, 'b')
})

test('bucket averages are rounded', () => {
  const { temp, hum } = normalizeTelemetry([{ bucket: '2026-12-24T02:00:00Z', avgTemp: 25.123456, avgHumidity: 60 }])
  assert.equal(temp[0].value, 25.12)
  assert.equal(hum[0].value, 60)
})

test('an alias is hidden only when its physical relay is listed', () => {
  const ids = (list) => withoutRelayAliases(list.map((device_id) => ({ device_id }))).map((d) => d.device_id)
  assert.deepEqual(ids(['fan_01', 'relay_1', 'heater_01', 'sim-cloud-01']), ['relay_1', 'heater_01', 'sim-cloud-01'])
})
