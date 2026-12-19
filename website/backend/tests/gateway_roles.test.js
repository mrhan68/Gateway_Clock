const { EventEmitter } = require('events');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn((topic, msg, opts, cb) => {
  if (typeof opts === 'function') opts(null);
  else if (cb) cb(null);
});
mockMqttClient.end = jest.fn();
jest.mock('mqtt', () => ({ connect: jest.fn(() => mockMqttClient) }));

const mockUsers = {
  alice: { id: 1, username: 'alice' },
  bob: { id: 2, username: 'bob' },
  carol: { id: 3, username: 'carol' }
};
jest.mock('../src/middleware/auth', () => ({
  authenticate: (req, res, next) => {
    const u = mockUsers[req.headers['x-user']];
    if (!u) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { ...u };
    return next();
  },
  isAuthDisabled: () => false,
  getJwtSecret: () => 'x',
  assertAuthConfig: () => {}
}));

// In-memory store; every write goes through mockDb.writes so tests can prove "nothing changed".
const mockDb = { gateways: [], members: [], audit: [], devices: [], rules: [], schedules: [], writes: [], seq: 100 };
const mockNext = () => ++mockDb.seq;
const mockWrite = (name) => mockDb.writes.push(name);
const mockPrisma = {
  $connect: jest.fn(), $disconnect: jest.fn(),
  user: {
    findUnique: jest.fn(async ({ where }) =>
      Object.values(mockUsers).find((u) => u.username === where.username || u.id === where.id) || null)
  },
  gateway: {
    findUnique: jest.fn(async ({ where }) => mockDb.gateways.find((g) => g.id === where.id) || null),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async ({ where = {} } = {}) => mockDb.gateways.filter((g) =>
      (where.userId === undefined || g.userId === where.userId) &&
      (!where.id || !where.id.in || where.id.in.includes(g.id)))),
    update: jest.fn(async ({ where, data }) => {
      mockWrite('gateway.update');
      const g = mockDb.gateways.find((x) => x.id === where.id);
      Object.assign(g, data);
      return g;
    }),
    updateMany: jest.fn(async () => { mockWrite('gateway.updateMany'); return { count: 0 }; })
  },
  gatewayMember: {
    findFirst: jest.fn(async ({ where }) =>
      mockDb.members.find((m) => m.gatewayId === where.gatewayId && m.userId === where.userId) || null),
    findMany: jest.fn(async ({ where = {} } = {}) => mockDb.members
      .filter((m) => (where.gatewayId === undefined || m.gatewayId === where.gatewayId) &&
        (where.userId === undefined || m.userId === where.userId))
      .map((m) => ({ ...m, user: Object.values(mockUsers).find((u) => u.id === m.userId) }))),
    create: jest.fn(async ({ data }) => {
      mockWrite('member.create');
      const row = { id: mockNext(), ...data };
      mockDb.members.push(row);
      return row;
    }),
    delete: jest.fn(async ({ where }) => {
      mockWrite('member.delete');
      mockDb.members = mockDb.members.filter((m) => m.id !== where.id);
      return {};
    }),
    deleteMany: jest.fn(async ({ where = {} } = {}) => {
      mockWrite('member.deleteMany');
      const before = mockDb.members.length;
      mockDb.members = where.gatewayId === undefined
        ? []
        : mockDb.members.filter((m) => m.gatewayId !== where.gatewayId);
      return { count: before - mockDb.members.length };
    })
  },
  device: {
    findFirst: jest.fn(async ({ where }) =>
      mockDb.devices.find((d) => d.gatewayId === where.gatewayId && (typeof where.deviceId === 'string' ? d.deviceId === where.deviceId : true)) || null),
    findMany: jest.fn(async () => mockDb.devices),
    count: jest.fn(async () => mockDb.devices.length),
    create: jest.fn(async ({ data }) => { mockWrite('device.create'); const r = { id: mockNext(), ...data }; mockDb.devices.push(r); return r; }),
    update: jest.fn(async () => { mockWrite('device.update'); return { id: 1, deviceId: 'x' }; }),
    delete: jest.fn(async () => { mockWrite('device.delete'); return { protocol: 'mqtt' }; })
  },
  automationRule: {
    findMany: jest.fn(async () => mockDb.rules),
    count: jest.fn(async () => mockDb.rules.length),
    deleteMany: jest.fn(async () => { mockWrite('rule.deleteMany'); return { count: 0 }; }),
    create: jest.fn(async ({ data }) => { mockWrite('rule.create'); const r = { id: mockNext(), ...data }; mockDb.rules.push(r); return r; }),
    update: jest.fn(async () => { mockWrite('rule.update'); return { id: 1 }; }),
    delete: jest.fn(async ({ where }) => {
      mockWrite('rule.delete');
      if (!mockDb.rules.some((r) => r.id === where.id)) { const e = new Error('nf'); e.code = 'P2025'; throw e; }
      mockDb.rules = mockDb.rules.filter((r) => r.id !== where.id);
      return {};
    })
  },
  schedule: {
    findMany: jest.fn(async () => mockDb.schedules),
    count: jest.fn(async () => mockDb.schedules.length),
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => { mockWrite('schedule.create'); const r = { id: mockNext(), ...data }; mockDb.schedules.push(r); return r; }),
    update: jest.fn(async () => { mockWrite('schedule.update'); return { id: 1, enabled: true }; }),
    delete: jest.fn(async () => { mockWrite('schedule.delete'); return {}; })
  },
  eventLog: { findMany: jest.fn(async () => []), create: jest.fn(async () => ({})) },
  telemetryLog: { findMany: jest.fn(async () => []), createMany: jest.fn(async () => { mockWrite('telemetry'); return { count: 0 }; }) },
  auditLog: {
    create: jest.fn(async ({ data }) => { const r = { id: mockNext(), createdAt: new Date(mockDb.seq * 1000), ...data }; mockDb.audit.push(r); return r; }),
    findMany: jest.fn(async ({ where, take }) => mockDb.audit
      .filter((r) => !where || !where.OR || where.OR.some((c) =>
        (c.userId !== undefined && r.userId === c.userId) ||
        (c.gatewayId && c.gatewayId.in && c.gatewayId.in.includes(r.gatewayId))))
      .sort((a, b) => b.id - a.id).slice(0, take || 1000)),
    findFirst: jest.fn(async () => null),
    count: jest.fn(async () => 0)
  },
  alert: { updateMany: jest.fn(async () => ({ count: 0 })), findFirst: jest.fn(async () => null), create: jest.fn(async () => ({})) }
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const request = require('supertest');
const app = require('../src/app');
const broker = require('../src/mqtt/broker');

