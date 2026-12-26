/**
 * GOAL-076 — POST/PUT of a conflicting rule answers 409 RULE_CONFLICT and changes nothing.
 */
const jwt = require('jsonwebtoken');

jest.mock('mqtt', () => ({ connect: jest.fn() }));
const mockDb = { rules: [], devices: [], seq: 100 };
jest.mock('../src/config/prisma', () => ({
  gateway: { findUnique: jest.fn(async () => ({ id: 'gw_1', userId: 1, status: 'online' })) },
  gatewayMember: { findFirst: jest.fn(async () => null) },
  auditLog: { create: jest.fn(async () => ({})) },
  device: {
    findFirst: jest.fn(async ({ where }) => mockDb.devices.find((d) => d.deviceId === where.deviceId) || null),
    create: jest.fn(async ({ data }) => { mockDb.devices.push(data); return data; })
  },
  automationRule: {
    findMany: jest.fn(async () => mockDb.rules.map((r) => ({ ...r }))),
    count: jest.fn(async () => mockDb.rules.length),
    create: jest.fn(async ({ data }) => { const r = { id: ++mockDb.seq, ...data }; mockDb.rules.push(r); return r; }),
    update: jest.fn(async ({ where, data }) => {
      const r = mockDb.rules.find((x) => x.id === where.id);
      if (!r) { const e = new Error('nf'); e.code = 'P2025'; throw e; }
      for (const [k, v] of Object.entries(data)) if (v !== undefined) r[k] = v;
      return { ...r };
    })
  }
}));

process.env.JWT_SECRET = 'rule_conflict_secret';
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const app = require('../src/app');
const prisma = require('../src/config/prisma');
const broker = require('../src/mqtt/broker');

const AUTH = {
  Authorization: `Bearer ${jwt.sign({ id: 1, username: 'alice' }, process.env.JWT_SECRET,
    { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' })}`
};
const URL = '/api/v1/gateways/gw_1/rules';
const body = (extra = {}) => ({
  sensor_device_id: 's1', condition_type: 'gt', threshold: 28, metric: 'temperature',
  target_device_id: 'fan_01', action_command: 'ON', ...extra
});
const stored = (extra = {}) => ({
  id: 1, gatewayId: 'gw_1', sensorDeviceId: 's1', conditionType: 'gt', threshold: 28, metric: 'temperature',
  targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true, ...extra
});
const post = (extra) => request(app).post(URL).set(AUTH).send(body(extra));
const put = (id, extra) => request(app).put(`${URL}/${id}`).set(AUTH).send(body(extra));

let publish;
beforeEach(() => {
  jest.clearAllMocks();
  mockDb.rules = [stored()];
  mockDb.devices = [];
  publish = jest.spyOn(broker, 'publishScheduleConfig').mockResolvedValue(true);
});

function expectConflict(res) {
  expect(res.status).toBe(409);
  expect(res.body.error).toMatchObject({ code: 'RULE_CONFLICT', status: 409 });
}

describe('POST', () => {
  test('refused rule: nothing stored, no device row, nothing published; message names the other rule', async () => {
    const res = await post({ condition_type: 'lt', threshold: 30, action_command: 'OFF' });
    expectConflict(res);
    expect(res.body.error.message).toContain('nhiệt độ trên 28 °C');
    expect(prisma.automationRule.create).not.toHaveBeenCalled();
    expect(prisma.device.create).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  test.each([
    ['gt + gt', {}, 409],
    ['eq runs as gt', { condition_type: 'eq', threshold: 50 }, 409],
    ['lt at the gt threshold (ends included)', { condition_type: 'lt', threshold: 28 }, 409],
    ['lt just below the gt threshold', { condition_type: 'lt', threshold: 27.9 }, 201],
    ['relay alias', { target_device_id: 'relay_1' }, 409],
    ['other sensor', { sensor_device_id: 's2' }, 201],
    ['other metric', { metric: 'humidity' }, 201],
    ['fan and heater both ON', { target_device_id: 'heater_01' }, 201],
    ['disabled new rule', { enabled: false }, 201]
  ])('%s -> %i', async (_name, extra, status) => {
    expect((await post(extra)).status).toBe(status);
  });

  test('lt + lt always conflicts, with % for humidity', async () => {
    mockDb.rules = [stored({ conditionType: 'lt', threshold: 40, metric: null, sensorDeviceId: 'hum_1', targetDeviceId: 'relay_3' })];
    const res = await post({ sensor_device_id: 'hum_1', condition_type: 'lt', threshold: 10, metric: 'humidity', target_device_id: 'dehumidifier_01' });
    expectConflict(res);
    expect(res.body.error.message).toContain('độ ẩm dưới 40 %');
  });

  test('a disabled stored rule never conflicts', async () => {
    mockDb.rules = [stored({ enabled: false })];
    expect((await post()).status).toBe(201);
  });

  test('two conflicting requests at once: only one is stored', async () => {
    mockDb.rules = [];
    const res = await Promise.all([post(), post({ threshold: 31 })]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(mockDb.rules).toHaveLength(1);
  });
});

describe('PUT', () => {
  beforeEach(() => { mockDb.rules = [stored(), stored({ id: 2, conditionType: 'lt', threshold: 20 })]; });

  test('a rule never conflicts with itself', async () => {
    expect((await put(1, { threshold: 29 })).status).toBe(200);
  });

  test('edit into a conflict is refused and nothing changes', async () => {
    expectConflict(await put(2, { condition_type: 'lt', threshold: 28 }));
    expect(prisma.automationRule.update).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  test('switching a conflicting rule on again is refused, switching it off works', async () => {
    mockDb.rules = [stored(), stored({ id: 2, threshold: 30, enabled: false })];
    expectConflict(await put(2, { threshold: 30, enabled: true }));
    mockDb.rules[1].enabled = true; // already stored conflicting pair
    expect((await put(2, { threshold: 30, enabled: false })).status).toBe(200);
  });

  test('without enabled in the body the stored value counts', async () => {
    mockDb.rules = [stored(), stored({ id: 2, threshold: 30, enabled: false })];
    expect((await put(2, { threshold: 31 })).status).toBe(200);
  });

  test('unknown id stays 404', async () => {
    const res = await put(99);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RULE_NOT_FOUND');
  });
});
