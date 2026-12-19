/**
 * FSD §5 BE-06 + GOAL-055 — access check for every route carrying :gateway_id.
 *
 * Roles: owner = Gateway.userId, viewer = a GatewayMember row. The role is put on
 * `req.gatewayRole` ('owner' | 'viewer'). Anyone else gets 404 GATEWAY_NOT_FOUND
 * (the same answer as for a gateway that does not exist).
 * A viewer may only read: POST/PUT/PATCH/DELETE answer 403 FORBIDDEN here, before
 * validation, DB writes or MQTT publishes, and the attempt is audited as 'denied'.
 *
 * Usage:
 *   - routers whose routes contain ':gateway_id':  router.param('gateway_id', requireGatewayOwner)
 *   - routers mounted under '/gateways/:gateway_id' (param is in the mount path, so
 *     router.param does not fire):  router.use(gatewayAccess)  or
 *     router.use('/some-path', gatewayAccess)
 *   - owner-only handlers: add requireOwnerRole after it.
 * auditWrites(action, detailFn) wraps a mutating handler and records success/failure.
 */
const prisma = require('../config/prisma');
const { createError } = require('./errorHandler');
const { recordAudit } = require('../services/audit');

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function inferAction(req) {
  const url = String(req.originalUrl || req.url || '').split('?')[0];
  const rest = url.replace(/^.*\/gateways\/[^/]+\/?/, '').split('/').filter(Boolean);
  const m = req.method;
  const verb = m === 'POST' ? 'create' : m === 'DELETE' ? 'delete' : 'update';
  const area = rest[0];
  if (!area) return 'gateway.update';
  if (area === 'unclaim') return 'gateway.unclaim';
  if (area === 'members') return m === 'DELETE' ? 'member.remove' : 'member.add';
  if (area === 'devices') return rest[2] === 'command' ? 'device.command' : `device.${verb}`;
  if (area === 'rules') return `rule.${verb}`;
  if (area === 'schedules') return rest[2] === 'toggle' ? 'schedule.toggle' : `schedule.${verb}`;
  if (area === 'alert-rules') return `alert_rule.${verb}`;
  if (area === 'telemetry') return 'telemetry.backfill';
  return `gateway.${area}`;
}

function actorOf(req) {
  return { userId: req.user ? req.user.id : null, username: req.user ? req.user.username : null };
}

async function requireGatewayOwner(req, res, next, gatewayId) {
  // req.user is absent only when auth is explicitly disabled outside production (BE-05).
  if (!req.user) return next();
  try {
    const gateway = await prisma.gateway.findUnique({
      where: { id: gatewayId },
      select: { id: true, userId: true }
    });
    if (!gateway) {
      return next(createError('GATEWAY_NOT_FOUND', `Gateway '${gatewayId}' not found`));
    }
    let role = null;
    if (gateway.userId != null && gateway.userId === req.user.id) {
      role = 'owner';
    } else {
      // Fail closed: no membership table/row, or a lookup error, means "not a member" (404 below).
      let member = null;
      try {
        if (prisma.gatewayMember && typeof prisma.gatewayMember.findFirst === 'function') {
          member = await prisma.gatewayMember.findFirst({
            where: { gatewayId, userId: req.user.id }
          });
        }
      } catch (err) {
        console.error('[gatewayOwner] membership lookup failed:', err && err.message);
        member = null;
      }
      if (member && member.gatewayId === gatewayId && member.userId === req.user.id) role = 'viewer';
    }
    if (!role) {
      return next(createError('GATEWAY_NOT_FOUND', `Gateway '${gatewayId}' not found`));
    }
    req.gatewayRole = role;

    if (role === 'viewer' && !READ_METHODS.has(req.method)) {
      await recordAudit({
        req,
        ...actorOf(req),
        action: inferAction(req),
        result: 'denied',
        gatewayId,
        detail: `${req.method} by viewer`
      });
      return next(createError('FORBIDDEN', 'Viewers have read-only access to this gateway'));
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

/** Plain middleware form for routers mounted under /gateways/:gateway_id. */
function gatewayAccess(req, res, next) {
  return requireGatewayOwner(req, res, next, req.params.gateway_id);
}

/** Rejects non-owners (use after gatewayAccess / router.param). */
function requireOwnerRole(req, res, next) {
  if (req.user && req.gatewayRole !== 'owner') {
    return next(createError('FORBIDDEN', 'Only the gateway owner can do this'));
  }
  return next();
}

/**
 * Audit a mutating handler: the row is written (success if status < 400, else failure)
 * before the response is flushed. detailFn(req) must return ids only, never secrets/values.
 */
function auditWrites(action, detailFn) {
  return function auditMiddleware(req, res, next) {
    const origEnd = res.end;
    res.end = function patchedEnd(...args) {
      res.end = origEnd;
      let detail = null;
      try { detail = detailFn ? detailFn(req) : null; } catch { detail = null; }
      recordAudit({
        req,
        ...actorOf(req),
        action,
        result: res.statusCode < 400 ? 'success' : 'failure',
        gatewayId: req.params.gateway_id,
        detail: detail || `status ${res.statusCode}`
      }).then(() => origEnd.apply(res, args), () => origEnd.apply(res, args));
      return res;
    };
    next();
  };
}

module.exports = { requireGatewayOwner, gatewayAccess, requireOwnerRole, auditWrites, inferAction };