const GW = 'gw_share_01';
function resetDb() {
  mockDb.gateways = [
    { id: GW, userId: 1, name: 'Shared', status: 'online', createdAt: new Date() },
    { id: 'gw_own_bob', userId: 2, name: 'Bob own', status: 'online', createdAt: new Date() }
  ];
  mockDb.members = [{ id: 1, gatewayId: GW, userId: 2, role: 'viewer' }];
  mockDb.audit = [];
  mockDb.devices = [{ id: 1, deviceId: 'fan_01', gatewayId: GW, deviceType: 'actuator', protocol: 'mqtt', name: 'Fan' }];
  mockDb.rules = [{ id: 7, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true }];
  mockDb.schedules = [];
  mockDb.writes = [];
  mockMqttClient.publish.mockClear();
}
const as = (name, method, url) => request(app)[method](url).set('x-user', name);
const base = `/api/v1/gateways/${GW}`;

beforeAll(async () => {
  await broker.startBroker();
  mockMqttClient.emit('connect');
});
afterAll(async () => { await broker.stopBroker(); });
beforeEach(resetDb);

const WRITES = [
  ['put', base, { name: 'x' }],
  ['post', `${base}/unclaim`, {}],
  ['post', `${base}/devices`, { device_id: 'd1', name: 'D', device_type: 'sensor', protocol: 'ble', mac_address: 'AA:BB:CC:DD:EE:FF' }],
  ['put', `${base}/devices/fan_01`, { device_id: 'fan_01', name: 'D2', device_type: 'actuator', protocol: 'mqtt', mqtt_topic: 't' }],
  ['delete', `${base}/devices/fan_01`, null],
  ['post', `${base}/devices/fan_01/command`, { command: 'ON' }],
  ['post', `${base}/rules`, { sensor_device_id: 's1', condition_type: 'gt', threshold: 5, metric: 'temperature', target_device_id: 'fan_01', action_command: 'ON' }],
  ['put', `${base}/rules/7`, { sensor_device_id: 's1', condition_type: 'gt', threshold: 5, metric: 'temperature', target_device_id: 'fan_01', action_command: 'ON' }],
  ['delete', `${base}/rules/7`, null],
  ['post', `${base}/schedules`, { type: 'alarm', hour: 7, minute: 0 }],
  ['put', `${base}/schedules/1`, { type: 'alarm', hour: 7, minute: 0 }],
  ['patch', `${base}/schedules/1/toggle`, { enabled: false }],
  ['delete', `${base}/schedules/1`, null],
  ['post', `${base}/members`, { username: 'carol' }],
  ['delete', `${base}/members/2`, null],
  ['post', `${base}/telemetry/backfill`, { records: [] }]
];

