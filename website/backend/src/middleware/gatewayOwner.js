/**
 * FSD §5 BE-06 — owner check for every route carrying :gateway_id.
 * Attached with router.param('gateway_id', requireGatewayOwner) on all gateway routers.
 * A gateway that does not exist and a gateway owned by someone else give the same 404,
 * so the response does not reveal whether a gateway id exists.
 */
const prisma = require('../config/prisma');
const { createError } = require('./errorHandler');

async function requireGatewayOwner(req, res, next, gatewayId) {
  // req.user is absent only when auth is explicitly disabled outside production (BE-05).
  if (!req.user) return next();
  try {
    const gateway = await prisma.gateway.findUnique({
      where: { id: gatewayId },
      select: { id: true, userId: true }
    });
    if (!gateway || gateway.userId == null || gateway.userId !== req.user.id) {
      return next(createError('GATEWAY_NOT_FOUND', `Gateway '${gatewayId}' not found`));
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireGatewayOwner };
