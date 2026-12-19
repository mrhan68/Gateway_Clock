const express = require('express');
const router = express.Router({ mergeParams: true });
const { requireGatewayOwner, auditWrites } = require('../middleware/gatewayOwner');

// FSD BE-06: owner check before any handler that takes :gateway_id
router.param('gateway_id', requireGatewayOwner);
const scheduleController = require('../controllers/scheduleController');
const { scheduleRules, gatewayIdRules, numericIdRules } = require('../middleware/validation');
const { body, validationResult } = require('express-validator');

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return next(errors);
  next();
};

// GET /gateways/{gateway_id}/schedules?type=...
router.get('/:gateway_id/schedules', gatewayIdRules, validate, scheduleController.listSchedules);

// POST /gateways/{gateway_id}/schedules
router.post('/:gateway_id/schedules', [...gatewayIdRules, ...scheduleRules], validate,
  auditWrites('schedule.create', () => 'create'), scheduleController.createSchedule);

// PUT /gateways/{gateway_id}/schedules/{id}
router.put('/:gateway_id/schedules/:id',
  [...gatewayIdRules, ...numericIdRules('id'), ...scheduleRules], validate,
  auditWrites('schedule.update', (req) => `schedule_id=${req.params.id}`), scheduleController.updateSchedule);

// DELETE /gateways/{gateway_id}/schedules/{id}
router.delete('/:gateway_id/schedules/:id',
  [...gatewayIdRules, numericIdRules('id')], validate,
  auditWrites('schedule.delete', (req) => `schedule_id=${req.params.id}`), scheduleController.deleteSchedule);

// PATCH /gateways/{gateway_id}/schedules/{id}/toggle
router.patch('/:gateway_id/schedules/:id/toggle',
  [...gatewayIdRules, numericIdRules('id'),
    body('enabled').isBoolean().withMessage('enabled must be boolean')],
  validate,
  auditWrites('schedule.toggle', (req) => `schedule_id=${req.params.id} enabled=${req.body.enabled}`), scheduleController.toggleSchedule);

module.exports = router;
