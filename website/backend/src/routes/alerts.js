/**
 * Alerts API (GOAL-056).
 * Default export: router for /api/v1/alerts. `.gatewayRouter` is mounted under
 * /api/v1/gateways/:gateway_id (alert-rules, alerts). Ownership/role comes from
 * middleware/gatewayOwner.js (req.gatewayRole 'owner' | 'viewer'); a viewer may only read.
 */
const express = require('express');
const prisma = require('../config/prisma');
const { requireGatewayOwner } = require('../middleware/gatewayOwner');
const { createError } = require('../middleware/errorHandler');

const router = express.Router({ mergeParams: true });
const gatewayRouter = express.Router({ mergeParams: true });
router.gatewayRouter = gatewayRouter;

const METRICS = ['temperature', 'humidity'];
const CONDITIONS = ['gt', 'lt'];
const SEVERITIES = ['info', 'warning', 'critical'];
const LIST_LIMIT = 200;

const ownerCheck = (req, res, next) => requireGatewayOwner(req, res, next, req.params.gateway_id);
function viewerGuard(req, res, next) {
  if (req.method !== 'GET' && req.gatewayRole === 'viewer') {
    return next(createError('FORBIDDEN', 'Read-only access to this gateway'));
  }
  return next();
}
const guards = [ownerCheck, viewerGuard];
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (msg) => createError('VALIDATION_ERROR', msg);
const iso = (d) => (d ? new Date(d).toISOString() : null);

function ruleJson(r) {
  return {
    id: r.id,
    gateway_id: r.gatewayId,
    device_id: r.deviceId,
    metric: r.metric,
    condition: r.condition,
    threshold: r.threshold,
    hysteresis: r.hysteresis,
    close_delay_s: r.closeDelayS,
    severity: r.severity,
    enabled: r.enabled,
    created_at: iso(r.createdAt)
  };
}

function alertJson(a) {
  return {
    id: a.id,
    type: a.type,
    severity: a.severity,
    status: a.status,
    gateway_id: a.gatewayId == null ? null : a.gatewayId,
    device_id: a.deviceId == null ? null : a.deviceId,
    value: a.value == null ? null : a.value,
    message: a.message,
    opened_at: iso(a.openedAt),
    closed_at: iso(a.closedAt)
  };
}

/** Validate a full rule (already merged with defaults/existing). Returns the Prisma data or throws 400. */
function validateRule(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('Body must be a JSON object');
  if (typeof b.device_id !== 'string' || b.device_id.length < 1 || b.device_id.length > 32) {
    throw bad('device_id must be a non-empty string of at most 32 characters');
  }
  if (!METRICS.includes(b.metric)) throw bad('metric must be temperature or humidity');
  if (!CONDITIONS.includes(b.condition)) throw bad('condition must be gt or lt');
  if (typeof b.threshold !== 'number' || !Number.isFinite(b.threshold)) throw bad('threshold must be a number');
  if (typeof b.hysteresis !== 'number' || !Number.isFinite(b.hysteresis) || b.hysteresis < 0) {
    throw bad('hysteresis must be a number >= 0');
  }
  if (!Number.isInteger(b.close_delay_s) || b.close_delay_s < 0 || b.close_delay_s > 86400) {
    throw bad('close_delay_s must be an integer 0..86400');
  }
  if (!SEVERITIES.includes(b.severity)) throw bad('severity must be info, warning or critical');
  if (typeof b.enabled !== 'boolean') throw bad('enabled must be a boolean');
  return {
    deviceId: b.device_id,
    metric: b.metric,
    condition: b.condition,
    threshold: b.threshold,
    hysteresis: b.hysteresis,
    closeDelayS: b.close_delay_s,
    severity: b.severity,
    enabled: b.enabled
  };
}

const FIELDS = ['device_id', 'metric', 'condition', 'threshold', 'hysteresis', 'close_delay_s', 'severity', 'enabled'];
const DEFAULTS = { hysteresis: 0.5, close_delay_s: 60, severity: 'warning', enabled: true };

function parseRuleId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw bad('id must be a positive integer');
  return id;
}

