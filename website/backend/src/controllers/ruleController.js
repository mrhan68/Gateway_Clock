/**
 * Controllers for Automation Rule management.
 */
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const { GATEWAY_LIMITS, assertBelowLimit } = require('./limits');
const broker = require('../mqtt/broker');
const { DEFAULT_ACTUATOR_NAMES } = require('../mqtt/relayAliases');
const { assertNoConflict, gatewayRules, withRuleLock } = require('../services/ruleConflicts');

const STANDARD_ACTUATOR_IDS = new Set([
  'fan_01',
  'heater_01',
  'dehumidifier_01',
  'aux_01',
  'relay_1',
  'relay_2',
  'relay_3',
  'relay_4'
]);

async function ensureTargetDevice(gatewayId, deviceId) {
  const role = 'target';
  const existing = await prisma.device.findFirst({
    where: { gatewayId, deviceId }
  });
  if (existing) return existing;

  let deviceData = null;
  if (STANDARD_ACTUATOR_IDS.has(deviceId)) {
    deviceData = {
      gatewayId,
      deviceId,
      name: DEFAULT_ACTUATOR_NAMES[deviceId] || deviceId,
      deviceType: 'actuator',
      protocol: 'mqtt',
      status: 'online'
    };
  }

  if (!deviceData) {
    throw createError(
      'DEVICE_NOT_FOUND',
      `Target device '${deviceId}' not found in gateway '${gatewayId}'`
    );
  }

  try {
    return await prisma.device.create({ data: deviceData });
  } catch (err) {
    if (err && err.code === 'P2002') {
      return await prisma.device.findFirst({ where: { gatewayId, deviceId } });
    }
    throw err;
  }
}

const inferMetric = (sensorId, targetId) => broker.inferMetricFromSensorId(sensorId, targetId);

function defaultHysteresisForSensor(sensorDeviceId) {
  return String(sensorDeviceId || '').toLowerCase().includes('hum') ? 2.0 : 1.5;
}

function parseNonNegativeFloat(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = parseFloat(val);
  if (!Number.isFinite(num) || num < 0) {
    throw createError('VALIDATION_ERROR', 'hysteresis must be a non-negative number');
  }
  return num;
}

function parseNonNegativeInt(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0) {
    throw createError('VALIDATION_ERROR', 'cooldown_s must be a non-negative integer');
  }
  return num;
}

/**
 * GET /gateways/{gateway_id}/rules
 */
async function listRules(req, res, next) {
  try {
    const { gateway_id } = req.params;

    // Verify gateway
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true }
    });
    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }

    const rules = await prisma.automationRule.findMany({
      where: { gatewayId: gateway_id },
      orderBy: { createdAt: 'desc' }
    });


    const formatted = rules.map(r => ({
      id: r.id,
      gateway_id: r.gatewayId,
      sensor_device_id: r.sensorDeviceId,
      condition_type: r.conditionType,
      threshold: r.threshold,
      hysteresis: r.hysteresis ?? defaultHysteresisForSensor(r.sensorDeviceId),
      cooldown_s: r.cooldownS ?? 60,
      target_device_id: r.targetDeviceId,
      action_command: r.actionCommand,
      metric: r.metric || inferMetric(r.sensorDeviceId, r.targetDeviceId),
      enabled: r.enabled,
      created_at: r.createdAt
    }));

    res.json(formatted);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways/{gateway_id}/rules
 */
