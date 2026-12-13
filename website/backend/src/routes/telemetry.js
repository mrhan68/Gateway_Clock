const express = require('express');
const router = express.Router({ mergeParams: true });
const { requireGatewayOwner } = require('../middleware/gatewayOwner');

// FSD BE-06: owner check before any handler that takes :gateway_id
router.param('gateway_id', requireGatewayOwner);
const telemetryController = require('../controllers/telemetryController');
const { gatewayIdRules, deviceIdRules, paginationRules, dateRangeRules } = require('../middleware/validation');
const { validationResult } = require('express-validator');

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return next(errors);
  next();
};

// GET /gateways/{gateway_id}/devices/{device_id}/telemetry
router.get('/:gateway_id/devices/:device_id/telemetry',
  [...gatewayIdRules, ...deviceIdRules, ...dateRangeRules, ...paginationRules],
  validate,
  telemetryController.getTelemetry);

// POST /gateways/{gateway_id}/telemetry/backfill
router.post('/:gateway_id/telemetry/backfill',
  gatewayIdRules,
  validate,
  telemetryController.backfillTelemetry);

module.exports = router;