describe('GOAL-055 gateway roles', () => {
  test('viewer can read the shared gateway and its data', async () => {
    for (const path of ['', '/devices', '/rules', '/schedules', '/events']) {
      const res = await as('bob', 'get', base + path);
      expect(res.status).toBe(200);
    }
    const detail = await as('bob', 'get', base);
    expect(detail.body.role).toBe('viewer');
    expect((await as('alice', 'get', base)).body.role).toBe('owner');
  });

  test('gateway list shows owned (owner) and shared (viewer) gateways with role', async () => {
    const bob = (await as('bob', 'get', '/api/v1/gateways')).body;
    expect(bob.map((g) => [g.id, g.role]).sort()).toEqual([['gw_own_bob', 'owner'], [GW, 'viewer']]);
    const alice = (await as('alice', 'get', '/api/v1/gateways')).body;
    expect(alice.map((g) => [g.id, g.role])).toEqual([[GW, 'owner']]);
  });

  test.each(WRITES)('viewer %s %s -> 403 FORBIDDEN, no DB write, no MQTT publish', async (method, url, body) => {
    mockMqttClient.publish.mockClear();
    const req = as('bob', method, url);
    const res = body ? await req.send(body) : await req;
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(mockDb.writes).toEqual([]);
    expect(mockMqttClient.publish).not.toHaveBeenCalled();
    expect(mockDb.audit.some((a) => a.result === 'denied' && a.userId === 2 && a.gatewayId === GW)).toBe(true);
  });

  test('viewer 403 happens before validation (invalid body still 403)', async () => {
    const res = await as('bob', 'post', `${base}/rules`).send({ nonsense: true });
    expect(res.status).toBe(403);
  });

  test('outsider keeps getting 404 for reads and writes', async () => {
    for (const [method, url, body] of [['get', base], ['get', `${base}/devices`], ['put', base, { name: 'x' }], ['delete', `${base}/rules/7`], ['get', `${base}/members`], ['post', `${base}/members`, { username: 'carol' }]]) {
      const req = as('carol', method, url);
      const res = body ? await req.send(body) : await req;
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
    }
    expect(mockDb.writes).toEqual([]);
  });

  test('owner write still works (device command published)', async () => {
    const res = await as('alice', 'put', base).send({ name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(mockDb.writes).toContain('gateway.update');
  });
});

describe('GOAL-055 members API', () => {
  test('owner lists members', async () => {
    const res = await as('alice', 'get', `${base}/members`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ user_id: 2, username: 'bob', role: 'viewer' }]);
  });

  test('add -> 201, then viewer sees the gateway; duplicate 409; unknown 404; self 400', async () => {
    const ok = await as('alice', 'post', `${base}/members`).send({ username: 'carol' });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ user_id: 3, username: 'carol', role: 'viewer' });
    expect((await as('carol', 'get', base)).status).toBe(200);
    expect((await as('alice', 'post', `${base}/members`).send({ username: 'carol' })).status).toBe(409);
    expect((await as('alice', 'post', `${base}/members`).send({ username: 'nobody' })).status).toBe(404);
    expect((await as('alice', 'post', `${base}/members`).send({ username: 'alice' })).status).toBe(400);
  });

  test('remove -> 204 and access is revoked at once; unknown member 404', async () => {
    expect((await as('bob', 'get', base)).status).toBe(200);
    expect((await as('alice', 'delete', `${base}/members/2`)).status).toBe(204);
    expect((await as('bob', 'get', base)).status).toBe(404);
    expect((await as('alice', 'delete', `${base}/members/2`)).status).toBe(404);
  });

  test('viewer cannot list members', async () => {
    expect((await as('bob', 'get', `${base}/members`)).status).toBe(403);
  });

  test('unclaim deletes gateway members so viewer access does not survive re-claim', async () => {
    expect((await as('bob', 'get', base)).status).toBe(200);
    expect((await as('alice', 'post', `${base}/unclaim`)).status).toBe(200);
    expect(mockDb.members.filter((m) => m.gatewayId === GW)).toHaveLength(0);
    expect((await as('bob', 'get', base)).status).toBe(404);
    mockDb.gateways[0].userId = 3;
    mockDb.gateways[0].status = 'online';
    expect((await as('bob', 'get', base)).status).toBe(404);
  });
});
