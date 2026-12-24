import test from 'node:test'
import assert from 'node:assert/strict'
import { formatPoint, splitAtGaps, timeTicks, valueTicks } from './chart.js'
import { describeEvent, formatRunDay, nextRun, upcomingRuns } from './dashboard.js'

const MIN = 60000
const HOUR = 60 * MIN
const at = (...ts) => ts.map((t) => ({ t, value: 1 }))

test('a missing stretch splits the line and is reported', () => {
  const raw = splitAtGaps(at(0, MIN, 2 * MIN, 30 * MIN, 31 * MIN))
  assert.deepEqual(raw.segments.map((s) => s.length), [3, 2])
  assert.deepEqual(raw.gaps, [{ from: 2 * MIN, to: 30 * MIN }])
  // One missing hour bucket is a gap even when only two points exist
  assert.equal(splitAtGaps(at(0, 2 * HOUR), HOUR).gaps.length, 1)
})

test('regular or slightly late readings are not a gap', () => {
  assert.equal(splitAtGaps(at(0, 10000, 20000, 65000)).gaps.length, 0)
  assert.equal(splitAtGaps(at(0, HOUR, 2 * HOUR), HOUR).gaps.length, 0)
  assert.deepEqual(splitAtGaps([]), { segments: [], gaps: [] })
})

test('time ticks are round, inside the range and few', () => {
  const from = new Date(2026, 11, 24, 9, 7).getTime()
  for (const span of [5 * MIN, 3 * HOUR, 48 * HOUR, 11 * 24 * HOUR, 14 * 24 * HOUR, 200 * 24 * HOUR]) {
    const ticks = timeTicks(from, from + span)
    assert.ok(ticks.length >= 2 && ticks.length <= 6, `${span}: ${ticks.length}`)
    assert.ok(ticks.every((t) => t >= from && t <= from + span && new Date(t).getSeconds() === 0))
  }
})

test('value ticks cover the data, also when it is flat', () => {
  for (const [lo, hi] of [[23.88, 30.18], [60, 60], [-3.2, 1.1], [0.01, 0.02]]) {
    const ticks = valueTicks(lo, hi)
    assert.ok(ticks[0] <= lo && ticks[ticks.length - 1] >= hi && ticks.length >= 2 && ticks.length <= 5)
  }
})

test('a point from another day shows its date', () => {
  const now = new Date(2026, 11, 24, 12, 0).getTime()
  assert.equal(formatPoint(new Date(2026, 11, 24, 9, 5).getTime(), '', now), '09:05')
  assert.equal(formatPoint(new Date(2026, 11, 23, 9, 5).getTime(), '1h', now), '23/12 09:05')
  assert.equal(formatPoint(new Date(2026, 11, 23).getTime(), '1d', now), '23/12')
})

test('upcoming schedules are sorted by next run and skip disabled or past ones', () => {
  const now = new Date(2026, 11, 24, 10, 0) // Thursday
  const s = (id, hour, extra) => ({ id, hour, minute: 0, enabled: true, ...extra })
  const list = [
    s('disabled', 11, { repeat_days: 'THU', enabled: false }),
    s('next-week', 9, { repeat_days: 'THU' }),
    s('tomorrow', 6, { repeat_days: 'FRI' }),
    s('tonight', 22, { repeat_days: 'THU,FRI' }),
    s('past', 9, { one_time_date: '2026-12-24' }),
    s('never', 9, {}),
  ]
  assert.deepEqual(upcomingRuns(list, now).map((x) => x.schedule.id), ['tonight', 'tomorrow', 'next-week'])
  assert.equal(formatRunDay(nextRun(list[3], now), now), 'Hôm nay')
  assert.equal(formatRunDay(nextRun(list[2], now), now), 'Ngày mai')
  assert.equal(formatRunDay(nextRun(list[1], now), now), '31/12')
})

test('events carry their severity; unknown types keep their name', () => {
  assert.equal(describeEvent('safety_interlock').level, 'error')
  assert.equal(describeEvent('FACTORY_RESET').level, 'warning')
  assert.deepEqual(describeEvent('new_type'), { level: 'info', label: 'new_type' })
})
