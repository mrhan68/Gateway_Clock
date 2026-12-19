/** Gateway sharing (GOAL-055): owner manages viewers by username. */
const express = require('express');
const prisma = require('../config/prisma');
const { gatewayAccess, requireOwnerRole } = require('../middleware/gatewayOwner');
const { recordAudit } = require('../services/audit');

const router = express.Router({ mergeParams: true });

function fail(res, status, code, message) {
  return res.status(status).json({ error: { code, message, status } });
}

function audit(req, action, result, detail) {
  return recordAudit({
    req,
    userId: req.user ? req.user.id : null,
    username: req.user ? req.user.username : null,
    action,
    result,
    gatewayId: req.params.gateway_id,
    detail
  });
}

// Only /members paths: other routers mounted at the same prefix do their own check.
router.use('/members', gatewayAccess, requireOwnerRole);

router.get('/members', async (req, res, next) => {
  try {
    const rows = await prisma.gatewayMember.findMany({
      where: { gatewayId: req.params.gateway_id },
      include: { user: { select: { id: true, username: true } } }
    });
    res.json(rows.map((m) => ({
      user_id: m.userId,
      username: (m.user && m.user.username) || null,
      role: m.role || 'viewer'
    })));
  } catch (err) { next(err); }
});

router.post('/members', async (req, res, next) => {
  try {
    const gatewayId = req.params.gateway_id;
    const username = typeof (req.body && req.body.username) === 'string' ? req.body.username.trim() : '';
    if (!username) {
      await audit(req, 'member.add', 'failure', 'username missing');
      return fail(res, 400, 'VALIDATION_ERROR', 'username is required');
    }
    if (req.user && req.user.username && username.toLowerCase() === String(req.user.username).toLowerCase()) {
      await audit(req, 'member.add', 'failure', 'owner cannot be added');
      return fail(res, 400, 'VALIDATION_ERROR', 'The owner cannot be added as a viewer');
    }
    const target = await prisma.user.findUnique({ where: { username } });
    if (!target) {
      await audit(req, 'member.add', 'failure', `unknown user '${username.slice(0, 32)}'`);
      return fail(res, 404, 'USER_NOT_FOUND', 'User not found');
    }
    if (req.user && target.id === req.user.id) {
      await audit(req, 'member.add', 'failure', 'owner cannot be added');
      return fail(res, 400, 'VALIDATION_ERROR', 'The owner cannot be added as a viewer');
    }
    const existing = await prisma.gatewayMember.findFirst({ where: { gatewayId, userId: target.id } });
    if (existing) {
      await audit(req, 'member.add', 'failure', `user_id=${target.id} already a member`);
      return fail(res, 409, 'MEMBER_EXISTS', 'User already has access to this gateway');
    }
    try {
      await prisma.gatewayMember.create({ data: { gatewayId, userId: target.id, role: 'viewer' } });
    } catch (err) {
      if (err && err.code === 'P2002') {
        await audit(req, 'member.add', 'failure', `user_id=${target.id} already a member`);
        return fail(res, 409, 'MEMBER_EXISTS', 'User already has access to this gateway');
      }
      throw err;
    }
    await audit(req, 'member.add', 'success', `user_id=${target.id} role=viewer`);
    res.status(201).json({ user_id: target.id, username: target.username, role: 'viewer' });
  } catch (err) { next(err); }
});

router.delete('/members/:user_id', async (req, res, next) => {
  try {
    const gatewayId = req.params.gateway_id;
    const userId = Number(req.params.user_id);
    const member = Number.isInteger(userId)
      ? await prisma.gatewayMember.findFirst({ where: { gatewayId, userId } })
      : null;
    if (!member) {
      await audit(req, 'member.remove', 'failure', `user_id=${String(req.params.user_id).slice(0, 16)} not a member`);
      return fail(res, 404, 'MEMBER_NOT_FOUND', 'Member not found');
    }
    await prisma.gatewayMember.delete({ where: { id: member.id } });
    await audit(req, 'member.remove', 'success', `user_id=${userId}`);
    res.status(204).send();
  } catch (err) { next(err); }
});

module.exports = router;
