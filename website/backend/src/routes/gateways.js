const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const gatewayController = require('../controllers/gatewayController');
const { isValidImei } = require('../mqtt/broker');

const claimLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: {
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many claim attempts, please try again later.',
      status: 429
    }
  }
});

// GET /gateways — list all gateways
router.get('/', gatewayController.listGateways);

// POST /gateways — register a new gateway
router.post('/', [
  body('id').trim().isLength({ min: 1, max: 32 }).matches(/^[a-zA-Z0-9_-]+$/),
  body('name').trim().isLength({ min: 1, max: 64 }),
  body('timezone').optional().isString(),
  (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return next(errors);
    }
    next();
  }
], gatewayController.createGateway);

// POST /gateways/register-claim — Gateway registers initial claim code (FSD §8.2)
router.post('/register-claim', [
  body('mac_address').trim().isLength({ min: 11, max: 18 }),
  body('claim_code').optional().trim().isLength({ min: 4, max: 16 }),
  body('gateway_id').optional().trim(),
  body('firmware_version').optional().isString(),
  (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return next(errors);
    next();
  }
], gatewayController.registerClaim);

// POST /gateways/claim — User claims gateway from Web App (PA2: IMEI + 6-char Pairing PIN)
router.post('/claim', claimLimiter, [
  body('imei').trim().custom((val) => isValidImei(val)).withMessage('Valid 15-digit Luhn IMEI is required'),
  body('claim_pin').optional().isString().trim().notEmpty(),
  body('claim_code').optional().isString().trim().notEmpty(),
  body('name').optional({ checkFalsy: true }).trim().isLength({ min: 1, max: 64 }),
  (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return next(errors);
    if (!req.body.claim_pin && !req.body.claim_code) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Pairing PIN is required',
          status: 400
        }
      });
    }
    next();
  }
], gatewayController.claimGateway);

// POST /gateways/{gateway_id}/unclaim — Owner unclaims gateway
router.post('/:gateway_id/unclaim', gatewayController.unclaimGateway);

// GET /gateways/{gateway_id}
router.get('/:gateway_id', gatewayController.getGateway);

// PUT /gateways/{gateway_id}
router.put('/:gateway_id', gatewayController.updateGateway);

module.exports = router;