async function createRule(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const {
      sensor_device_id, condition_type, threshold,
      hysteresis, cooldown_s, metric,
      target_device_id, action_command, enabled = true
    } = req.body;

    // Verify gateway
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true }
    });
    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }

    await assertBelowLimit('automationRule', { gatewayId: gateway_id }, GATEWAY_LIMITS.rules, 'rules');

    const resolvedHysteresis = parseNonNegativeFloat(
      hysteresis,
      defaultHysteresisForSensor(sensor_device_id)
    );
    const resolvedCooldown = parseNonNegativeInt(cooldown_s, 60);

    const data = {
      gatewayId: gateway_id,
      sensorDeviceId: sensor_device_id,
      conditionType: condition_type,
      threshold: parseFloat(threshold),
      hysteresis: resolvedHysteresis,
      cooldownS: resolvedCooldown,
      targetDeviceId: target_device_id,
      actionCommand: action_command,
      metric,
      enabled
    };

    const rule = await withRuleLock(gateway_id, async () => {
      // Before ensureTargetDevice: a refused rule may create no device row.
      assertNoConflict(data, await gatewayRules(gateway_id));

      // GOAL-011: sensors are registered explicitly, never created by a rule. Only the
      // actuator/relay target may still be ensured.
      await ensureTargetDevice(gateway_id, target_device_id);

      return prisma.automationRule.create({ data });
    });

    // Push updated schedule/rule config to Gateway via retained MQTT topic (FSD §4.8.3, §9.1)
    broker.publishScheduleConfig(gateway_id).catch((err) => {
      console.error('[RULE] Failed to publish config to gateway:', err.message);
    });

    res.status(201).json({
      id: rule.id,
      metric: rule.metric ?? metric,
      hysteresis: rule.hysteresis ?? resolvedHysteresis,
      cooldown_s: rule.cooldownS ?? resolvedCooldown,
      message: 'Automation rule created successfully'
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /gateways/{gateway_id}/rules/{id}
 */
async function updateRule(req, res, next) {
  try {
    const { gateway_id, id } = req.params;
    const {
      sensor_device_id, condition_type, threshold,
      hysteresis, cooldown_s, metric,
      target_device_id, action_command, enabled
    } = req.body;

    const parsedThreshold = (threshold !== undefined && threshold !== null && threshold !== '')
      ? parseFloat(threshold)
      : undefined;
    const parsedHysteresis = parseNonNegativeFloat(hysteresis, undefined);
    const parsedCooldown = parseNonNegativeInt(cooldown_s, undefined);

    const ruleId = parseInt(id);
    const changes = {
      sensorDeviceId: sensor_device_id ?? undefined,
      conditionType: condition_type ?? undefined,
      threshold: parsedThreshold,
      hysteresis: parsedHysteresis,
      cooldownS: parsedCooldown,
      targetDeviceId: target_device_id ?? undefined,
      actionCommand: action_command ?? undefined,
      metric: metric ?? undefined,
      enabled: enabled ?? undefined
    };

    const rule = await withRuleLock(gateway_id, async () => {
      const rules = await gatewayRules(gateway_id);
      const stored = rules.find((r) => r.id === ruleId);
      // An unknown id is left to update(), which reports it as not found.
      if (stored) {
        const given = Object.entries(changes).filter(([, v]) => v !== undefined);
        assertNoConflict({ ...stored, ...Object.fromEntries(given) }, rules);
      }
      return prisma.automationRule.update({
        where: { id: ruleId, gatewayId: gateway_id },
        data: changes
      });
    });

    // Push updated schedule/rule config to Gateway via retained MQTT topic (FSD §4.8.3, §9.1)
    broker.publishScheduleConfig(gateway_id).catch((err) => {
      console.error('[RULE] Failed to publish config to gateway:', err.message);
    });

    res.json({
      id: rule.id,
      metric: rule.metric ?? metric,
      hysteresis: rule.hysteresis ?? parsedHysteresis,
      cooldown_s: rule.cooldownS ?? parsedCooldown,
      message: 'Rule updated successfully'
    });
  } catch (err) {
    if (err.code === 'P2025') {
      return next(createError('RULE_NOT_FOUND',
        `Rule with id '${req.params.id}' not found`));
    }
    next(err);
  }
}

/**
 * DELETE /gateways/{gateway_id}/rules/{id}
 */
async function deleteRule(req, res, next) {
  try {
    const { gateway_id, id } = req.params;

    await prisma.automationRule.delete({
      where: {
        id: parseInt(id),
        gatewayId: gateway_id
      }
    });

    // Push updated schedule/rule config to Gateway via retained MQTT topic (FSD §4.8.3, §9.1)
    broker.publishScheduleConfig(gateway_id).catch((err) => {
      console.error('[RULE] Failed to publish config to gateway:', err.message);
    });

    res.status(204).send();
  } catch (err) {
    if (err.code === 'P2025') {
      return next(createError('RULE_NOT_FOUND',
        `Rule with id '${req.params.id}' not found`));
    }
    next(err);
  }
}

module.exports = {
  listRules,
  createRule,
  updateRule,
  deleteRule
};
