/**
 * Online/offline status as shown to users. The stored status only changes on a message, so a
 * source that went silent would stay "online" forever; the age of lastSeen decides instead.
 */
function offlineLimitMs() {
  const minutes = Number(process.env.ALERT_OFFLINE_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 5) * 60 * 1000;
}

function effectiveStatus(row, now = Date.now()) {
  if (row.status !== 'online' || !row.lastSeen) return row.status;
  return now - new Date(row.lastSeen).getTime() > offlineLimitMs() ? 'offline' : row.status;
}

/**
 * Sensors report periodically: their own lastSeen counts. Relays report only when they change,
 * so an old lastSeen is normal: they are reachable exactly when their gateway is.
 */
function effectiveDeviceStatus(device, gatewayStatus, now = Date.now()) {
  if (gatewayStatus === 'offline') return 'offline';
  return device.deviceType === 'sensor' ? effectiveStatus(device, now) : device.status;
}

module.exports = { offlineLimitMs, effectiveStatus, effectiveDeviceStatus };
