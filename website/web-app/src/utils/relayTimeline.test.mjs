import test from 'node:test'
import assert from 'node:assert/strict'
import { plannedRuns, relayHistory, switchedState } from './relayTimeline.js'

const MIN = 60000
const from = new Date(2026, 11, 24).getTime()
const now = from + 600 * MIN
const change = (min, state, reason) => ({
  event_type: 'relay_state_changed',
  occurred_at: new Date(from + min * MIN).toISOString(),
  payload: { state, reason },
})
const minutes = (runs) => runs.map((r) => [(r.from - from) / MIN, (r.to - from) / MIN])

test('on periods come from the state changes', () => {
  const h = relayHistory([change(500, 'ON', 'RULE_TRIGGER'), change(90, 'OFF'), change(60, 'ON')], true, from, now)
  assert.deepEqual(minutes(h.runs), [[60, 90], [500, 600]])
  assert.equal(h.since, from + 500 * MIN)
  assert.equal(h.reason, 'tự động')
})

test('a first change to OFF means it was on since before the window', () => {
  assert.deepEqual(minutes(relayHistory([change(80, 'OFF')], false, from, now).runs), [[0, 80]])
})

test('without changes the current state fills the window and its start is unknown', () => {
  const on = relayHistory([], true, from, now)
  assert.deepEqual(minutes(on.runs), [[0, 600]])
  assert.equal(on.since, null)
  assert.deepEqual(relayHistory([], false, from, now).runs, [])
})

test('an ACK and its state event count once; a disagreeing current state has no start time', () => {
  const ack = { ...change(100, 'ON'), event_type: 'command_ack', payload: { state: 'ON', success: true } }
  const h = relayHistory([ack, change(100.1, 'ON', 'MANUAL_CMD')], true, from, now)
  assert.deepEqual(minutes(h.runs), [[100, 600]])
  assert.equal(h.reason, 'bấm tay')
  assert.equal(h.incomplete, false)
  const missing = relayHistory([ack], false, from, now)
  assert.equal(missing.since, null)
  assert.equal(missing.incomplete, true)
  assert.equal(relayHistory([], false, from, now).incomplete, false)
})

test('rejected commands are marks, never on periods', () => {
  const rejected = { ...change(50, 'ON'), event_type: 'safety_interlock' }
  assert.equal(switchedState(rejected), null)
  const h = relayHistory([rejected], false, from, now)
  assert.equal(h.runs.length, 0)
  assert.deepEqual(h.blocked, [{ t: from + 50 * MIN, type: 'safety_interlock' }])
})

test('a schedule is a block only when its OFF is known', () => {
  const plans = plannedRuns([{ t: 5, command: 'OFF' }, { t: 3, command: 'ON' }, { t: 8, command: 'ON' }, { t: 99, command: 'ON' }], 10)
  assert.deepEqual(plans, [{ from: 3, to: 5, command: 'ON' }, { from: 8, to: null, command: 'ON' }])
})
