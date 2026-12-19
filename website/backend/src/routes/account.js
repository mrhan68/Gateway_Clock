/** Account routes (GOAL-060): DELETE / removes the caller's account and all their data. */
const express = require('express');
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const tokens = require('../services/tokens');
const { recordAudit } = require('../services/audit');
const { deleteAccount, checkPassword } = require('../services/account');
const router = express.Router({ mergeParams: true });

router.delete('/', async (req, res, next) => {
  try {
    const userId = req.user && req.user.id;
    if (userId === undefined || userId === null) return res.status(401).json({ error: 'Unauthorized' });
    const body = req.body;
    const password = body && typeof body === 'object' ? body.password : undefined;
    if (typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Cần mật khẩu hiện tại để xóa tài khoản' });
    }
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!checkPassword(user, password)) {
      await recordAudit({ req, userId: user.id, username: user.username, action: 'account.delete', result: 'failure' });
      // 403, not 401: the session is valid, only the confirmation password is wrong (no re-login on the web).
      return res.status(403).json({ error: { code: 'INVALID_PASSWORD', message: 'Mật khẩu không chính xác', status: 403 } });
    }

    const { gatewayIds } = await deleteAccount(user.id);

    // Best effort: tell the gateways they are unclaimed (does not depend on the DB).
    try {
      const broker = require('../mqtt/broker');
      if (typeof broker.publishGatewayUnclaim === 'function') {
        for (const id of gatewayIds) {
          Promise.resolve(broker.publishGatewayUnclaim(id)).catch(() => {});
          if (typeof broker.clearRetainedConfig === 'function') {
            Promise.resolve(broker.clearRetainedConfig(id)).catch(() => {});
          }
        }
      }
    } catch (err) {
      console.error('[account] unclaim publish failed:', err && err.message);
    }

    // No username, email or ip: the user asked to be forgotten.
    await recordAudit({ req: null, action: 'account.delete', result: 'success', detail: `gateways=${gatewayIds.length}` });
    tokens.clearRefreshCookie(res);
    res.clearCookie('token');
    return res.status(204).end();
  } catch (err) {
    console.error('[account] delete failed:', err && err.message);
    return next(createError('INTERNAL_ERROR'));
  }
});

module.exports = router;