function parseStatus(req) {
  const s = req.query.status;
  if (s === undefined || s === '') return null;
  if (s !== 'open' && s !== 'closed') throw bad('status must be open or closed');
  return s;
}

function sortNewest(list) {
  return list
    .slice()
    .sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt) || (b.id || 0) - (a.id || 0))
    .slice(0, LIST_LIMIT);
}

// ─── gateway-scoped ───

gatewayRouter.get('/alert-rules', guards, wrap(async (req, res) => {
  const rules = await prisma.alertRule.findMany({
    where: { gatewayId: req.params.gateway_id }, orderBy: { id: 'asc' }
  });
  res.json((rules || []).map(ruleJson));
}));

gatewayRouter.post('/alert-rules', guards, wrap(async (req, res) => {
  const data = validateRule({ ...DEFAULTS, ...(req.body && typeof req.body === 'object' ? req.body : {}) });
  const rule = await prisma.alertRule.create({ data: { gatewayId: req.params.gateway_id, ...data } });
  res.status(201).json(ruleJson(rule));
}));

gatewayRouter.put('/alert-rules/:id', guards, wrap(async (req, res) => {
  const id = parseRuleId(req);
  const gatewayId = req.params.gateway_id;
  const existing = await prisma.alertRule.findFirst({ where: { id, gatewayId } });
  if (!existing || existing.gatewayId !== gatewayId) throw createError('RULE_NOT_FOUND', `Alert rule '${id}' not found`);
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const merged = {
    device_id: existing.deviceId, metric: existing.metric, condition: existing.condition,
    threshold: existing.threshold, hysteresis: existing.hysteresis, close_delay_s: existing.closeDelayS,
    severity: existing.severity, enabled: existing.enabled
  };
  for (const k of FIELDS) if (body[k] !== undefined) merged[k] = body[k];
  const data = validateRule(merged);
  const rule = await prisma.alertRule.update({ where: { id }, data });
  if (!data.enabled) {
    await prisma.alert.updateMany({
      where: { alertRuleId: id, status: 'open' }, data: { status: 'closed', closedAt: new Date() }
    });
  }
  res.status(200).json(ruleJson(rule));
}));

gatewayRouter.delete('/alert-rules/:id', guards, wrap(async (req, res) => {
  const id = parseRuleId(req);
  const gatewayId = req.params.gateway_id;
  const existing = await prisma.alertRule.findFirst({ where: { id, gatewayId } });
  if (!existing || existing.gatewayId !== gatewayId) throw createError('RULE_NOT_FOUND', `Alert rule '${id}' not found`);
  await prisma.alert.updateMany({
    where: { alertRuleId: id, status: 'open' }, data: { status: 'closed', closedAt: new Date() }
  });
  await prisma.alertRule.delete({ where: { id } });
  res.status(204).end();
}));

gatewayRouter.get('/alerts', guards, wrap(async (req, res) => {
  const status = parseStatus(req);
  const where = { gatewayId: req.params.gateway_id };
  if (status) where.status = status;
  const alerts = (await prisma.alert.findMany({ where })) || [];
  res.json(sortNewest(alerts.filter((a) => !status || a.status === status)).map(alertJson));
}));

// ─── all gateways the user can view ───

router.get('/', wrap(async (req, res) => {
  const status = parseStatus(req);
  const userId = req.user && req.user.id;
  const ids = new Set();
  const owned = (await prisma.gateway.findMany({ where: { userId } })) || [];
  for (const g of owned) if (g.userId === userId) ids.add(g.id);
  if (prisma.gatewayMember) {
    const shared = (await prisma.gatewayMember.findMany({ where: { userId } })) || [];
    for (const m of shared) ids.add(m.gatewayId);
  }
  const all = [];
  for (const gatewayId of ids) {
    const where = { gatewayId };
    if (status) where.status = status;
    all.push(...((await prisma.alert.findMany({ where })) || []).filter((a) => a.gatewayId === gatewayId));
  }
  const own = (await prisma.alert.findMany({ where: { userId, type: 'login_failures' } })) || [];
  all.push(...own.filter((a) => a.userId === userId && a.type === 'login_failures'));
  res.json(sortNewest(all.filter((a) => !status || a.status === status)).map(alertJson));
}));

module.exports = router;
