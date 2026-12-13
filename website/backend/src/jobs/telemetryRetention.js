/**
 * FSD §5 BE-13 — telemetry retention.
 * Deletes TelemetryLog rows older than TELEMETRY_RETENTION_DAYS (default 30).
 * Runs at startup and then once a day while the process is awake (Render free tier sleeps,
 * so the startup run is what usually does the work).
 */
const prisma = require('../config/prisma');

const DEFAULT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
let timer = null;

function retentionDays() {
  const n = Number.parseInt(process.env.TELEMETRY_RETENTION_DAYS, 10);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAYS;
}

async function purgeOldTelemetry({ now = new Date(), days = retentionDays() } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  try {
    const { count } = await prisma.telemetryLog.deleteMany({ where: { recordedAt: { lt: cutoff } } });
    if (count > 0) console.log(`[RETENTION] Deleted ${count} telemetry rows older than ${days} days`);
    return count;
  } catch (err) {
    console.error('[RETENTION] Telemetry purge failed:', err.message);
    return 0;
  }
}

function startTelemetryRetention() {
  if (timer) return;
  purgeOldTelemetry();
  timer = setInterval(purgeOldTelemetry, DAY_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

function stopTelemetryRetention() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { purgeOldTelemetry, retentionDays, startTelemetryRetention, stopTelemetryRetention };
