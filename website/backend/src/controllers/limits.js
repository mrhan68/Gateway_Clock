/**
 * FSD §5 BE-11 — per-gateway limits that match the firmware tables
 * (MAX_RULES 16, MAX_SCHEDULE_ENTRIES 16, 16 BLE sensors).
 * Anything above the limit would be silently dropped by the gateway, so it is rejected here.
 */
const prisma = require('../config/prisma');
const { createError } = require('../middleware/errorHandler');

const GATEWAY_LIMITS = { rules: 16, schedules: 16, bleSensors: 16 };

async function assertBelowLimit(modelName, where, limit, label) {
  const count = await prisma[modelName].count({ where });
  if (count >= limit) {
    throw createError('VALIDATION_ERROR', `Gateway already has ${count} ${label}; the limit is ${limit}`);
  }
}

module.exports = { GATEWAY_LIMITS, assertBelowLimit };
