/**
 * Controllers for Telemetry queries (Web App facing).
 */
const { Prisma } = require('@prisma/client');
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');
const { validateBatch } = require('../validation/telemetry');

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function encodeCursor(recordedAt, id) {
  const iso = recordedAt instanceof Date ? recordedAt.toISOString() : new Date(recordedAt).toISOString();
  return Buffer.from(JSON.stringify({ t: iso, id }), 'utf8').toString('base64url');
}

function decodeCursor(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.t !== 'string') return null;
    const d = new Date(parsed.t);
    if (Number.isNaN(d.getTime())) return null;
    if (!Number.isInteger(parsed.id) || parsed.id < 0) return null;
    return { recordedAt: d, id: parsed.id };
  } catch {
    return null;
  }
}

function toNumOrNull(v) {
  return v === null || v === undefined ? null : Number(v);
}

function formatLog(l) {
  return {
    id: l.id,
    device_id: l.deviceId,
    value: l.value,
    unit: l.unit,
    recorded_at: l.recordedAt
  };
}

/**
 * GET /gateways/{gateway_id}/devices/{device_id}/telemetry
 *
 * Query historical telemetry for a device.
 * - Default (no `cursor`, no `bucket`): legacy offset pagination, returns array.
 * - `?cursor=<base64url>&limit=<1..200>` (empty `cursor=` starts page 1): keyset pagination on (recordedAt, id), returns { data, nextCursor }.
 * - `?bucket=1h|1d`: server-side time-bucket aggregation via parameterized $queryRaw, returns { bucket, data }.
 */
async function getTelemetry(req, res, next) {
  try {
    const { gateway_id, device_id } = req.params;
    const { from, to, limit = DEFAULT_LIMIT, offset = 0, cursor, bucket } = req.query;

    const rawLimit = parseInt(limit, 10);
    const pageLimit = Number.isInteger(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_LIMIT)
      : DEFAULT_LIMIT;

    // Validate bucket / cursor before querying DB
    const hasBucket = bucket !== undefined && bucket !== '';
    if (hasBucket && bucket !== '1h' && bucket !== '1d') {
      return res.status(400).json({
        error: { code: 'INVALID_BUCKET', message: "bucket must be '1h' or '1d'", status: 400 }
      });
    }

    const hasCursorParam = cursor !== undefined;
    let decodedCursor = null;
    if (!hasBucket && hasCursorParam && cursor !== '') {
      decodedCursor = decodeCursor(cursor);
      if (!decodedCursor) {
        return res.status(400).json({
          error: { code: 'INVALID_CURSOR', message: 'Invalid pagination cursor', status: 400 }
        });
      }
    }

    // Verify device exists
    const device = await prisma.device.findFirst({
      where: { gatewayId: gateway_id, deviceId: device_id },
      select: { id: true }
    });
    if (!device) {
      throw createError('DEVICE_NOT_FOUND',
        `Device '${device_id}' not found in gateway '${gateway_id}'`);
    }

    const fromDate = from ? (from instanceof Date ? from : new Date(from)) : null;
    const toDate = to ? (to instanceof Date ? to : new Date(to)) : null;

    // Aggregation mode: ?bucket=1h | 1d
    if (hasBucket) {
      const conditions = [Prisma.sql`"gatewayId" = ${gateway_id}`];
      if (device_id) conditions.push(Prisma.sql`"deviceId" = ${device_id}`);
      if (fromDate) conditions.push(Prisma.sql`"recordedAt" >= ${fromDate}`);
      if (toDate) conditions.push(Prisma.sql`"recordedAt" <= ${toDate}`);
      const whereSql = Prisma.join(conditions, ' AND ');
      const bucketExpr = bucket === '1h'
        ? Prisma.sql`date_trunc('hour', "recordedAt")`
        : Prisma.sql`date_trunc('day', "recordedAt")`;

      const rows = await prisma.$queryRaw`
        SELECT
          ${bucketExpr} AS "bucket",
          AVG("value") FILTER (WHERE "unit" = '°C') AS "avgTemp",
          MIN("value") FILTER (WHERE "unit" = '°C') AS "minTemp",
          MAX("value") FILTER (WHERE "unit" = '°C') AS "maxTemp",
          AVG("value") FILTER (WHERE "unit" = '%') AS "avgHumidity",
          MIN("value") FILTER (WHERE "unit" = '%') AS "minHumidity",
          MAX("value") FILTER (WHERE "unit" = '%') AS "maxHumidity",
          COUNT(*) AS "count"
        FROM "TelemetryLog"
        WHERE ${whereSql}
        GROUP BY ${bucketExpr}
        ORDER BY "bucket" ASC
      `;

      const data = rows.map(r => ({
        bucket: r.bucket instanceof Date ? r.bucket.toISOString() : new Date(r.bucket).toISOString(),
        avgTemp: toNumOrNull(r.avgTemp),
        minTemp: toNumOrNull(r.minTemp),
        maxTemp: toNumOrNull(r.maxTemp),
        avgHumidity: toNumOrNull(r.avgHumidity),
        minHumidity: toNumOrNull(r.minHumidity),
        maxHumidity: toNumOrNull(r.maxHumidity),
        count: Number(r.count)
      }));

      return res.json({ bucket, data });
    }

    const where = {
      deviceId: device_id,
      gatewayId: gateway_id
    };
    if (fromDate || toDate) {
      where.recordedAt = {};
      if (fromDate) where.recordedAt.gte = fromDate;
      if (toDate) where.recordedAt.lte = toDate;
    }

    // Cursor pagination mode: ?cursor=...
    if (hasCursorParam) {
      if (decodedCursor) {
        where.AND = [
          {
            OR: [
              { recordedAt: { lt: decodedCursor.recordedAt } },
              { recordedAt: decodedCursor.recordedAt, id: { lt: decodedCursor.id } }
            ]
          }
        ];
      }

      const logs = await prisma.telemetryLog.findMany({
        where,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: pageLimit + 1
      });

      const hasMore = logs.length > pageLimit;
      const page = hasMore ? logs.slice(0, pageLimit) : logs;
      const last = page[page.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.recordedAt, last.id) : null;

      return res.json({
        data: page.map(formatLog),
        nextCursor
      });
    }

    // Legacy offset pagination mode (backward compatible)
    const logs = await prisma.telemetryLog.findMany({
      where,
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      skip: parseInt(offset, 10) || 0,
      take: pageLimit
    });

    res.json(logs.map(formatLog));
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

