/**
 * Controllers for Telemetry queries (Web App facing).
 */
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const { validateBatch } = require('../validation/telemetry');

/**
 * GET /gateways/{gateway_id}/devices/{device_id}/telemetry
 *
 * Query historical telemetry for a device.
 */
async function getTelemetry(req, res, next) {
  try {
    const { gateway_id, device_id } = req.params;
    const { from, to, limit = 100, offset = 0 } = req.query;

    // Verify device exists
    const device = await prisma.device.findFirst({
      where: { gatewayId: gateway_id, deviceId: device_id },
      select: { id: true }
    });
    if (!device) {
      throw createError('DEVICE_NOT_FOUND',
        `Device '${device_id}' not found in gateway '${gateway_id}'`);
    }

    const where = {
      deviceId: device_id,
      gatewayId: gateway_id
    };
    if (from || to) {
      where.recordedAt = {};
      if (from) where.recordedAt.gte = new Date(from);
      if (to) where.recordedAt.lte = new Date(to);
    }

    const logs = await prisma.telemetryLog.findMany({
      where,
      orderBy: { recordedAt: 'desc' },
      skip: parseInt(offset),
      take: parseInt(limit)
    });

    const formatted = logs.map(l => ({
      id: l.id,
      device_id: l.deviceId,
      value: l.value,
      unit: l.unit,
      recorded_at: l.recordedAt
    }));

    res.json(formatted);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /gateways/{gateway_id}/telemetry/backfill
 *
 * Batch backfill telemetry records from Gateway (offline store-and-forward recovery).
 * Per FSD §4.11.3 & §9.1: Deduplicates based on (deviceId, gatewayId, recordedAt).
 */
async function backfillTelemetry(req, res, next) {
  try {
    const { gateway_id } = req.params;
    const body = req.body;
    let records;
    if (Array.isArray(body)) records = body;
    else if (body && typeof body === 'object' && Array.isArray(body.records)) records = body.records;
    else if (body && typeof body === 'object' && Array.isArray(body.batch)) records = body.batch;
    else throw createError('VALIDATION_ERROR', 'Body must be {records:[...]} or an array of records');

    const result = validateBatch(records, { now: new Date() });
    if (result.tooLarge) {
      return res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: result.error, status: 413 }
      });
    }
    if (!result.ok) {
      const first = result.errors[0];
      const err = createError('VALIDATION_ERROR',
        `Invalid record at index ${first.index}: ${first.error} (${result.errors.length} invalid, nothing stored)`);
      err.details = result.errors.slice(0, 20);
      throw err;
    }

    // Verify gateway exists
    const gateway = await prisma.gateway.findUnique({
      where: { id: gateway_id },
      select: { id: true }
    });
    if (!gateway) {
      throw createError('GATEWAY_NOT_FOUND', `Gateway '${gateway_id}' not found`);
    }

    // Dedup key (gatewayId, deviceId, unit, recordedAt): inside the batch and against the DB.
    const seen = new Set();
    let insertedCount = 0;
    for (const rec of result.records) {
      const key = `${rec.deviceId}\u0000${rec.unit}\u0000${rec.recordedAt.getTime()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = await prisma.telemetryLog.findFirst({
        where: {
          gatewayId: gateway_id,
          deviceId: rec.deviceId,
          unit: rec.unit,
          recordedAt: rec.recordedAt
        }
      });
      if (existing) continue;
      await prisma.telemetryLog.create({
        data: {
          gatewayId: gateway_id,
          deviceId: rec.deviceId,
          value: rec.value,
          unit: rec.unit,
          recordedAt: rec.recordedAt
        }
      });
      insertedCount++;
    }

    res.status(200).json({
      success: true,
      total_received: records.length,
      inserted_count: insertedCount,
      deduplicated_count: records.length - insertedCount,
      message: `Backfill processed: ${insertedCount} inserted, ${records.length - insertedCount} deduplicated`
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getTelemetry,
  backfillTelemetry
};

