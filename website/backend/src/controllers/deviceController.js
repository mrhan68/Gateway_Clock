/**
 * Controllers for Device management and device commands.
 */
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const { GATEWAY_LIMITS, assertBelowLimit } = require('./limits');
const relay = require('../mqtt/relay');
const broker = require('../mqtt/broker');
const { getAliasCandidates, recordPendingCommand } = require('../mqtt/relayAliases');
const { effectiveStatus, effectiveDeviceStatus } = require('../services/onlineStatus');
const alerts = require('../services/alerts');
const { ensureGatewayRelays } = require('../services/gatewayRelays');
const crypto = require('crypto');

function safeParseJson(str, fallback = []) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function formatCapabilitiesForDb(caps) {
  if (!caps) return null;
  if (typeof caps === 'string') {
    try {
      const parsed = JSON.parse(caps);
      return JSON.stringify(parsed);
    } catch {
      const arr = caps.split(',').map(s => s.trim()).filter(Boolean);
      return JSON.stringify(arr);
    }
  }
  return JSON.stringify(caps);
}

// BLE list changed: retained config/devices (new firmware) + schedule config with ble_sensors
// (firmware <= 2.2.1). Fire and forget, failures are logged only.
function publishBleConfig(gatewayId) {
  const log = (err) => console.error('[DEVICE] Failed to publish BLE config to gateway:', err.message);
  if (typeof broker.publishDevicesConfig === 'function') {
    Promise.resolve(broker.publishDevicesConfig(gatewayId)).catch(log);
  }
  if (typeof broker.publishScheduleConfig === 'function') {
    Promise.resolve(broker.publishScheduleConfig(gatewayId, { skipDevices: true })).catch(log);
  }
}

/**
 * GET /gateways/{gateway_id}/devices/discovered — in-memory list (GOAL-012).
 * Owner check is done by router.param('gateway_id').
 */
async function listDiscoveredDevices(req, res, next) {
  try {
    const list = await broker.getDiscoveredDevices(req.params.gateway_id);
    res.json(Array.isArray(list) ? list : []);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /gateways/{gateway_id}/devices
 */
async function listDevices(req, res, next) {
  try {
    const { gateway_id } = req.params;

    // Verify gateway exists
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true, status: true, lastSeen: true }
    });
    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }
    const gatewayStatus = effectiveStatus(gateway);

    const devices = await prisma.device.findMany({
      where: { gatewayId: gateway_id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        deviceId: true,
        name: true,
        deviceType: true,
        protocol: true,
        macAddress: true,
        mqttTopic: true,
        capabilities: true,
        status: true,
        lastSeen: true,
        lastValue: true,
        createdAt: true
      }
    });

    // Format for frontend (camelCase)
    const formatted = devices.map(d => ({
      id: d.id,
      device_id: d.deviceId,
      name: d.name,
      device_type: d.deviceType,
      protocol: d.protocol,
      mac_address: d.macAddress,
      mqtt_topic: d.mqttTopic,
      capabilities: safeParseJson(d.capabilities, []),
      status: effectiveDeviceStatus(d, gatewayStatus),
      last_seen: d.lastSeen,
      last_value: d.lastValue,
      created_at: d.createdAt
    }));

    res.json(formatted);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways/{gateway_id}/devices
 */
