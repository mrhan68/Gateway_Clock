/**
 * The four relays are built into every gateway, so their device rows always exist (FSD BE-20):
 * otherwise the web cannot switch them or offer them in a rule after a claim or a factory reset.
 */
const prisma = require('../config/prisma');
const { RELAY_TO_ALIAS, DEFAULT_ACTUATOR_NAMES } = require('../mqtt/relayAliases');

/**
 * Creates the missing relay rows; existing ones (and the names users gave them) are left alone.
 * The state stays unknown (no lastValue) until the gateway reports it. Never throws: the claim, reset
 * or announce that calls it has already succeeded, and the next announce tries again.
 */
async function ensureGatewayRelays(gatewayId) {
  try {
    await prisma.device.createMany({
      data: Object.keys(RELAY_TO_ALIAS).map((deviceId) => ({
        gatewayId,
        deviceId,
        name: DEFAULT_ACTUATOR_NAMES[deviceId],
        deviceType: 'actuator',
        protocol: 'mqtt',
        status: 'online' // a relay is reachable whenever its gateway is
      })),
      skipDuplicates: true
    });
  } catch (err) {
    console.error(`[GATEWAY] Failed to create the relays of '${gatewayId}':`, err.message);
  }
}

module.exports = { ensureGatewayRelays };
