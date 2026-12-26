/**
 * GOAL-076: two enabled rules of one gateway conflict when they read the same sensor and metric,
 * drive the same relay (aliases included) and their trigger ranges overlap, whatever the commands.
 * gt t triggers at v >= t, lt t at v <= t. Only the REST API refuses such rules; rows that already
 * exist and rules/sync from the gateway are left alone.
 */
const prisma = require('../config/prisma');
const broker = require('../mqtt/broker');
const { createError } = require('../middleware/errorHandler');
const { ALIAS_TO_RELAY, DEFAULT_ACTUATOR_NAMES } = require('../mqtt/relayAliases');

// The gateway runs 'eq' as 'gt'.
const direction = (condition) => (condition === 'lt' ? 'lt' : 'gt');
const metricOf = (r) => r.metric || broker.inferMetricFromSensorId(r.sensorDeviceId, r.targetDeviceId);
const relayOf = (r) => {
  const t = String(r.targetDeviceId || '').trim().toLowerCase();
  return ALIAS_TO_RELAY[t] || t;
};

function overlaps(a, b) {
  const da = direction(a.conditionType);
  if (da === direction(b.conditionType)) return true;
  const [gt, lt] = da === 'gt' ? [a, b] : [b, a];
  return Number(gt.threshold) <= Number(lt.threshold);
}

function conflictMessage(other) {
  const humidity = metricOf(other) === 'humidity';
  const compare = direction(other.conditionType) === 'lt' ? 'dưới' : 'trên';
  const threshold = `${String(other.threshold).replace('.', ',')} ${humidity ? '%' : '°C'}`;
  const command = String(other.actionCommand || '').trim().toUpperCase();
  const action = command === 'ON' ? 'bật' : command === 'OFF' ? 'tắt' : 'điều khiển';
  const relay = DEFAULT_ACTUATOR_NAMES[other.targetDeviceId] || other.targetDeviceId;
  return `Không thể lưu vì xung đột với luật đang bật "${humidity ? 'độ ẩm' : 'nhiệt độ'} ${compare} ${threshold} thì ${action} ${relay}" ` +
    'của cùng cảm biến: vùng kích hoạt của hai luật chồng lên nhau (tính cả giá trị ngưỡng). ' +
    'Hãy đổi ngưỡng, hoặc tắt hay xóa luật kia.';
}

/**
 * Throws RULE_CONFLICT when `candidate` (AutomationRule fields; `id` when it already exists) conflicts
 * with one of `rules`. A disabled candidate is never checked, so switching a rule off always works.
 */
function assertNoConflict(candidate, rules) {
  if (['false', '0'].includes(String(candidate.enabled))) return;
  const other = rules.find((r) =>
    r.enabled !== false &&
    r.id !== candidate.id &&
    r.sensorDeviceId === candidate.sensorDeviceId &&
    metricOf(r) === metricOf(candidate) &&
    relayOf(r) === relayOf(candidate) &&
    overlaps(candidate, r));
  if (other) throw createError('RULE_CONFLICT', conflictMessage(other));
}

const gatewayRules = async (gatewayId) =>
  (await prisma.automationRule.findMany({ where: { gatewayId } })) || [];

// Check and write must not interleave: two requests at once could both pass the check.
const queues = new Map(); // gatewayId -> tail of the pending rule writes

function withRuleLock(gatewayId, fn) {
  const run = (queues.get(gatewayId) || Promise.resolve()).then(fn);
  const tail = run.catch(() => {}).then(() => {
    if (queues.get(gatewayId) === tail) queues.delete(gatewayId);
  });
  queues.set(gatewayId, tail);
  return run;
}

module.exports = { assertNoConflict, gatewayRules, withRuleLock };
