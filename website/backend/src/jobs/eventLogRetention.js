/**
 * GOAL-059 (VD-14) — EventLog privacy and retention.
 *  - purgeOldEvents: EventLog rows and closed Alerts older than EVENT_RETENTION_DAYS (default 90).
 *  - scrubRawPayloads: removes the `raw` key from telemetry_batch_backfill payloads stored before
 *    raw payloads were dropped (idempotent; other events and non-JSON payloads untouched).
 * Both run at start and then once a day.
 */
const prisma = require('../config/prisma');

const DEFAULT_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
let timer = null;

function retentionDays() {
  const n = Number.parseInt(process.env.EVENT_RETENTION_DAYS, 10);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAYS;
}

async function purgeOldEvents({ now = new Date(), days = retentionDays() } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  let total = 0;
  try {
    const ev = await prisma.eventLog.deleteMany({ where: { occurredAt: { lt: cutoff } } });
    total += (ev && ev.count) || 0;
  } catch (err) {
    console.error('[RETENTION] EventLog purge failed:', err.message);
  }
  try {
    if (prisma.alert && typeof prisma.alert.deleteMany === 'function') {
      const al = await prisma.alert.deleteMany({
        where: { status: 'closed', closedAt: { lt: cutoff } }
      });
      total += (al && al.count) || 0;
    }
  } catch (err) {
    console.error('[RETENTION] Alert purge failed:', err.message);
  }
  if (total > 0) console.log(`[RETENTION] Deleted ${total} event/alert rows older than ${days} days`);
  return total;
}

async function scrubRawPayloads() {
  let changed = 0;
  try {
    const rows = await prisma.eventLog.findMany({
      where: { eventType: 'telemetry_batch_backfill' },
      select: { id: true, payload: true }
    });
    for (const row of rows || []) {
      if (typeof row.payload !== 'string') continue;
      let obj;
      try {
        obj = JSON.parse(row.payload);
      } catch (_err) {
        continue;
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Object.prototype.hasOwnProperty.call(obj, 'raw')) {
        continue;
      }
      delete obj.raw;
      await prisma.eventLog.update({ where: { id: row.id }, data: { payload: JSON.stringify(obj) } });
      changed++;
    }
    if (changed > 0) console.log(`[RETENTION] Scrubbed raw payloads from ${changed} backfill events`);
  } catch (err) {
    console.error('[RETENTION] Raw payload scrub failed:', err.message);
  }
  return changed;
}

async function runEventRetention() {
  await scrubRawPayloads();
  await purgeOldEvents();
}

function startEventRetentionJob() {
  if (timer) return;
  runEventRetention();
  timer = setInterval(runEventRetention, DAY_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

function stopEventRetentionJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { purgeOldEvents, scrubRawPayloads, startEventRetentionJob, stopEventRetentionJob, retentionDays };
