const DAY_KEYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const DAY_NAMES = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
const pad = (n) => String(n).padStart(2, '0')

/** Next run as a Date, or null. Same rule as the firmware: one_time_date wins over repeat_days. */
export function nextRun(schedule, now = new Date()) {
  if (!schedule.enabled) return null
  const at = (offset) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, schedule.hour, schedule.minute)
  if (schedule.one_time_date) {
    const [y, m, d] = schedule.one_time_date.split('-').map(Number)
    const run = new Date(y, m - 1, d, schedule.hour, schedule.minute)
    return run > now ? run : null
  }
  const days = (schedule.repeat_days || '').toUpperCase().split(',').map((s) => s.trim())
  for (let i = 0; i <= 7; i++) {
    const run = at(i)
    if (run > now && days.includes(DAY_KEYS[run.getDay()])) return run
  }
  return null
}

/** Enabled schedules that will still run, soonest first. */
export function upcomingRuns(schedules, now = new Date(), limit = 4) {
  return schedules
    .map((schedule) => ({ schedule, run: nextRun(schedule, now) }))
    .filter((x) => x.run)
    .sort((a, b) => a.run - b.run)
    .slice(0, limit)
}

export function formatRunDay(run, now = new Date()) {
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((midnight(run) - midnight(now)) / 86400000)
  if (days === 0) return 'Hôm nay'
  if (days === 1) return 'Ngày mai'
  if (days < 7) return DAY_NAMES[run.getDay()]
  return `${pad(run.getDate())}/${pad(run.getMonth() + 1)}`
}

const EVENTS = {
  command_ack: ['ok', 'Đã thực hiện lệnh'],
  device_command: ['info', 'Đã gửi lệnh'],
  rule_executed: ['info', 'Quy tắc đã chạy'],
  rule_action: ['info', 'Quy tắc đã chạy'],
  rule_trigger: ['info', 'Quy tắc được kích hoạt'],
  relay_event: ['info', 'Sự kiện rơ-le'],
  relay_state_changed: ['info', 'Rơ-le đổi trạng thái'],
  schedule_triggered: ['info', 'Lịch biểu đã chạy'],
  alarm_trigger: ['info', 'Báo thức reo'],
  alarm_triggered: ['info', 'Báo thức reo'],
  device_connected: ['ok', 'Thiết bị đã kết nối'],
  device_disconnected: ['warning', 'Thiết bị mất kết nối'],
  telemetry_backfill: ['info', 'Đã đồng bộ dữ liệu cũ'],
  telemetry_batch_backfill: ['info', 'Đã đồng bộ dữ liệu cũ'],
  compressor_dwell_lock: ['warning', 'Lệnh bị hoãn để bảo vệ máy nén'],
  command_rejected: ['error', 'Lệnh bị từ chối'],
  safety_interlock: ['error', 'Khóa an toàn đã chặn lệnh'],
  fail_safe_cutoff: ['error', 'Đã ngắt an toàn'],
  factory_reset: ['warning', 'Khôi phục cài đặt gốc'],
  error: ['error', 'Lỗi'],
}

/** { level: 'ok' | 'info' | 'warning' | 'error', label }; an unknown type keeps its own name. */
export function describeEvent(type, payload) {
  if (type === 'relay_state_changed' && /^(on|off)$/i.test(payload?.state)) {
    return { level: 'info', label: /^on$/i.test(payload.state) ? 'Đã bật' : 'Đã tắt' }
  }
  const [level, label] = EVENTS[String(type).toLowerCase()] || ['info', type]
  return { level, label }
}

const WEEK = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']
const SHORT_DAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']

/** When a schedule repeats, in words. Same rule as nextRun(). */
export function formatRepeat(schedule) {
  if (schedule.one_time_date) {
    const [y, m, d] = schedule.one_time_date.split('-')
    return `Một lần, ${d}/${m}/${y}`
  }
  const days = (schedule.repeat_days || '').toUpperCase().split(',').map((s) => s.trim())
  const active = WEEK.map((key, i) => (days.includes(key) ? i : -1)).filter((i) => i >= 0)
  if (active.length === 0) return 'Chưa chọn ngày'
  if (active.length === 7) return 'Hằng ngày'
  const first = active[0]
  const last = active[active.length - 1]
  if (active.length > 2 && last - first === active.length - 1) return `${SHORT_DAYS[first]} đến ${SHORT_DAYS[last]}`
  return active.map((i) => SHORT_DAYS[i]).join(', ')
}

export const commandLabel = (command) =>
  ({ ON: 'Bật', OFF: 'Tắt' })[String(command || '').toUpperCase()] || `Gửi ${command} tới`

const RULE_METRICS = { temperature: ['nhiệt độ', '°C'], humidity: ['độ ẩm', '%'] }
const ruleValue = (value, metric) =>
  `${(Math.round(Number(value) * 100) / 100).toLocaleString('vi-VN')} ${RULE_METRICS[metric]?.[1] || ''}`.trim()

/** The condition of a rule in words; the firmware compares with >= and <=. */
export function conditionText({ metric, condition_type: type, threshold }) {
  const level = ruleValue(threshold, metric)
  const text = { gt: `từ ${level} trở lên`, lt: `từ ${level} trở xuống`, eq: `bằng ${level}` }[type] || `${type} ${level}`
  return `${RULE_METRICS[metric]?.[0] || metric || 'số đo'} ${text}`
}

/** When the firmware sends OFF again, or '' for a rule without such a point. */
export function releaseText({ metric, condition_type: type, threshold, hysteresis, action_command: command }) {
  if (command === 'OFF') return ''
  const t = Number(threshold)
  const h = Number(hysteresis)
  if (!Number.isFinite(t) || !Number.isFinite(h)) return ''
  if (type === 'gt') return `tắt lại khi xuống ${ruleValue(t - h, metric)}`
  if (type === 'lt') return `tắt lại khi lên ${ruleValue(t + h, metric)}`
  return ''
}
