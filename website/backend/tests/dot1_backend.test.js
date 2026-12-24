/**
 * Đợt 1 — backend contracts from FSD v1.1 §5:
 *   BE-05 auth closed by default, no fallback secret
 *   BE-06 owner check on every route with :gateway_id (404, no disclosure)
 *   BE-07 no auto-seeded rules/schedules (Q6)
 *   BE-08 no hidden register-claim endpoint
 *   BE-11 per-gateway limits (16/16/16)
 *   BE-10 fixed MQTT clientId + persistent session
 *   BE-13 telemetry retention
 *   BE-17 gateway factory reset → cloud unclaim + wipe
 * Covers FR-SEC-03 steps 1–4.
 */
const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn((topic, msg, opts, cb) => {
  if (typeof opts === 'function') opts(null);
  else if (cb) cb(null);
});
mockMqttClient.end = jest.fn();

jest.mock('mqtt', () => ({ connect: jest.fn(() => mockMqttClient) }));

const model = () => ({
  findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(),
  create: jest.fn(), update: jest.fn(), updateMany: jest.fn(),
  delete: jest.fn(), deleteMany: jest.fn(), count: jest.fn()
});
const mockPrisma = {
  gateway: model(), device: model(), schedule: model(), automationRule: model(),
  eventLog: model(), telemetryLog: model(), gatewayMember: model(),
  $connect: jest.fn(), $disconnect: jest.fn(),
  $transaction: jest.fn(async (fn) => fn(mockPrisma))
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const SECRET = 'dot1_test_secret';
process.env.JWT_SECRET = SECRET;
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const mqtt = require('mqtt');
const app = require('../src/app');
const broker = require('../src/mqtt/broker');
const { authenticate } = require('../src/middleware/auth');
const retention = require('../src/jobs/telemetryRetention');

const OWNER = { id: 10, username: 'alice' };
const OTHER = { id: 20, username: 'bob' };
const tokenFor = (u) => jwt.sign(u, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' });
const GW = 'gw_alice_01';
const GATEWAY_ROW = { id: GW, userId: OWNER.id, name: 'Alice GW', status: 'online', timezone: 'ICT-7' };

function resetMocks() {
  jest.clearAllMocks();
  for (const m of Object.values(mockPrisma)) {
    if (m && typeof m === 'object') {
      for (const fn of Object.values(m)) if (jest.isMockFunction(fn)) fn.mockReset();
    }
  }
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
  mockPrisma.gateway.findUnique.mockResolvedValue(GATEWAY_ROW);
  mockPrisma.gateway.findFirst.mockResolvedValue(GATEWAY_ROW);
  for (const k of ['device', 'schedule', 'automationRule', 'eventLog', 'telemetryLog']) {
    mockPrisma[k].findMany.mockResolvedValue([]);
    mockPrisma[k].count.mockResolvedValue(0);
  }
  mockPrisma.device.findFirst.mockResolvedValue({ id: 1, deviceId: 'fan_01', gatewayId: GW, deviceType: 'actuator', protocol: 'mqtt' });
  mockMqttClient.connected = true;
}

// Every route that carries :gateway_id, with a body valid enough to pass validation.
const GATEWAY_ROUTES = [
  ['get', `/api/v1/gateways/${GW}`],
  ['put', `/api/v1/gateways/${GW}`, { name: 'x' }],
  ['post', `/api/v1/gateways/${GW}/unclaim`],
  ['get', `/api/v1/gateways/${GW}/devices`],
  ['post', `/api/v1/gateways/${GW}/devices`, { device_id: 'fan_02', name: 'Fan', device_type: 'actuator', protocol: 'mqtt' }],
  ['put', `/api/v1/gateways/${GW}/devices/fan_01`, { device_id: 'fan_01', name: 'Fan', device_type: 'actuator', protocol: 'mqtt' }],
  ['delete', `/api/v1/gateways/${GW}/devices/fan_01`],
  ['post', `/api/v1/gateways/${GW}/devices/fan_01/command`, { command: 'ON' }],
  ['get', `/api/v1/gateways/${GW}/devices/fan_01/telemetry`],
  ['post', `/api/v1/gateways/${GW}/telemetry/backfill`, { records: [] }],
  ['get', `/api/v1/gateways/${GW}/schedules`],
  ['post', `/api/v1/gateways/${GW}/schedules`, { type: 'alarm', hour: 7, minute: 0 }],
  ['put', `/api/v1/gateways/${GW}/schedules/1`, { type: 'alarm', hour: 7, minute: 0 }],
  ['delete', `/api/v1/gateways/${GW}/schedules/1`],
  ['patch', `/api/v1/gateways/${GW}/schedules/1/toggle`, { enabled: false }],
  ['get', `/api/v1/gateways/${GW}/rules`],
  ['post', `/api/v1/gateways/${GW}/rules`, { sensor_device_id: 's1', condition_type: 'gt', threshold: 30, target_device_id: 'fan_01', action_command: 'ON', metric: 'temperature' }],
  ['put', `/api/v1/gateways/${GW}/rules/1`, { sensor_device_id: 's1', condition_type: 'gt', threshold: 30, target_device_id: 'fan_01', action_command: 'ON', metric: 'temperature' }],
  ['delete', `/api/v1/gateways/${GW}/rules/1`],
  ['get', `/api/v1/gateways/${GW}/events`]
];

const WRITE_FNS = ['create', 'update', 'updateMany', 'delete', 'deleteMany'];
function prismaWrites() {
  let n = 0;
  for (const k of ['gateway', 'device', 'schedule', 'automationRule', 'eventLog', 'telemetryLog']) {
    for (const f of WRITE_FNS) n += mockPrisma[k][f].mock.calls.length;
  }
  return n;
}

describe('Đợt 1 backend', () => {
  beforeAll(async () => {
    await broker.startBroker();
    mockMqttClient.emit('connect');
  });
  afterAll(async () => { await broker.stopBroker(); });
  beforeEach(resetMocks);

  describe('BE-06 / FR-SEC-03.1 — non-owner gets 404, nothing changes', () => {
    test.each(GATEWAY_ROUTES.map((r) => [r[0], r[1], r[2] || null]))('%s %s → 404 for another user', async (method, url, body) => {
      const res = await request(app)[method](url)
        .set('Authorization', `Bearer ${tokenFor(OTHER)}`)
        .send(body || {});
      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
      expect(prismaWrites()).toBe(0);
      expect(mockMqttClient.publish).not.toHaveBeenCalled();
    });

    test('unclaimed gateway (userId null) is also 404', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValue({ ...GATEWAY_ROW, userId: null });
      const res = await request(app).get(`/api/v1/gateways/${GW}/rules`)
        .set('Authorization', `Bearer ${tokenFor(OWNER)}`);
      expect(res.statusCode).toBe(404);
    });

    test('non-existent gateway gives the same 404 as a foreign one', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValue(null);
      const res = await request(app).get(`/api/v1/gateways/${GW}/devices`)
        .set('Authorization', `Bearer ${tokenFor(OTHER)}`);
      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
    });
  });

  describe('FR-SEC-03.2 — owner reaches the routes', () => {
    test.each([
      `/api/v1/gateways/${GW}`,
      `/api/v1/gateways/${GW}/devices`,
      `/api/v1/gateways/${GW}/schedules`,
      `/api/v1/gateways/${GW}/rules`,
      `/api/v1/gateways/${GW}/events`,
      `/api/v1/gateways/${GW}/devices/fan_01/telemetry`
    ])('GET %s → 200', async (url) => {
      const res = await request(app).get(url).set('Authorization', `Bearer ${tokenFor(OWNER)}`);
      expect(res.statusCode).toBe(200);
    });
  });

  describe('BE-05 — auth closed by default', () => {
    const mockRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
    afterEach(() => { delete process.env.REQUIRE_AUTH; process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = SECRET; });

    test('REQUIRE_AUTH unset → 401 without token', async () => {
      const res = await request(app).get('/api/v1/gateways');
      expect(res.statusCode).toBe(401);
    });

    test('REQUIRE_AUTH=false outside production → bypass', () => {
      process.env.REQUIRE_AUTH = 'false';
      const next = jest.fn();
      authenticate({ headers: {} }, mockRes(), next);
      expect(next).toHaveBeenCalled();
    });

    test('REQUIRE_AUTH=false in production → still 401', () => {
      process.env.REQUIRE_AUTH = 'false';
      process.env.NODE_ENV = 'production';
      const res = mockRes(); const next = jest.fn();
      authenticate({ headers: {} }, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    test('token signed with the old fallback secret is rejected when JWT_SECRET is unset', () => {
      delete process.env.JWT_SECRET;
      const forged = jwt.sign(OWNER, 'fallback_secret');
      const res = mockRes(); const next = jest.fn();
      authenticate({ headers: { authorization: `Bearer ${forged}` } }, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalledWith(200);
    });

    test('FR-SEC-03.3 — startServer exits(1) without JWT_SECRET, before touching the DB', async () => {
      delete process.env.JWT_SECRET;
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
      const err = jest.spyOn(console, 'error').mockImplementation(() => {});
      await app.startServer();
      expect(exit).toHaveBeenCalledWith(1);
      expect(mockPrisma.$connect).not.toHaveBeenCalled();
      exit.mockRestore(); err.mockRestore();
    });

    test('/auth/login with JWT_SECRET unset → 500, never signs with a fallback', async () => {
      delete process.env.JWT_SECRET;
      const { hashPassword } = require('../src/routes/auth');
      mockPrisma.user = { findUnique: jest.fn().mockResolvedValue({ id: 1, username: 'u', passwordHash: hashPassword('secret1') }) };
      const res = await request(app).post('/auth/login').send({ username: 'u', password: 'secret1' });
      expect(res.statusCode).toBe(500);
      expect(res.body.access_token).toBeUndefined();
    });
  });

  describe('BE-08 / FR-SEC-03.4 — register-claim removed', () => {
    test('POST /gateways/register-claim → 404', async () => {
      const res = await request(app).post('/api/v1/gateways/register-claim')
        .set('Authorization', `Bearer ${tokenFor(OWNER)}`)
        .send({ mac_address: 'AA:BB:CC:DD:EE:FF', claim_code: 'ABCDEF' });
      expect(res.statusCode).toBe(404);
      expect(mockPrisma.gateway.create).not.toHaveBeenCalled();
      expect(mockPrisma.gateway.update).not.toHaveBeenCalled();
    });
  });

  describe('BE-07 — no auto-seeding (Q6)', () => {
    test('empty rules list stays empty; nothing created or published', async () => {
      const res = await request(app).get(`/api/v1/gateways/${GW}/rules`)
        .set('Authorization', `Bearer ${tokenFor(OWNER)}`);
      expect(res.statusCode).toBe(200);
      expect(res.body.data ?? res.body).toEqual([]);
      expect(mockPrisma.automationRule.create).not.toHaveBeenCalled();
      expect(mockMqttClient.publish).not.toHaveBeenCalled();
    });

    test('empty schedules list stays empty', async () => {
      const res = await request(app).get(`/api/v1/gateways/${GW}/schedules`)
        .set('Authorization', `Bearer ${tokenFor(OWNER)}`);
      expect(res.statusCode).toBe(200);
      expect(mockPrisma.schedule.create).not.toHaveBeenCalled();
    });

    test('publishScheduleConfig with an empty DB publishes empty lists', async () => {
      await broker.publishScheduleConfig(GW);
      expect(mockPrisma.automationRule.create).not.toHaveBeenCalled();
      expect(mockPrisma.schedule.create).not.toHaveBeenCalled();
      const [topic, payload] = mockMqttClient.publish.mock.calls[0];
      expect(topic).toBe(`gateway/${GW}/config/schedule`);
      const body = JSON.parse(payload);
      expect(body.rules).toEqual([]);
      expect(body.schedules).toEqual([]);
    });

    test('seeding helper is gone from the broker API', () => {
      expect(broker.ensureDefaultSchedulesAndRules).toBeUndefined();
    });
  });

  describe('BE-10 — fixed MQTT clientId, persistent session', () => {
    afterEach(async () => {
      delete process.env.MQTT_CLIENT_ID;
      await broker.stopBroker();
      await broker.startBroker();
      mockMqttClient.emit('connect');
    });

    test('MQTT_CLIENT_ID set → that clientId with clean:false, QoS 1 subscriptions', async () => {
      await broker.stopBroker();
      process.env.MQTT_CLIENT_ID = 'smartclock-backend-render';
      mqtt.connect.mockClear();
      mockMqttClient.subscribe.mockClear();
      await broker.startBroker();
      mockMqttClient.emit('connect');
      const opts = mqtt.connect.mock.calls[0][1];
      expect(opts.clientId).toBe('smartclock-backend-render');
      expect(opts.clean).toBe(false);
      for (const [, o] of mockMqttClient.subscribe.mock.calls) expect(o.qos).toBe(1);
    });

    test('persistent session uses MQTT 5 with a 7-day expiry (MQTT 3.x sessions last 2 h on EMQX Serverless)', async () => {
      await broker.stopBroker();
      process.env.MQTT_CLIENT_ID = 'smartclock-backend-render';
      mqtt.connect.mockClear();
      await broker.startBroker();
      const opts = mqtt.connect.mock.calls[0][1];
      expect(opts.protocolVersion).toBe(5);
      expect(opts.properties.sessionExpiryInterval).toBe(7 * 24 * 3600);
    });

    test('going to sleep swaps live telemetry for backfill batches; a refused swap does not block', async () => {
      await broker.stopBroker();
      process.env.MQTT_CLIENT_ID = 'smartclock-backend-render';
      await broker.startBroker();
      const { subscribe, unsubscribe, connected } = mockMqttClient;
      try {
        mockMqttClient.connected = true;
        mockMqttClient.unsubscribe = jest.fn((_t, cb) => cb && cb());
        mockMqttClient.subscribe = jest.fn((_t, _o, cb) => cb && cb(new Error('refused')));
        mockMqttClient.end.mockClear();
        await Promise.all([broker.stopBroker(), broker.stopBroker()]); // SIGINT + SIGTERM
        expect(mockMqttClient.end).toHaveBeenCalledTimes(1);
        expect(mockMqttClient.unsubscribe).toHaveBeenCalledWith('gateway/+/ble/discovered', expect.any(Function));
        expect(mockMqttClient.unsubscribe).toHaveBeenCalledWith('gateway/+/telemetry/#', expect.any(Function));
        expect(mockMqttClient.subscribe).toHaveBeenCalledWith('gateway/+/telemetry/batch', { qos: 1 }, expect.any(Function));
      } finally {
        Object.assign(mockMqttClient, { subscribe, unsubscribe, connected });
      }
    });

    test('MQTT_CLIENT_ID unset → random id and clean session (local dev must not steal Render session)', async () => {
      await broker.stopBroker();
      mqtt.connect.mockClear();
      await broker.startBroker();
      const opts = mqtt.connect.mock.calls[0][1];
      expect(opts.clientId).toMatch(/^backend_/);
      expect(opts.clean).toBe(true);
    });
  });

  describe('BE-13 — telemetry retention', () => {
    afterEach(() => { delete process.env.TELEMETRY_RETENTION_DAYS; });

    test('deletes TelemetryLog older than 30 days by default', async () => {
      mockPrisma.telemetryLog.deleteMany.mockResolvedValue({ count: 7 });
      const now = new Date('2026-12-13T00:00:00Z');
      const n = await retention.purgeOldTelemetry({ now });
      expect(n).toBe(7);
      const where = mockPrisma.telemetryLog.deleteMany.mock.calls[0][0].where;
      expect(where.recordedAt.lt.toISOString()).toBe('2026-11-13T00:00:00.000Z');
    });

    test('TELEMETRY_RETENTION_DAYS overrides; invalid values fall back to 30', () => {
      process.env.TELEMETRY_RETENTION_DAYS = '7';
      expect(retention.retentionDays()).toBe(7);
      process.env.TELEMETRY_RETENTION_DAYS = 'abc';
      expect(retention.retentionDays()).toBe(30);
      process.env.TELEMETRY_RETENTION_DAYS = '0';
      expect(retention.retentionDays()).toBe(30);
    });

    test('a DB error is logged, not thrown', async () => {
      mockPrisma.telemetryLog.deleteMany.mockRejectedValue(new Error('db down'));
      const err = jest.spyOn(console, 'error').mockImplementation(() => {});
      await expect(retention.purgeOldTelemetry()).resolves.toBe(0);
      err.mockRestore();
    });
  });

  describe('BE-11 — limits match firmware (16 rules, 16 schedules, 16 BLE sensors)', () => {
    const auth = () => ({ Authorization: `Bearer ${tokenFor(OWNER)}` });

    test('17th rule → 400, not created', async () => {
      mockPrisma.automationRule.count.mockResolvedValue(16);
      const res = await request(app).post(`/api/v1/gateways/${GW}/rules`).set(auth())
        .send({ sensor_device_id: 's1', condition_type: 'gt', threshold: 30, target_device_id: 'fan_01', action_command: 'ON', metric: 'temperature' });
      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(mockPrisma.automationRule.create).not.toHaveBeenCalled();
    });

    test('17th schedule → 400, not created', async () => {
      mockPrisma.schedule.count.mockResolvedValue(16);
      const res = await request(app).post(`/api/v1/gateways/${GW}/schedules`).set(auth())
        .send({ type: 'alarm', hour: 7, minute: 0 });
      expect(res.statusCode).toBe(400);
      expect(mockPrisma.schedule.create).not.toHaveBeenCalled();
    });

    test('17th BLE sensor → 400; counted per protocol=ble', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.count.mockResolvedValue(16);
      const res = await request(app).post(`/api/v1/gateways/${GW}/devices`).set(auth())
        .send({ device_id: 'sensor_17', name: 'S17', device_type: 'sensor', protocol: 'ble', mac_address: 'AA:BB:CC:DD:EE:17' });
      expect(res.statusCode).toBe(400);
      expect(mockPrisma.device.count).toHaveBeenCalledWith({ where: { gatewayId: GW, protocol: 'ble' } });
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
    });

    test('16th rule is still accepted', async () => {
      mockPrisma.automationRule.count.mockResolvedValue(15);
      mockPrisma.automationRule.create.mockResolvedValue({ id: 16, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 30, targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true, hysteresis: 1.5, cooldownS: 60 });
      const res = await request(app).post(`/api/v1/gateways/${GW}/rules`).set(auth())
        .send({ sensor_device_id: 's1', condition_type: 'gt', threshold: 30, target_device_id: 'fan_01', action_command: 'ON', metric: 'temperature' });
      expect(res.statusCode).toBe(201);
    });
  });

  describe('BE-17 — factory reset reported by gateway', () => {
    test('subscribes to gateway/+/system/factory_reset at QoS 1', () => {
      const topics = mockMqttClient.subscribe.mock.calls.map((c) => c[0]);
      // subscriptions happened on the beforeAll connect; re-emit to capture
      mockMqttClient.subscribe.mockClear();
      mockMqttClient.emit('connect');
      const now = mockMqttClient.subscribe.mock.calls.map((c) => c[0]);
      expect(now.concat(topics)).toContain('gateway/+/system/factory_reset');
    });

    test('wipes rules, schedules, devices; unclaims; logs event; clears retained config', async () => {
      await broker.handleGatewayFactoryReset(GW, JSON.stringify({ reason: 'button', timestamp: 1765600000 }));
      expect(mockPrisma.automationRule.deleteMany).toHaveBeenCalledWith({ where: { gatewayId: GW } });
      expect(mockPrisma.schedule.deleteMany).toHaveBeenCalledWith({ where: { gatewayId: GW } });
      expect(mockPrisma.device.deleteMany).toHaveBeenCalledWith({ where: { gatewayId: GW } });
      expect(mockPrisma.gateway.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: GW },
        data: expect.objectContaining({ userId: null, status: 'unclaimed', claimCode: null, claimExpiresAt: null })
      }));
      expect(mockPrisma.eventLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ gatewayId: GW, eventType: 'FACTORY_RESET' })
      }));
      const clear = mockMqttClient.publish.mock.calls.find((c) => c[0] === `gateway/${GW}/config/schedule`);
      expect(clear).toBeDefined();
      expect(clear[1]).toBe('');
      expect(clear[2]).toEqual(expect.objectContaining({ retain: true }));
    });

    test('routed from the MQTT topic', async () => {
      mockMqttClient.emit('message', `gateway/${GW}/system/factory_reset`, Buffer.from('{}'));
      await new Promise((r) => setTimeout(r, 20));
      expect(mockPrisma.gateway.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ userId: null })
      }));
    });

    test('unknown gateway → no writes, no publish', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValue(null);
      await broker.handleGatewayFactoryReset('gw_unknown', '{}');
      expect(prismaWrites()).toBe(0);
      expect(mockMqttClient.publish).not.toHaveBeenCalled();
    });
  });
});
