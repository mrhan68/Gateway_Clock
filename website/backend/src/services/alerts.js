/**
 * Alert evaluation (GOAL-056, GOAL-057). Web-only: alerts are rows in the Alert table.
 *   - threshold alerts from live telemetry (hysteresis + close delay)
 *   - gateway_offline / sensor_offline alerts (LWT status + periodic check)
 *   - sensor_unstable alerts (gateway event, closed by the periodic check)
 * Every entry point is safe to call from the MQTT handlers: callers wrap in try/catch,
 * and errors thrown here only mean "alert not updated".
 */
const prisma = require('../config/prisma');
const { offlineLimitMs } = require('./onlineStatus');
const { isValidDeviceId, parseTimestamp } = require('../validation/telemetry');

const MONITOR_INTERVAL_MS = 60 * 1000;
const UNSTABLE_QUIET_MS = 60 * 60 * 1000; // GOAL-079: closes this long after the last drop
let monitorTimer = null;

const toDate = (v) => (v instanceof Date ? v : new Date(v == null ? Date.now() : v));
const ts = (v) => (v == null ? null : toDate(v).getTime());

async function closeAlerts(where, now) {
  await prisma.alert.updateMany({
    where: { ...where, status: 'open' },
    data: { status: 'closed', closedAt: now }
  });
}

/**
 * The device was removed: its alert rules go with it, then its open alerts are closed. Rules first,
 * because the gateway may still report the sensor and would re-open a threshold alert.
 */
async function onDeviceDeleted(gatewayId, deviceId) {
  if (!gatewayId || !deviceId) return;
  await prisma.alertRule.deleteMany({ where: { gatewayId, deviceId } });
  await closeAlerts({ gatewayId, deviceId }, new Date());
}

async function openAlertOnce(where, data, now) {
  const existing = await prisma.alert.findFirst({ where: { ...where, status: 'open' } });
  if (existing) return existing;
  return prisma.alert.create({
    data: { ...where, ...data, status: 'open', openedAt: now, closedAt: null, normalSince: null }
  });
}

// ─── threshold alerts ───

function isCrossing(rule, value) {
  return rule.condition === 'gt' ? value > rule.threshold : value < rule.threshold;
}

function isNormal(rule, value) {
  const h = Number(rule.hysteresis) || 0;
  return rule.condition === 'gt' ? value < rule.threshold - h : value > rule.threshold + h;
}

async function evaluateRule(rule, value, now) {
  const open = await prisma.alert.findFirst({ where: { alertRuleId: rule.id, status: 'open' } });
  if (!open) {
    if (!isCrossing(rule, value)) return;
    const cmp = rule.condition === 'gt' ? '>' : '<';
    await prisma.alert.create({
      data: {
        type: 'threshold',
        severity: rule.severity || 'warning',
        status: 'open',
        gatewayId: rule.gatewayId,
        deviceId: rule.deviceId,
        alertRuleId: rule.id,
        value,
        message: `${rule.deviceId} ${rule.metric} ${value} ${cmp} ${rule.threshold}`,
        openedAt: now,
        closedAt: null,
        normalSince: null
      }
    });
    return;
  }
  if (!isNormal(rule, value)) {
    // still (or again) not normal: the close delay restarts
    if (open.normalSince != null) {
      await prisma.alert.update({ where: { id: open.id }, data: { normalSince: null } });
    }
    return;
  }
  const since = open.normalSince != null ? ts(open.normalSince) : now.getTime();
  const delayMs = (Number(rule.closeDelayS) || 0) * 1000;
  if (now.getTime() - since >= delayMs) {
    await prisma.alert.update({
      where: { id: open.id },
      data: { status: 'closed', closedAt: now, normalSince: new Date(since) }
    });
  } else if (open.normalSince == null) {
    await prisma.alert.update({ where: { id: open.id }, data: { normalSince: now } });
  }
}

