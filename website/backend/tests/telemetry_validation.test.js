/**
 * GOAL-046 (HTTP backfill) and GOAL-047 (MQTT live + batch) — shared telemetry limits (VD-03).
 * In-memory fake Prisma; timestamps are relative to the real clock.
 */
const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn();
mockMqttClient.end = jest.fn();
jest.mock('mqtt', () => ({ connect: jest.fn(() => mockMqttClient) }));

jest.mock('../src/services/alerts', () => ({
  onTelemetry: jest.fn(async () => {}),
  onGatewayStatus: jest.fn(async () => {}),
  checkOfflineAlerts: jest.fn(async () => {}),
  startAlertMonitor: jest.fn(),
  stopAlertMonitor: jest.fn()
}));

// ---- minimal in-memory Prisma -------------------------------------------------
const mockDb = { telemetryLog: [], eventLog: [], devices: [], nextId: 1 };
function mockMatch(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    const x = row[k];
    if (v instanceof Date) return x instanceof Date && x.getTime() === v.getTime();
    if (v && typeof v === 'object') {
      if ('lt' in v) return x < v.lt;
      if ('gte' in v) return x >= v.gte;
      return true;
    }
    return x === v;
  });
}
function mockTable(name) {
  return {
    create: jest.fn(async ({ data }) => { const r = { id: mockDb.nextId++, ...data }; mockDb[name].push(r); return r; }),
    createMany: jest.fn(async ({ data }) => { data.forEach((d) => mockDb[name].push({ id: mockDb.nextId++, ...d })); return { count: data.length }; }),
    findFirst: jest.fn(async ({ where }) => mockDb[name].find((r) => mockMatch(r, where)) || null),
    findMany: jest.fn(async ({ where } = {}) => mockDb[name].filter((r) => mockMatch(r, where)))
  };
}
const mockPrisma = {
  telemetryLog: mockTable('telemetryLog'),
  eventLog: mockTable('eventLog'),
  gateway: {
    findUnique: jest.fn(async () => ({ id: 'gw1', userId: 10 })),
    updateMany: jest.fn(async () => ({ count: 1 }))
  },
  gatewayMember: { findFirst: jest.fn(async () => null) },
  auditLog: { create: jest.fn(async () => ({})) },
  device: {
    findFirst: jest.fn(async ({ where }) => mockDb.devices.find((d) => d.deviceId === where.deviceId) || null),
    update: jest.fn(async ({ where, data }) => {
      const d = mockDb.devices.find((x) => x.id === where.id); Object.assign(d, data); return d;
    })
  },
  $connect: jest.fn(), $disconnect: jest.fn(),
  $transaction: jest.fn(async (fn) => fn(mockPrisma))
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const SECRET = 'telemetry_validation_secret';
process.env.JWT_SECRET = SECRET;
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const app = require('../src/app');
const broker = require('../src/mqtt/broker');
const alerts = require('../src/services/alerts');
const { validateRecord, validateBatch, LIMITS } = require('../src/validation/telemetry');

const token = jwt.sign({ id: 10, username: 'alice' }, SECRET, {
  expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web'
});
const URL = '/api/v1/gateways/gw1/telemetry/backfill';
const nowS = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const post = (body) => request(app).post(URL).set('Authorization', `Bearer ${token}`).send(body);
const rec = (over = {}) => ({ device_id: 'sensor_temp_01', value: 21.5, timestamp: nowS() - 60, ...over });

beforeEach(() => {
  mockDb.telemetryLog.length = 0;
  mockDb.eventLog.length = 0;
  mockDb.devices.length = 0;
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GOAL-046 shared validator', () => {
  const now = new Date();
  test('exposes the contract limits', () => {
    expect(LIMITS.temperature).toMatchObject({ min: -40, max: 85 });
    expect(LIMITS.humidity).toMatchObject({ min: 0, max: 100 });
    expect(LIMITS.maxBatch).toBe(100);
  });
  test.each([
    [{ value: -40 }, true], [{ value: 85 }, true], [{ value: -40.01 }, false], [{ value: 85.01 }, false],
    [{ value: 0, unit: '%' }, true], [{ value: 100, unit: '%' }, true], [{ value: -0.1, unit: '%' }, false],
    [{ value: 100.1, unit: '%' }, false], [{ value: 90, unit: '%' }, true], [{ value: 90 }, false],
    [{ value: '25' }, false], [{ value: null }, false], [{ value: NaN }, false], [{ unit: 'K' }, false],
    [{ device_id: '' }, false], [{ device_id: 'x'.repeat(33) }, false], [{ device_id: 'x'.repeat(32) }, true],
    [{ device_id: 5 }, false]
  ])('record %j valid=%s', (over, ok) => {
    expect(validateRecord(rec(over), { now }).ok).toBe(ok);
  });
  test('timestamp window: +5min ok, +6min bad, -364d ok, -366d bad, missing bad', () => {
    const t = Math.floor(now.getTime() / 1000);
    expect(validateRecord(rec({ timestamp: t + 290 }), { now }).ok).toBe(true);
    expect(validateRecord(rec({ timestamp: t + 360 }), { now }).ok).toBe(false);
    expect(validateRecord(rec({ timestamp: t - 364 * DAY }), { now }).ok).toBe(true);
    expect(validateRecord(rec({ timestamp: t - 366 * DAY }), { now }).ok).toBe(false);
    expect(validateRecord(rec({ timestamp: undefined }), { now }).ok).toBe(false);
    expect(validateRecord(rec({ timestamp: undefined, recorded_at: new Date(now - 1000).toISOString() }), { now }).ok).toBe(true);
    expect(validateRecord(rec({ timestamp: undefined, recorded_at: 'garbage' }), { now }).ok).toBe(false);
  });
  test('non-object records and oversize batches', () => {
    for (const bad of [null, 5, 'x', [], undefined]) expect(validateRecord(bad, { now }).ok).toBe(false);
    expect(validateBatch(Array.from({ length: 101 }, () => rec()), { now }).tooLarge).toBe(true);
    expect(validateBatch(Array.from({ length: 100 }, () => rec()), { now }).ok).toBe(true);
  });
});

describe('GOAL-046 HTTP backfill', () => {
  test('valid {records} batch: 200 with counts, stored with unit', async () => {
    const t = nowS() - 100;
    const res = await post({ records: [rec({ timestamp: t }), rec({ value: 55, unit: '%', timestamp: t })] });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, total_received: 2, inserted_count: 2, deduplicated_count: 0 });
    expect(mockDb.telemetryLog.map((r) => r.unit).sort()).toEqual(['%', '°C']);
  });
  test('bare array and {batch} forms are accepted', async () => {
    expect((await post([rec()])).statusCode).toBe(200);
    expect((await post({ batch: [rec({ timestamp: nowS() - 200 })] })).statusCode).toBe(200);
    expect(mockDb.telemetryLog).toHaveLength(2);
  });
  test('ISO recorded_at accepted', async () => {
    const res = await post({ records: [{ device_id: 's1', value: 20, recorded_at: new Date(Date.now() - 5000).toISOString() }] });
    expect(res.statusCode).toBe(200);
    expect(res.body.inserted_count).toBe(1);
  });
  test('re-sending a batch and duplicates inside one batch add no rows', async () => {
    const r = rec({ timestamp: nowS() - 500 });
    const first = await post({ records: [r, { ...r }] });
    expect(first.body).toMatchObject({ total_received: 2, inserted_count: 1, deduplicated_count: 1 });
    const again = await post({ records: [r] });
    expect(again.body).toMatchObject({ inserted_count: 0, deduplicated_count: 1 });
    expect(mockDb.telemetryLog).toHaveLength(1);
  });
  test('same time but different unit is not a duplicate', async () => {
    const t = nowS() - 500;
    const res = await post({ records: [rec({ timestamp: t, value: 20 }), rec({ timestamp: t, value: 50, unit: '%' })] });
    expect(res.body.inserted_count).toBe(2);
  });
  test.each([
    ['out-of-range temperature', rec({ value: 120 })],
    ['out-of-range humidity', rec({ value: 101, unit: '%' })],
    ['string value', rec({ value: '21' })],
    ['unknown unit', rec({ unit: 'F' })],
    ['missing timestamp', rec({ timestamp: undefined })],
    ['future timestamp', rec({ timestamp: nowS() + 3600 })],
    ['too old timestamp', rec({ timestamp: nowS() - 400 * DAY })],
    ['long device_id', rec({ device_id: 'd'.repeat(40) })],
    ['null record', null],
    ['number record', 7]
  ])('one invalid record (%s) rejects the whole batch and stores nothing', async (_n, bad) => {
    const res = await post({ records: [rec({ timestamp: nowS() - 900 }), bad] });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(mockDb.telemetryLog).toHaveLength(0);
  });
  test('over 100 records: 413 and nothing stored; exactly 100 accepted', async () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => rec({ device_id: `d${i}`, timestamp: nowS() - 60 }));
    const big = await post({ records: mk(101) });
    expect(big.statusCode).toBe(413);
    expect(mockDb.telemetryLog).toHaveLength(0);
    const ok = await post({ records: mk(100) });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.inserted_count).toBe(100);
  });
  test('malformed bodies answer 4xx, never 500', async () => {
    for (const body of [{}, { records: 'x' }, { records: {} }, '[1]x', [[1]]]) {
      const res = await post(body);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
    }
    // Unparseable JSON is rejected by express.json in app.js before this router (see report).
    expect(mockDb.telemetryLog).toHaveLength(0);
  });
});

