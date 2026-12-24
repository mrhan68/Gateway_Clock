const REASONS = {
  RULE_TRIGGER: 'tự động', // the firmware uses the same reason for rules and schedules
  MANUAL_CMD: 'bấm tay',
  MANUAL_CLI: 'bấm tay',
  SAFETY_CUTOFF: 'ngắt an toàn',
  EMERGENCY_SHUTDOWN: 'ngắt khẩn cấp',
  SENSOR_OFFLINE: 'do mất cảm biến',
}
const BLOCKED = ['safety_interlock', 'command_rejected', 'compressor_dwell_lock']

const payloadOf = (event) => (event.payload && typeof event.payload === 'object' ? event.payload : {})
const timeOf = (event) => new Date(event.occurred_at).getTime()

/** 'ON' | 'OFF' when the event proves the relay was switched, else null. */
export function switchedState(event) {
  const p = payloadOf(event)
  if (event.event_type === 'command_ack' && p.success === false) return null
  if (event.event_type !== 'relay_state_changed' && event.event_type !== 'command_ack') return null
  const state = String(p.state ?? '').toUpperCase()
  return state === 'ON' || state === 'OFF' ? state : null
}

export const switchReason = (event) => REASONS[payloadOf(event).reason] || null

/**
 * What one relay did between `from` and `now`.
 * @param {Array} events - events of this relay only, any order
 * @param {boolean} isOn - current state; it wins when the log disagrees
 * @returns {{ runs: {from,to}[], blocked: {t,type}[], since: number|null, incomplete: boolean, reason: string|null }}
 *   `since` is null when the last change is not in the log;
 *   `incomplete` is true when the log contradicts the current state, so a change is missing
 */
export function relayHistory(events, isOn, from, now) {
  const sorted = events.filter((e) => timeOf(e) >= from && timeOf(e) <= now).sort((a, b) => timeOf(a) - timeOf(b))
  const changes = []
  sorted.forEach((e) => {
    const state = switchedState(e)
    if (!state) return
    const last = changes[changes.length - 1]
    if (last?.on === (state === 'ON')) {
      last.reason = last.reason || switchReason(e) // an ACK and its state event describe one change
      return
    }
    changes.push({ t: timeOf(e), on: state === 'ON', reason: switchReason(e) })
  })

  const runs = []
  // Before the first change the relay was in the opposite state
  let start = (changes.length ? !changes[0].on : isOn) ? from : null
  changes.forEach((c) => {
    if (c.on) start = c.t
    else if (start !== null) {
      runs.push({ from: start, to: c.t })
      start = null
    }
  })
  if (start !== null) runs.push({ from: start, to: now })

  const last = changes[changes.length - 1]
  const agrees = last && last.on === isOn
  return {
    runs,
    blocked: sorted.filter((e) => BLOCKED.includes(e.event_type)).map((e) => ({ t: timeOf(e), type: e.event_type })),
    since: agrees ? last.t : null,
    incomplete: Boolean(last) && !agrees,
    reason: agrees ? last.reason : null,
  }
}

/** Scheduled runs until `to`: an ON with a later OFF is a block, any other run is a single mark. */
export function plannedRuns(runs, to) {
  const list = runs.filter((r) => r.t < to).sort((a, b) => a.t - b.t)
  const plans = []
  let open = null
  list.forEach((r) => {
    if (r.command === 'OFF' && open) {
      open.to = r.t
      open = null
      return
    }
    const plan = { from: r.t, to: null, command: r.command }
    plans.push(plan)
    if (r.command === 'ON') open = open || plan
  })
  return plans
}
