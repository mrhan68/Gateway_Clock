const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const TIME_STEPS = [
  10 * SEC, 30 * SEC, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN,
  HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR,
  DAY, 2 * DAY, 3 * DAY, 5 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY, 365 * DAY,
]
const MIN_GAP = 2 * MIN // a sensor that skips a few reports is not a gap

/**
 * Splits points ({ t, value }, ascending) where readings are missing.
 * `stepMs` is the known spacing (1h/1d buckets); without it the median spacing is used.
 */
export function splitAtGaps(points, stepMs) {
  if (points.length === 0) return { segments: [], gaps: [] }
  let limit = stepMs ? stepMs * 1.5 : Infinity
  if (!stepMs && points.length > 2) {
    const deltas = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b)
    limit = Math.max(deltas[Math.floor((deltas.length - 1) / 2)] * 3, MIN_GAP)
  }
  const segments = [[points[0]]]
  const gaps = []
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1].t
    const to = points[i].t
    if (to - from > limit) {
      gaps.push({ from, to })
      segments.push([])
    }
    segments[segments.length - 1].push(points[i])
  }
  return { segments, gaps }
}

/** At most `max` round local times inside [from, to]. */
export function timeTicks(from, to, max = 5) {
  const step = TIME_STEPS.find((s) => (to - from) / s <= max) || TIME_STEPS[TIME_STEPS.length - 1]
  const ticks = []
  if (step >= DAY) {
    // Walk calendar days so ticks stay on local midnight
    const d = new Date(from)
    d.setHours(0, 0, 0, 0)
    for (; d.getTime() <= to; d.setDate(d.getDate() + step / DAY)) {
      if (d.getTime() >= from) ticks.push(d.getTime())
    }
  } else {
    const offset = new Date(from).getTimezoneOffset() * MIN
    for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) ticks.push(t)
  }
  return ticks
}

/** Three to five round values covering [min, max]; the first and last are the axis limits. */
export function valueTicks(min, max) {
  const span = max - min || 1
  const raw = span / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)
  const lo = Math.floor(min / step)
  let hi = Math.ceil(max / step)
  if (hi === lo) hi = lo + 1
  const ticks = []
  for (let i = lo; i <= hi; i++) ticks.push(Number((i * step).toFixed(6)))
  return ticks
}

const pad = (n) => String(n).padStart(2, '0')
const dayMonth = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`
const hourMinute = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** Axis label: the date replaces the time wherever a new day starts. */
export function formatTick(t, stepMs) {
  const d = new Date(t)
  if (stepMs < MIN) return `${hourMinute(d)}:${pad(d.getSeconds())}`
  const midnight = d.getHours() === 0 && d.getMinutes() === 0
  return stepMs >= DAY || midnight ? dayMonth(d) : hourMinute(d)
}

/** Time of one reading or bucket, always with its date unless it is today. */
export function formatPoint(t, bucket, now = Date.now()) {
  const d = new Date(t)
  if (bucket === '1d') return dayMonth(d)
  const today = d.toDateString() === new Date(now).toDateString()
  return today ? hourMinute(d) : `${dayMonth(d)} ${hourMinute(d)}`
}

export function formatDuration(ms) {
  if (ms >= 2 * DAY) return `${Math.round(ms / DAY)} ngày`
  if (ms >= HOUR) return `${Math.round(ms / HOUR)} giờ`
  return `${Math.max(1, Math.round(ms / MIN))} phút`
}

export const BUCKET_MS = { '1h': HOUR, '1d': DAY }