describe('GOAL-047 MQTT live telemetry', () => {
  const live = (o) => broker.handleTelemetry('gw1', JSON.stringify({ device_id: 'sensor_temp_01', ...o }));
  test('valid values are stored and passed to alerts.onTelemetry', async () => {
    await live({ temperature: 22.5, humidity: 60 });
    expect(mockDb.telemetryLog.map((r) => [r.unit, r.value])).toEqual([['°C', 22.5], ['%', 60]]);
    expect(alerts.onTelemetry).toHaveBeenCalledTimes(2);
    expect(alerts.onTelemetry).toHaveBeenCalledWith(expect.objectContaining({
      gatewayId: 'gw1', deviceId: 'sensor_temp_01', metric: 'temperature', value: 22.5
    }));
    expect(alerts.onTelemetry).toHaveBeenCalledWith(expect.objectContaining({ metric: 'humidity', value: 60 }));
  });
  test('invalid temperature dropped, valid humidity in same message stored; lastValue not poisoned', async () => {
    mockDb.devices.push({ id: 1, deviceId: 'sensor_temp_01', lastValue: 20 });
    await live({ temperature: 999, humidity: 55 });
    expect(mockDb.telemetryLog).toHaveLength(1);
    expect(mockDb.telemetryLog[0]).toMatchObject({ unit: '%', value: 55 });
    expect(mockDb.devices[0].lastValue).toBe(55);
    expect(alerts.onTelemetry).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalled();
  });
  test('fully invalid message stores nothing, no lastValue update, no throw', async () => {
    mockDb.devices.push({ id: 1, deviceId: 'sensor_temp_01', lastValue: 20 });
    await live({ temperature: -100, humidity: 101 });
    await live({ temperature: 'abc' });
    await broker.handleTelemetry('gw1', 'not json');
    await broker.handleTelemetry('gw1', JSON.stringify(null));
    expect(mockDb.telemetryLog).toHaveLength(0);
    expect(mockDb.devices[0].lastValue).toBe(20);
    expect(alerts.onTelemetry).not.toHaveBeenCalled();
  });
  test('boundary values are accepted', async () => {
    await live({ temperature: -40, humidity: 100 });
    await live({ temperature: 85, humidity: 0 });
    expect(mockDb.telemetryLog).toHaveLength(4);
  });
  test('an alert error never breaks ingest', async () => {
    alerts.onTelemetry.mockRejectedValueOnce(new Error('boom'));
    await live({ temperature: 20, humidity: 50 });
    expect(mockDb.telemetryLog).toHaveLength(2);
    expect(alerts.onTelemetry).toHaveBeenCalledTimes(2);
  });
  test('batch handler does not call alerts (live only)', async () => {
    await broker.handleTelemetryBatch('gw1', JSON.stringify([{ device_id: 's1', temperature: 20, ts: nowS() - 60 }]));
    expect(alerts.onTelemetry).not.toHaveBeenCalled();
  });
  test('valid ts and v:1 set TelemetryLog.recordedAt to ts while keeping server now for lastSeen and alerts', async () => {
    mockDb.devices.push({ id: 1, deviceId: 'sensor_temp_01', lastSeen: null, lastValue: 18 });
    const ts = nowS() - 120;
    const before = Date.now();
    await live({ v: 1, temperature: 25.4, humidity: 60.1, ts, uptime_s: 1234, valid: true });
    const after = Date.now();
    expect(mockDb.telemetryLog).toHaveLength(2);
    for (const row of mockDb.telemetryLog) {
      expect(row.recordedAt.getTime()).toBe(ts * 1000);
    }
    expect(mockDb.devices[0].lastValue).toBe(25.4);
    expect(mockDb.devices[0].lastSeen.getTime()).toBeGreaterThanOrEqual(before);
    expect(mockDb.devices[0].lastSeen.getTime()).toBeLessThanOrEqual(after);
    const gwUpdate = mockPrisma.gateway.updateMany.mock.calls[0][0];
    expect(gwUpdate.data.lastSeen.getTime()).toBeGreaterThanOrEqual(before);
    expect(gwUpdate.data.lastSeen.getTime()).toBeLessThanOrEqual(after);
    const alertArg = alerts.onTelemetry.mock.calls[0][0];
    expect(alertArg.now.getTime()).toBeGreaterThanOrEqual(before);
    expect(alertArg.now.getTime()).toBeLessThanOrEqual(after);
  });
  test('missing ts (fw 2.3.3 or lost RTC, with or without v:1) uses server receipt time now', async () => {
    const before = Date.now();
    await live({ v: 1, temperature: 24.0, uptime_s: 99, valid: true });
    const after = Date.now();
    expect(mockDb.telemetryLog).toHaveLength(1);
    expect(mockDb.telemetryLog[0].recordedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(mockDb.telemetryLog[0].recordedAt.getTime()).toBeLessThanOrEqual(after);
  });
  test('timestamp alias is also accepted and validated', async () => {
    const ts = nowS() - 90;
    await live({ temperature: 23.0, timestamp: ts });
    expect(mockDb.telemetryLog).toHaveLength(1);
    expect(mockDb.telemetryLog[0].recordedAt.getTime()).toBe(ts * 1000);
  });
  test.each([
    ['future >5m', nowS() + 360],
    ['too old >365d', nowS() - 366 * DAY],
    ['bad string type', 'not-a-timestamp'],
    ['boolean type', true],
    ['object type', { sec: 123 }]
  ])('invalid ts (%s) logs warning and rejects record without fallback to now', async (_label, badTs) => {
    mockDb.devices.push({ id: 1, deviceId: 'sensor_temp_01', lastSeen: null, lastValue: 20 });
    await live({ v: 1, temperature: 25.0, humidity: 50, ts: badTs });
    expect(mockDb.telemetryLog).toHaveLength(0);
    expect(mockDb.devices[0].lastValue).toBe(20);
    expect(mockDb.devices[0].lastSeen).toBeNull();
    expect(alerts.onTelemetry).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe('GOAL-047 MQTT batch', () => {
  const batch = (records) => broker.handleTelemetryBatch('gw1', JSON.stringify(records));
  const summary = () => JSON.parse(mockDb.eventLog.find((e) => e.eventType === 'telemetry_batch_backfill').payload);

  test('partly invalid batch stores every valid measurement and counts rejects', async () => {
    const t = nowS() - 120;
    await batch([
      { device_id: 'a', temperature: 20, ts: t },
      { device_id: 'a', temperature: 500, ts: t + 1 },
      { device_id: 'b', temperature: 21, humidity: 140, ts: t + 2 },
      { device_id: 'c', temperature: 22, ts: nowS() + 7200 },
      { device_id: 'd', temperature: 23, ts: nowS() - 400 * DAY },
      { device_id: '', temperature: 20, ts: t },
      null,
      'str',
      { device_id: 'e', humidity: 45, ts: t + 3 }
    ]);
    expect(mockDb.telemetryLog.map((r) => `${r.deviceId}:${r.unit}`).sort())
      .toEqual(['a:°C', 'b:°C', 'e:%']);
    expect(summary()).toEqual({ total_received: 9, inserted_count: 3, deduplicated_count: 0, rejected_count: 7 });
    expect(console.warn).toHaveBeenCalled();
  });
  test('rejected_count is 0 for a clean batch; ts in ms and ISO accepted', async () => {
    await batch([
      { device_id: 'a', temperature: 20, ts: (nowS() - 60) * 1000 },
      { device_id: 'b', temperature: 21, ts: new Date(Date.now() - 60000).toISOString() }
    ]);
    expect(mockDb.telemetryLog).toHaveLength(2);
    expect(summary().rejected_count).toBe(0);
  });
  test('record without ts or uptime-stamped is stored at receipt time', async () => {
    const before = Date.now();
    await batch([
      { device_id: 'a', temperature: 20 },
      { device_id: 'b', temperature: 21, uptime_s: 33, uptime: true },
      { device_id: 'c', temperature: 22, ts: 33, uptime: true }
    ]);
    expect(mockDb.telemetryLog).toHaveLength(3);
    for (const r of mockDb.telemetryLog) {
      expect(r.recordedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(r.recordedAt.getTime()).toBeLessThanOrEqual(Date.now());
    }
  });
  test('multiple uptime-stamped records for the same device_id in one batch are all stored without false dedup', async () => {
    await batch([
      { device_id: 's_dht', temperature: 25.0, uptime_s: 10, uptime: true },
      { device_id: 's_dht', temperature: 25.0, uptime_s: 40, uptime: true },
      { device_id: 's_dht', temperature: 25.5, uptime_s: 70, uptime: true },
      { device_id: 's_dht', temperature: 26.0, uptime_s: 100, uptime: true },
      { device_id: 's_dht', temperature: 26.0 }
    ]);
    expect(mockDb.telemetryLog).toHaveLength(5);
    expect(summary()).toEqual({ total_received: 5, inserted_count: 5, deduplicated_count: 0, rejected_count: 0 });
  });
  test('more than 100 records is ignored as a whole; exactly 100 is processed', async () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ device_id: `d${i}`, temperature: 20, ts: nowS() - 60 }));
    await batch(mk(101));
    expect(mockDb.telemetryLog).toHaveLength(0);
    expect(mockDb.eventLog).toHaveLength(0);
    expect(console.error).toHaveBeenCalled();
    await batch(mk(100));
    expect(mockDb.telemetryLog).toHaveLength(100);
  });
  test('re-sending a batch adds no rows; unit is part of the dedup key', async () => {
    const t = nowS() - 90;
    const recs = [{ device_id: 'a', temperature: 20, humidity: 50, ts: t }];
    await batch(recs);
    await batch(recs);
    expect(mockDb.telemetryLog).toHaveLength(2);
    expect(JSON.parse(mockDb.eventLog[1].payload).deduplicated_count).toBe(2);
  });
  test('malformed payloads never throw', async () => {
    for (const p of ['{bad', '', 'null', '42', '{"records":"x"}', '[1,2,[3]]', '[{"device_id":{"a":1},"temperature":1}]']) {
      await expect(broker.handleTelemetryBatch('gw1', p)).resolves.toBeUndefined();
    }
    expect(mockDb.telemetryLog).toHaveLength(0);
  });
  test('known devices are updated, unknown ones are not created (GOAL-011)', async () => {
    mockDb.devices.push({ id: 1, deviceId: 'known', lastSeen: null });
    await batch([{ device_id: 'known', temperature: 20, ts: nowS() - 30 }, { device_id: 'ghost', temperature: 21, ts: nowS() - 30 }]);
    expect(mockDb.devices[0].lastValue).toBe(20);
    expect(mockDb.devices).toHaveLength(1);
    expect(mockDb.telemetryLog).toHaveLength(2);
  });
});

describe('gateway status hook', () => {
  test('handleGatewayStatus is exported, updates the gateway and notifies alerts', async () => {
    await broker.handleGatewayStatus('gw1', 'offline');
    expect(mockPrisma.gateway.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'offline' }) }));
    expect(alerts.onGatewayStatus).toHaveBeenCalledWith('gw1', 'offline');
    await broker.handleGatewayStatus('gw1', 'online');
    expect(alerts.onGatewayStatus).toHaveBeenLastCalledWith('gw1', 'online');
  });
  test('an alert error does not escape', async () => {
    alerts.onGatewayStatus.mockRejectedValueOnce(new Error('x'));
    await expect(broker.handleGatewayStatus('gw1', 'offline')).resolves.toBeUndefined();
  });
});
