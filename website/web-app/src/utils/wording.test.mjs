import test from 'node:test'
import assert from 'node:assert/strict'
import { conditionText, formatRepeat, releaseText } from './dashboard.js'
import { deviceOptions, lastValueUnit, nameOfDevice } from './telemetry.js'

test('repeat days are described in words and a one-time date wins', () => {
  const at = (repeat_days, one_time_date) => formatRepeat({ repeat_days, one_time_date })
  assert.equal(at('MON,TUE,WED,THU,FRI,SAT,SUN'), 'Hằng ngày')
  assert.equal(at('FRI,MON,TUE,WED,THU'), 'T2 đến T6')
  assert.equal(at('SAT,SUN'), 'T7, CN')
  assert.equal(at('MON,WED,THU'), 'T2, T4, T5')
  assert.equal(at(null), 'Chưa chọn ngày')
  assert.equal(at('MON', '2026-12-31'), 'Một lần, 31/12/2026')
})

test('rule texts match the firmware comparison and release point', () => {
  const rule = { metric: 'temperature', condition_type: 'gt', threshold: 30, hysteresis: '0.5', action_command: 'ON' }
  assert.equal(conditionText(rule), 'nhiệt độ từ 30 °C trở lên')
  assert.equal(releaseText(rule), 'tắt lại khi xuống 29,5 °C')
  assert.equal(releaseText({ ...rule, condition_type: 'lt' }), 'tắt lại khi lên 30,5 °C')
  assert.equal(releaseText({ ...rule, condition_type: 'eq' }), '')
  assert.equal(releaseText({ ...rule, action_command: 'OFF' }), '')
})

test('a relay alias shows the name of its relay, and unknown ids stay as they are', () => {
  const devices = [{ device_id: 'relay_1', name: 'Quạt bếp' }, { device_id: 'relay_2', name: 'relay_2' }]
  assert.equal(nameOfDevice('fan_01', devices), 'Quạt bếp')
  assert.equal(nameOfDevice('heater_01', devices), 'Sưởi nhiệt')
  assert.equal(nameOfDevice('sim-x', devices), 'sim-x')
})

test('the current device stays selectable when it is missing from the list', () => {
  assert.deepEqual(deviceOptions([{ device_id: 'relay_1' }], 'fan_01'), ['relay_1', 'fan_01'])
  assert.deepEqual(deviceOptions([{ device_id: 'relay_1' }], 'relay_1'), ['relay_1'])
})

test('the latest reading gets the unit the server stored it in', () => {
  const both = ['temperature', 'humidity']
  assert.equal(lastValueUnit({ device_id: 'sim-living', capabilities: both }), '°C')
  assert.equal(lastValueUnit({ device_id: 'sensor_hum_01', capabilities: both }), '%')
  assert.equal(lastValueUnit({ device_id: 'sim-soil', capabilities: ['humidity'] }), '%')
  assert.equal(lastValueUnit({ device_id: 'sensor_temp_01', capabilities: null }), '°C')
})
