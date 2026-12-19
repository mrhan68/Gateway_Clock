const express = require('express');
const router = express.Router({ mergeParams: true });
const { requireGatewayOwner, auditWrites } = require('../middleware/gatewayOwner');

// FSD BE-06: owner check before any handler that takes :gateway_id
router.param('gateway_id', requireGatewayOwner);
const ruleController = require('../controllers/ruleController');
const { ruleRules, gatewayIdRules, numericIdRules } = require('../middleware/validation');
const { validationResult } = require('express-validator');

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return next(errors);
  next();
};

// GET /gateways/{gateway_id}/rules
router.get('/:gateway_id/rules', gatewayIdRules, validate, ruleController.listRules);

// POST /gateways/{gateway_id}/rules
router.post('/:gateway_id/rules', [...gatewayIdRules, ...ruleRules], validate,
  auditWrites('rule.create', (req) => `sensor=${req.body.sensor_device_id} target=${req.body.target_device_id}`), ruleController.createRule);

// PUT /gateways/{gateway_id}/rules/{id}
router.put('/:gateway_id/rules/:id',
  [...gatewayIdRules, ...numericIdRules('id'), ...ruleRules], validate,
  auditWrites('rule.update', (req) => `rule_id=${req.params.id}`), ruleController.updateRule);

// DELETE /gateways/{gateway_id}/rules/{id}
router.delete('/:gateway_id/rules/:id',
  [...gatewayIdRules, numericIdRules('id')], validate,
  auditWrites('rule.delete', (req) => `rule_id=${req.params.id}`), ruleController.deleteRule);

module.exports = router;
