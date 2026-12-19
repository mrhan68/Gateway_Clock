/**
 * Account deletion (GOAL-060, VD-14). Removes the user and everything they own in one
 * transaction, children first so no foreign key is violated. AuditLog rows stay but are
 * anonymised. Other users' data is never touched.
 */
const prisma = require('../config/prisma');
const { verifyPassword } = require('../routes/auth');

/** True when the password is the user's current one. */
function checkPassword(user, password) {
  return typeof password === 'string' && password.length > 0 && verifyPassword(user.passwordHash, password);
}

/**
 * Deletes the user. Returns { gatewayIds } (the gateways that were owned) for best-effort MQTT cleanup.
 */
async function deleteAccount(userId) {
  return prisma.$transaction(async (tx) => {
    const owned = await tx.gateway.findMany({ where: { userId }, select: { id: true } });
    const gatewayIds = owned.map((g) => g.id);

    if (gatewayIds.length) {
      const byGw = { gatewayId: { in: gatewayIds } };
      await tx.alert.deleteMany({ where: byGw });
      await tx.alertRule.deleteMany({ where: byGw });
      await tx.telemetryLog.deleteMany({ where: byGw });
      await tx.eventLog.deleteMany({ where: byGw });
      await tx.schedule.deleteMany({ where: byGw });
      await tx.automationRule.deleteMany({ where: byGw });
      await tx.device.deleteMany({ where: byGw });
      await tx.gatewayMember.deleteMany({ where: byGw });
      await tx.gateway.deleteMany({ where: { id: { in: gatewayIds } } });
    }

    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.gatewayMember.deleteMany({ where: { userId } });
    await tx.alert.deleteMany({ where: { userId } });
    await tx.auditLog.updateMany({ where: { userId }, data: { userId: null, username: null, ip: null } });
    await tx.user.delete({ where: { id: userId } });
    return { gatewayIds };
  });
}

module.exports = { deleteAccount, checkPassword };
