const express = require('express');
const router = express.Router({ mergeParams: true });
const { requireGatewayOwner, auditWrites } = require('../middleware/gatewayOwner');

// FSD BE-06: owner check before any handler that takes :gateway_id
router.param('gateway_id', requireGatewayOwner);
const deviceController = require('../controllers/deviceController');
const { deviceRules, commandRules, gatewayIdRules, deviceIdRules } = require('../middleware/validation');
const { validationResult } = require('express-validator');

// Validation middleware helper
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return next(errors);
  next();
};

// GET /gateways/{gateway_id}/devices
router.get('/:gateway_id/devices', gatewayIdRules, validate, deviceController.listDevices);

// GET /gateways/{gateway_id}/devices/discovered (in-memory, owner-checked via router.param)
router.get('/:gateway_id/devices/discovered', gatewayIdRules, validate, deviceController.listDiscoveredDevices);

// POST /gateways/{gateway_id}/devices
router.post('/:gateway_id/devices', [...gatewayIdRules, ...deviceRules], validate,
  auditWrites('device.create', (req) => `device_id=${String(req.body.device_id).slice(0, 32)}`), deviceController.createDevice);

// PUT /gateways/{gateway_id}/devices/{device_id}
router.put('/:gateway_id/devices/:device_id',
  [...gatewayIdRules, ...deviceIdRules, ...deviceRules], validate,
  auditWrites('device.update', (req) => `device_id=${req.params.device_id}`), deviceController.updateDevice);

// DELETE /gateways/{gateway_id}/devices/{device_id}
router.delete('/:gateway_id/devices/:device_id',
  [...gatewayIdRules, ...deviceIdRules], validate,
  auditWrites('device.delete', (req) => `device_id=${req.params.device_id}`), deviceController.deleteDevice);

// POST /gateways/{gateway_id}/devices/{device_id}/command
router.post('/:gateway_id/devices/:device_id/command',
  [...gatewayIdRules, ...deviceIdRules, ...commandRules], validate,
  auditWrites('device.command', (req) => `device_id=${req.params.device_id} command=${String(req.body.command).slice(0, 16)}`),
  deviceController.sendDeviceCommand);

module.exports = router;
