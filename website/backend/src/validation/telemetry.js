/**
 * Shared telemetry checks (GOAL-046 / GOAL-047, VD-03).
 * Used by the HTTP backfill endpoint and by the MQTT handlers so both apply the same limits.
 */
const LIMITS = Object.freeze({
  temperature: Object.freeze({ unit: '°C', min: -40, max: 85 }),
  humidity: Object.freeze({ unit: '%', min: 0, max: 100 }),
  maxBatch: 100,
  maxDeviceIdLength: 32,
  futureSkewMs: 5 * 60 * 1000,
  maxAgeMs: 365 * 24 * 60 * 60 * 1000
});

const UNIT_TO_METRIC = { '°C': 'temperature', '%': 'humidity' };
const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// PostgreSQL text cannot hold NUL or half of a surrogate pair, and no real id has control characters.
const UNSTORABLE_RE = /[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function isValidDeviceId(id) {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= LIMITS.maxDeviceIdLength &&
    !UNSTORABLE_RE.test(id);
}

/** Value must be a finite number within the unit's range. Returns an error string or null. */
function checkValue(unit, value) {
  const metric = UNIT_TO_METRIC[unit];
  if (!metric) return `unit must be '°C' or '%'`;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'value must be a finite number';
  const lim = LIMITS[metric];
  if (value < lim.min || value > lim.max) {
    return `${metric} value ${value} out of range ${lim.min}..${lim.max}`;
  }
  return null;
}

/** recordedAt (Date) must lie within [now - 365 d, now + 5 min]. Returns error string or null. */
function checkTimestamp(date, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'timestamp is not a valid date';
  const t = date.getTime();
  const n = now.getTime();
  if (t > n + LIMITS.futureSkewMs) return 'timestamp is more than 5 minutes in the future';
  if (t < n - LIMITS.maxAgeMs) return 'timestamp is older than 365 days';
  return null;
}

/**
 * Parse a loosely typed timestamp (epoch seconds, epoch ms when > 1e12, or ISO string).
 * Returns a Date or null.
 */
function parseTimestamp(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return new Date(raw > 1e12 ? raw : raw * 1000);
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!ISO_RE.test(s)) return null;
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Validate one HTTP backfill record.
 * Returns { ok: true, record: { deviceId, value, unit, recordedAt } } or { ok: false, error }.
 */
function validateRecord(rec, { now = new Date() } = {}) {
  if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) {
    return { ok: false, error: 'record must be an object' };
  }
  const deviceId = rec.device_id !== undefined ? rec.device_id : rec.deviceId;
  if (!isValidDeviceId(deviceId)) {
    return { ok: false, error: `device_id must be a non-empty string of at most ${LIMITS.maxDeviceIdLength} characters` };
  }
  let unit = rec.unit;
  if (unit === undefined) unit = '°C';
  if (unit !== '°C' && unit !== '%') return { ok: false, error: `unit must be '°C' or '%'` };
  const valueErr = checkValue(unit, rec.value);
  if (valueErr) return { ok: false, error: valueErr };

  let recordedAt = null;
  if (rec.timestamp !== undefined && rec.timestamp !== null) {
    if (typeof rec.timestamp !== 'number') return { ok: false, error: 'timestamp must be epoch seconds' };
    recordedAt = parseTimestamp(rec.timestamp);
  } else if (rec.recorded_at !== undefined && rec.recorded_at !== null) {
    if (typeof rec.recorded_at !== 'string') return { ok: false, error: 'recorded_at must be an ISO-8601 string' };
    recordedAt = parseTimestamp(rec.recorded_at);
  } else {
    return { ok: false, error: 'timestamp (epoch seconds) or recorded_at (ISO-8601) is required' };
  }
  const tsErr = checkTimestamp(recordedAt, now);
  if (tsErr) return { ok: false, error: tsErr };

  return { ok: true, record: { deviceId, value: rec.value, unit, recordedAt } };
}

/**
 * Validate an HTTP backfill batch (all-or-nothing is the caller's decision).
 * Returns { ok, tooLarge, error?, records: [normalised], errors: [{ index, error }] }.
 */
function validateBatch(records, { now = new Date() } = {}) {
  if (!Array.isArray(records)) {
    return { ok: false, tooLarge: false, error: 'records must be an array', records: [], errors: [] };
  }
  if (records.length > LIMITS.maxBatch) {
    return {
      ok: false, tooLarge: true,
      error: `batch has ${records.length} records, maximum is ${LIMITS.maxBatch}`,
      records: [], errors: []
    };
  }
  const valid = [];
  const errors = [];
  records.forEach((rec, index) => {
    const r = validateRecord(rec, { now });
    if (r.ok) valid.push(r.record);
    else errors.push({ index, error: r.error });
  });
  return { ok: errors.length === 0, tooLarge: false, records: valid, errors };
}

module.exports = {
  LIMITS,
  UNIT_TO_METRIC,
  isValidDeviceId,
  checkValue,
  checkTimestamp,
  parseTimestamp,
  validateRecord,
  validateBatch
};