async function createDevice(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const { device_id, name, device_type, protocol, mac_address, mqtt_topic, capabilities } = req.body;

    // Verify gateway exists
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true }
    });
    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }

    if (protocol === 'ble') {
      await assertBelowLimit('device', { gatewayId: gateway_id, protocol: 'ble' }, GATEWAY_LIMITS.bleSensors, 'BLE sensors');
    }

    // Check if device_id already exists
    const existing = await prisma.device.findFirst({
      where: { gatewayId: gateway_id, deviceId: device_id }
    });
    if (existing) {
      throw createError('DEVICE_ID_CONFLICT',
        `Device '${device_id}' already exists in gateway '${gateway_id}'`);
    }

    // Validate protocol-specific fields
    if (protocol === 'ble' && !mac_address) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'mac_address is required for BLE devices',
          status: 400
        }
      });
    }
    if (protocol === 'mqtt' && !mqtt_topic) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'mqtt_topic is required for MQTT devices',
          status: 400
        }
      });
    }

    const device = await prisma.device.create({
      data: {
        deviceId: device_id,
        gatewayId: gateway_id,
        name,
        deviceType: device_type,
        protocol,
        macAddress: mac_address || null,
        mqttTopic: mqtt_topic || null,
        capabilities: formatCapabilitiesForDb(capabilities)
      }
    });

    if (protocol === 'ble' && typeof broker.publishScheduleConfig === 'function') {
      publishBleConfig(gateway_id);
    }

    res.status(201).json({
      id: device.id,
      device_id: device.deviceId,
      message: 'Device created successfully'
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /gateways/{gateway_id}/devices/{device_id}
 */
async function updateDevice(req, res, next) {
  try {
    const { gateway_id, device_id } = req.params;
    const { name, device_type, protocol, mac_address, mqtt_topic, capabilities } = req.body;

    const device = await prisma.device.update({
      where: {
        gatewayId_deviceId: {
          gatewayId: gateway_id,
          deviceId: device_id
        }
      },
      data: {
        name: name ?? undefined,
        deviceType: device_type ?? undefined,
        protocol: protocol ?? undefined,
        macAddress: mac_address ?? undefined,
        mqttTopic: mqtt_topic ?? undefined,
        capabilities: capabilities !== undefined ? formatCapabilitiesForDb(capabilities) : undefined
      }
    });

    if (!device) {
      throw createError('DEVICE_NOT_FOUND',
        `Device '${device_id}' not found in gateway '${gateway_id}'`);
    }

    if ((device.protocol === 'ble' || protocol === 'ble') && typeof broker.publishScheduleConfig === 'function') {
      publishBleConfig(gateway_id);
    }

    res.json({ id: device.id, device_id: device.deviceId });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /gateways/{gateway_id}/devices/{device_id}
 */
async function deleteDevice(req, res, next) {
  const { gateway_id, device_id } = req.params;
  try {
    // A relay is stored under its physical id and its alias (relay_1 / fan_01): both go together.
    const ids = getAliasCandidates(device_id);
    const ruleWhere = {
      gatewayId: gateway_id,
      OR: [
        { sensorDeviceId: device_id },
        { targetDeviceId: ids.length > 1 ? { in: ids } : device_id }
      ]
    };
    const ruleRefs = await prisma.automationRule.count({ where: ruleWhere });

    // First, so that an unknown device (P2025) leaves the rules alone.
    const deleted = await prisma.device.delete({
      where: {
        gatewayId_deviceId: {
          gatewayId: gateway_id,
          deviceId: device_id
        }
      }
    });
    if (ids.length > 1 && typeof prisma.device.deleteMany === 'function') {
      await prisma.device.deleteMany({ where: { gatewayId: gateway_id, deviceId: { in: ids } } });
    }
    // A built-in relay cannot go away: deleting it only resets its row and removes its rules.
    if (ids.length > 1) await ensureGatewayRelays(gateway_id);
    if (ruleRefs > 0) {
      // Cascade delete — FSD says "delete device + related rules"
      await prisma.automationRule.deleteMany({ where: ruleWhere });
    }

    // The gateway keeps its own copy of the rules: tell it whenever the rules or the BLE list changed.
    if (deleted?.protocol === 'ble' && typeof broker.publishScheduleConfig === 'function') {
      publishBleConfig(gateway_id);
    } else if (ruleRefs > 0 && typeof broker.publishScheduleConfig === 'function') {
      Promise.resolve(broker.publishScheduleConfig(gateway_id)).catch((err) =>
        console.error('[DEVICE] Failed to publish rules to gateway:', err.message));
    }

    try {
      await alerts.onDeviceDeleted(gateway_id, device_id);
    } catch (err) {
      // the device is already gone, so the delete itself still succeeded
      console.error('[DEVICE] Failed to clean up alerts of the deleted device:', err.message);
    }

    res.status(204).send();
  } catch (err) {
    if (err.code === 'P2025') {
      return next(createError('DEVICE_NOT_FOUND',
        `Device '${device_id}' not found in gateway '${gateway_id}'`));
    }
    next(err);
  }
}

/**
 * POST /gateways/{gateway_id}/devices/{device_id}/command (FSD §8.3)
 * Sends a command to a device via MQTT → Gateway.
 */
async function sendDeviceCommand(req, res, next) {
  try {
    const { gateway_id, device_id } = req.params;
    const { command, ttl_seconds } = req.body;
    const commandId = crypto.randomUUID();

    // Verify device exists (match physical relay ID or web alias)
    const candidates = getAliasCandidates(device_id);
    const device = await prisma.device.findFirst({
      where: {
        gatewayId: gateway_id,
        deviceId: candidates.length > 1 ? { in: candidates } : device_id
      },
      select: { id: true, deviceId: true, protocol: true }
    });
    if (!device) {
      throw createError('DEVICE_NOT_FOUND',
        `Device '${device_id}' not found in gateway '${gateway_id}'`);
    }

    // Relay command via MQTT with FSD §9.2 format
    const result = await relay.sendCommand({
      gatewayId: gateway_id,
      deviceId: device_id,
      command,
      commandId,
      ttlSeconds: ttl_seconds || 60
    });

    if (!result.success) {
      if (result.offline) {
        throw createError('GATEWAY_OFFLINE', result.message);
      }
      throw createError('INTERNAL_ERROR', result.message);
    }

    recordPendingCommand(commandId, {
      gatewayId: gateway_id,
      deviceId: device_id,
      state: String(command || '').trim().toUpperCase(),
      timestamp: Date.now()
    });

    res.status(202).json({
      command_id: commandId,
      status: 'QUEUED',
      message: result.message
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listDevices,
  listDiscoveredDevices,
  createDevice,
  updateDevice,
  deleteDevice,
  sendDeviceCommand
};