/** Live reading. Closes offline alerts of the sensor/gateway, then evaluates threshold rules. */
async function onTelemetry({ gatewayId, deviceId, metric, value, now } = {}) {
  if (!gatewayId || !deviceId) return;
  const at = toDate(now);
  await closeAlerts({ type: 'sensor_offline', gatewayId, deviceId }, at);
  await closeAlerts({ type: 'gateway_offline', gatewayId }, at);
  if (typeof value !== 'number' || !Number.isFinite(value)) return;

  const rules = await prisma.alertRule.findMany({ where: { gatewayId, deviceId, metric } });
  for (const rule of rules || []) {
    if (rule.enabled === false) continue;
    if (rule.gatewayId !== gatewayId || rule.deviceId !== deviceId || rule.metric !== metric) continue;
    await evaluateRule(rule, value, at);
  }
}

// ─── offline alerts ───

async function claimedGateway(gatewayId) {
  const gw = await prisma.gateway.findUnique({ where: { id: gatewayId } });
  return gw && gw.userId != null ? gw : null;
}

async function openGatewayOffline(gw, now) {
  await openAlertOnce(
    { type: 'gateway_offline', gatewayId: gw.id },
    { severity: 'warning', deviceId: null, value: null, message: `Gateway '${gw.name || gw.id}' is offline` },
    now
  );
}

/** LWT / status message: 'offline' opens the gateway alert at once, 'online' closes it. */
async function onGatewayStatus(gatewayId, status) {
  if (!gatewayId) return;
  const s = String(status == null ? '' : status).trim();
  const now = new Date();
  if (s === 'online') {
    await closeAlerts({ type: 'gateway_offline', gatewayId }, now);
    return;
  }
  const gw = await claimedGateway(gatewayId);
  if (!gw) return;
  await openGatewayOffline(gw, now);
}

// ─── unstable sensors (GOAL-079) ───
// An open sensor_unstable alert keeps the time of the last drop in `normalSince` (quiet since then).
// The column is otherwise used only by threshold alerts, and being stored it survives a restart.

/** sensor_unstable event of a gateway. Bad, stale or unknown-sensor events change nothing. */
async function onSensorUnstable({ gatewayId, event, now } = {}) {
  const deviceId = event && event.device_id;
  const ageS = event && event.last_drop_age_s;
  if (!gatewayId || !isValidDeviceId(deviceId)) return;
  if (typeof ageS !== 'number' || !Number.isFinite(ageS) || ageS < 0) return;

  const at = toDate(now);
  // `timestamp` is the sending time; without a usable one (or one in the future) the receipt time counts.
  const sent = parseTimestamp(event.timestamp);
  const lastDrop = new Date((sent && sent < at ? sent : at).getTime() - ageS * 1000);
  if (at.getTime() - lastDrop.getTime() >= UNSTABLE_QUIET_MS) return;

  const device = await prisma.device.findFirst({ where: { gatewayId, deviceId } });
  if (!device || device.deviceType !== 'sensor') return;

  const where = { type: 'sensor_unstable', gatewayId, deviceId };
  const open = await prisma.alert.findFirst({ where: { ...where, status: 'open' } });
  if (open) {
    // a repeated or late event must not move the last drop backwards
    if (open.normalSince == null || ts(open.normalSince) < lastDrop.getTime()) {
      await prisma.alert.update({ where: { id: open.id }, data: { normalSince: lastDrop } });
    }
    return;
  }
  const label = device.name && device.name !== deviceId ? `'${device.name}' (${deviceId})` : `'${deviceId}'`;
  await prisma.alert.create({
    data: {
      ...where,
      severity: 'warning',
      status: 'open',
      value: null,
      message: `Cảm biến ${label} mất tín hiệu hoặc báo lỗi nhiều lần liên tiếp`,
      openedAt: at,
      closedAt: null,
      normalSince: lastDrop
    }
  });
}

