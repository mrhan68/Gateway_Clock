/**
 * GET /api/v1/audit-log (GOAL-058): the caller's own entries plus entries of gateways
 * the caller owns, newest first, max 200. Read-only: every other method answers 405.
 */
const express = require('express');
const prisma = require('../config/prisma');

const router = express.Router({ mergeParams: true });

router.get('/', async (req, res, next) => {
  try {
    if (!req.user) return res.json([]);
    const owned = await prisma.gateway.findMany({
      where: { userId: req.user.id },
      select: { id: true }
    });
    const ids = owned.map((g) => g.id);
    const or = [{ userId: req.user.id }];
    if (ids.length) or.push({ gatewayId: { in: ids } });
    const rows = await prisma.auditLog.findMany({
      where: { OR: or },
      orderBy: { createdAt: 'desc' },
      take: 200
    });
    res.json(rows.map((r) => ({
      id: r.id,
      created_at: r.createdAt,
      user_id: r.userId,
      username: r.username,
      ip: r.ip,
      action: r.action,
      result: r.result,
      gateway_id: r.gatewayId,
      detail: r.detail
    })));
  } catch (err) { next(err); }
});

router.all('*', (req, res) => {
  res.set('Allow', 'GET');
  res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Audit log is read-only', status: 405 } });
});

module.exports = router;
