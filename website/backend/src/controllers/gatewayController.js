/**
 * Controllers for Gateway management.
 */
const crypto = require('crypto');
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const broker = require('../mqtt/broker');

function timingSafePinEqual(storedPin, providedPin) {
  if (typeof storedPin !== 'string' || typeof providedPin !== 'string') return false;
  const a = Buffer.from(storedPin.trim().toUpperCase(), 'utf8');
  const b = Buffer.from(providedPin.trim().toUpperCase(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function effectiveStatus(gw) {
  if (gw.status !== 'online' || !gw.lastSeen) return gw.status;
  const offlineMs = (parseInt(process.env.ALERT_OFFLINE_MINUTES, 10) || 5) * 60 * 1000;
  return Date.now() - new Date(gw.lastSeen).getTime() > offlineMs ? 'offline' : gw.status;
}

/**
 * GET /gateways/{gateway_id}
 */
async function getGateway(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      include: {
        _count: {
          select: { devices: true, schedules: true, automationRules: true }
        }
      }
    });

    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }

    const { _count, claimCode: _cc, claimExpiresAt: _ce, ...gatewayData } = gateway;
    res.json({
      ...gatewayData,
      status: effectiveStatus(gatewayData),
      role: req.gatewayRole || 'owner',
      deviceCount: _count ? (_count.devices ?? 0) : 0
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /gateways/{gateway_id}
 */
async function updateGateway(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const { name, timezone, firmware_version } = req.body;

    // Check existence and ownership
    const existing = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true, userId: true }
    });
    if (!existing) {
      throw createError('GATEWAY_NOT_FOUND',
        `Gateway '${gateway_id}' not found`);
    }

    const updated = await prisma.gateway.update({
      where: { id: gateway_id },
      data: {
        name: name ?? undefined,
        timezone: timezone ?? undefined,
        firmwareVersion: firmware_version ?? undefined
      }
    });

    if (typeof broker.publishScheduleConfig === 'function') {
      broker.publishScheduleConfig(gateway_id).catch((err) => {
        console.error('[GATEWAY] Failed to publish config to gateway:', err.message);
      });
    }

    const { claimCode: _cc, claimExpiresAt: _ce, ...safeUpdated } = updated;
    res.json(safeUpdated);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways  — Register a new gateway
 */
async function createGateway(req, res, next) {
  try {
    const { id, name, timezone } = req.body;

    if (!id || !name) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Fields id and name are required',
          status: 400
        }
      });
    }

    const gateway = await prisma.gateway.create({
      data: {
        id,
        name,
        timezone: timezone || null,
        userId: req.user?.id || null
      }
    });

    res.status(201).json({
      id: gateway.id,
      name: gateway.name,
      message: 'Gateway registered successfully'
    });
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(409).json({
        error: {
          code: 'DEVICE_ID_CONFLICT',
          message: `Gateway '${req.body.id}' already exists`,
          status: 409
        }
      });
    }
    next(err);
  }
}

/**
 * GET /gateways  — List gateways (if user is set)
 */
async function listGateways(req, res, next) {
  try {
    const where = req.user?.id ? { userId: req.user.id } : {};
    const select = {
      id: true,
      name: true,
      imei: true,
      macAddress: true,
      status: true,
      lastSeen: true,
      firmwareVersion: true,
      timezone: true,
      createdAt: true
    };
    const owned = await prisma.gateway.findMany({ where, orderBy: { createdAt: 'desc' }, select });
    const result = owned.map((g) => ({ ...g, status: effectiveStatus(g), role: 'owner' }));

    if (req.user?.id) {
      let memberships = [];
      try {
        if (prisma.gatewayMember && typeof prisma.gatewayMember.findMany === 'function') {
          memberships = (await prisma.gatewayMember.findMany({ where: { userId: req.user.id } })) || [];
        }
      } catch (err) {
        console.error('[gateways] membership lookup failed:', err && err.message);
        memberships = [];
      }
      const ownedIds = new Set(owned.map((g) => g.id));
      const sharedIds = memberships.map((m) => m.gatewayId).filter((id) => !ownedIds.has(id));
      if (sharedIds.length) {
        const shared = await prisma.gateway.findMany({
          where: { id: { in: sharedIds } },
          orderBy: { createdAt: 'desc' },
          select
        });
        for (const g of shared) result.push({ ...g, status: effectiveStatus(g), role: 'viewer' });
      }
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways/claim (PA2: IMEI + 6-char Pairing PIN)
 * User enters IMEI and Pairing PIN in Web App to pair gateway to account.
 */
async function claimGateway(req, res, next) {
  try {
    const rawImei = typeof req.body.imei === 'string' ? req.body.imei.trim() : '';
    const rawPin = req.body.claim_pin !== undefined ? req.body.claim_pin : req.body.claim_code;
    const trimmedName = typeof req.body.name === 'string' ? req.body.name.trim() : '';

    if (!broker.isValidImei(rawImei)) {
      throw createError('VALIDATION_ERROR', 'Valid 15-digit Luhn IMEI is required');
    }
    if (typeof rawPin !== 'string' || !rawPin.trim()) {
      throw createError('VALIDATION_ERROR', 'Pairing PIN is required');
    }

    const gateway = await prisma.gateway.findUnique({
      where: { imei: rawImei }
    });

    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND', `Gateway with IMEI '${rawImei}' not found`);
    }

    if (gateway.userId !== null && gateway.userId !== undefined) {
      return res.status(409).json({
        error: {
          code: 'GATEWAY_ALREADY_CLAIMED',
          message: 'Gateway is already claimed by another user',
          status: 409
        }
      });
    }

    const now = new Date();
    const notExpired = Boolean(gateway.claimExpiresAt) && new Date(gateway.claimExpiresAt).getTime() >= now.getTime();
    if (!notExpired || !timingSafePinEqual(gateway.claimCode, rawPin)) {
      return res.status(403).json({
        error: {
          code: 'CLAIM_PIN_INVALID',
          message: 'Pairing PIN is invalid or has expired',
          status: 403
        }
      });
    }

    const updated = await prisma.gateway.update({
      where: { id: gateway.id },
      data: {
        userId: req.user?.id || null,
        name: trimmedName || gateway.name,
        status: 'online',
        claimCode: null,
        claimExpiresAt: null,
        lastSeen: now
      }
    });

    res.status(200).json({
      id: updated.id,
      imei: updated.imei,
      name: updated.name,
      status: updated.status,
      message: 'Gateway claimed successfully'
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways/:gateway_id/unclaim
 * Owner unclaims gateway and notifies device via MQTT to rotate its Pairing PIN.
 */
async function unclaimGateway(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id }
    });

    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND', `Gateway '${gateway_id}' not found`);
    }

    await prisma.gateway.update({
      where: { id: gateway_id },
      data: {
        userId: null,
        status: 'unclaimed',
        claimCode: null,
        claimExpiresAt: null
      }
    });

    if (prisma.gatewayMember && typeof prisma.gatewayMember.deleteMany === 'function') {
      await prisma.gatewayMember.deleteMany({ where: { gatewayId: gateway_id } });
    }

    if (typeof broker.publishGatewayUnclaim === 'function') {
      broker.publishGatewayUnclaim(gateway_id).catch((err) => {
        console.error('[GATEWAY] Failed to publish unclaim to gateway:', err.message);
      });
    }

    res.status(200).json({
      id: gateway_id,
      status: 'unclaimed',
      message: 'Gateway unclaimed successfully'
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getGateway,
  updateGateway,
  createGateway,
  listGateways,
  claimGateway,
  unclaimGateway,
  isValidImei: broker.isValidImei
};

