/**
 * Append-only audit writer (GOAL-058). recordAudit never throws: an audit failure
 * must not break the request it describes.
 * Also keeps the failed-login alert: 5 failures for one existing user within 15 minutes
 * open one `login_failures` alert; the next successful login closes it.
 */
const prisma = require('../config/prisma');

const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_DETAIL = 500;

function clientIp(req) {
  if (!req) return null;
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || null;
  return ip ? String(ip).slice(0, 64) : null;
}

async function updateLoginFailureAlert({ userId, username, action, result }) {
  if (action !== 'auth.login' || userId == null) return;
  const now = new Date();
  if (result === 'success') {
    await prisma.alert.updateMany({
      where: { userId, type: 'login_failures', status: 'open' },
      data: { status: 'closed', closedAt: now }
    });
    return;
  }
  if (result !== 'failure') return;

  let since = new Date(now.getTime() - FAIL_WINDOW_MS);
  const lastOk = await prisma.auditLog.findFirst({
    where: { userId, action: 'auth.login', result: 'success' },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true }
  });
  if (lastOk && lastOk.createdAt > since) since = lastOk.createdAt;

  const failures = await prisma.auditLog.count({
    where: { userId, action: 'auth.login', result: 'failure', createdAt: { gte: since } }
  });
  if (failures < FAIL_LIMIT) return;

  const open = await prisma.alert.findFirst({ where: { userId, type: 'login_failures', status: 'open' } });
  if (open) return;
  await prisma.alert.create({
    data: {
      type: 'login_failures',
      severity: 'warning',
      status: 'open',
      userId,
      value: failures,
      message: `${failures} failed logins for '${username || userId}' within 15 minutes`,
      openedAt: now
    }
  });
}

async function recordAudit({ req, userId = null, username = null, action, result, gatewayId = null, detail = null } = {}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: userId == null ? null : userId,
        username: username ? String(username).slice(0, 64) : null,
        ip: clientIp(req),
        action,
        result,
        gatewayId: gatewayId ? String(gatewayId).slice(0, 32) : null,
        detail: detail == null ? null : String(detail).slice(0, MAX_DETAIL)
      }
    });
  } catch (err) {
    console.error('[audit] write failed:', err && err.message);
    return;
  }
  try {
    await updateLoginFailureAlert({ userId, username, action, result });
  } catch (err) {
    console.error('[audit] failed-login alert failed:', err && err.message);
  }
}

module.exports = { recordAudit };