/** Independent of the gateway: an offline gateway cannot report further drops anyway. */
async function closeQuietUnstable(now) {
  const open = (await prisma.alert.findMany({ where: { type: 'sensor_unstable', status: 'open' } })) || [];
  for (const a of open) {
    if (a.type !== 'sensor_unstable' || a.status !== 'open') continue;
    if (now.getTime() - ts(a.normalSince ?? a.openedAt) < UNSTABLE_QUIET_MS) continue;
    // matching normalSince: a drop reported since the read keeps the alert open
    await closeAlerts({ id: a.id, normalSince: a.normalSince ?? null }, now);
  }
}

async function checkOfflineAlerts({ now } = {}) {
  const at = toDate(now);
  await closeQuietUnstable(at);
  const cutoff = at.getTime() - offlineLimitMs();
  const gateways = ((await prisma.gateway.findMany({ where: {} })) || []).filter((g) => g.userId != null);
  if (gateways.length === 0) return;
  const open = ((await prisma.alert.findMany({ where: { status: 'open' } })) || []);
  const hasOpen = (type, gatewayId, deviceId) =>
    open.some((a) => a.status === 'open' && a.type === type && a.gatewayId === gatewayId &&
      (deviceId === undefined || a.deviceId === deviceId));

  const healthy = new Set();
  for (const gw of gateways) {
    const lastSeen = ts(gw.lastSeen);
    const stale = lastSeen != null && lastSeen < cutoff;
    if (gw.status === 'offline' || stale) {
      if (stale && gw.status === 'online') {
        await prisma.gateway.updateMany({ where: { id: gw.id, status: 'online' }, data: { status: 'offline' } });
      }
      if (!hasOpen('gateway_offline', gw.id)) {
        await openGatewayOffline(gw, at);
        open.push({ type: 'gateway_offline', gatewayId: gw.id, status: 'open', deviceId: null });
      }
    } else if (lastSeen != null) {
      healthy.add(gw.id);
    }
  }
  const devices = await prisma.device.findMany({ where: { deviceType: 'sensor' } });
  if (!Array.isArray(devices)) return;

  // sensor_offline alerts left behind by sensors removed before onDeviceDeleted() existed
  const known = new Set(devices.map((d) => `${d.gatewayId}/${d.deviceId}`));
  for (const a of open) {
    if (a.type !== 'sensor_offline' || a.status !== 'open' || known.has(`${a.gatewayId}/${a.deviceId}`)) continue;
    await closeAlerts({ type: 'sensor_offline', gatewayId: a.gatewayId, deviceId: a.deviceId }, at);
  }

  for (const dev of devices) {
    if (dev.deviceType !== 'sensor' || !healthy.has(dev.gatewayId)) continue;
    const lastSeen = ts(dev.lastSeen);
    if (lastSeen == null || lastSeen >= cutoff) continue;
    if (hasOpen('sensor_offline', dev.gatewayId, dev.deviceId)) continue;
    await prisma.alert.create({
      data: {
        type: 'sensor_offline',
        severity: 'warning',
        status: 'open',
        gatewayId: dev.gatewayId,
        deviceId: dev.deviceId,
        value: null,
        message: `Sensor '${dev.deviceId}' has sent no data for more than ${Math.round(offlineLimitMs() / 60000)} min`,
        openedAt: at,
        closedAt: null,
        normalSince: null
      }
    });
    open.push({ type: 'sensor_offline', gatewayId: dev.gatewayId, deviceId: dev.deviceId, status: 'open' });
  }
}

function startAlertMonitor() {
  if (monitorTimer) return;
  monitorTimer = setInterval(() => {
    checkOfflineAlerts({ now: new Date() }).catch((err) =>
      console.error('[alerts] offline check failed:', err && err.message));
  }, MONITOR_INTERVAL_MS);
  if (monitorTimer.unref) monitorTimer.unref();
}

function stopAlertMonitor() {
  if (monitorTimer) clearInterval(monitorTimer);
  monitorTimer = null;
}

module.exports = { onTelemetry, onDeviceDeleted, onGatewayStatus, onSensorUnstable, checkOfflineAlerts, startAlertMonitor, stopAlertMonitor };
