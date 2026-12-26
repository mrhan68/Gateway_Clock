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

const actions = () => mockDb.audit.map((a) => `${a.action}:${a.result}`);

describe('GOAL-058 audit log', () => {
  test('rule, schedule, device and command actions are audited with user, ip and gateway', async () => {
    await as('alice', 'post', `${base}/rules`).send({ sensor_device_id: 's2', condition_type: 'gt', threshold: 5, metric: 'temperature', target_device_id: 'fan_01', action_command: 'ON' });
    await as('alice', 'put', `${base}/rules/7`).send({ sensor_device_id: 's1', condition_type: 'gt', threshold: 6, metric: 'temperature', target_device_id: 'fan_01', action_command: 'ON' });
    await as('alice', 'delete', `${base}/rules/7`);
    await as('alice', 'post', `${base}/schedules`).send({ type: 'alarm', hour: 7, minute: 0 });
    await as('alice', 'post', `${base}/devices`).send({ device_id: 'd1', name: 'D', device_type: 'sensor', protocol: 'ble', mac_address: 'AA:BB:CC:DD:EE:FF' });
    await as('alice', 'delete', `${base}/devices/fan_01`);
    await as('alice', 'post', `${base}/members`).send({ username: 'carol' });
    await as('alice', 'delete', `${base}/members/3`);
    const got = actions();
    for (const a of ['rule.create', 'rule.update', 'rule.delete', 'device.create', 'device.delete', 'member.add', 'member.remove']) {
      expect(got).toContain(`${a}:success`);
    }
    expect(got.some((a) => a.startsWith('schedule.create'))).toBe(true);
    const row = mockDb.audit.find((a) => a.action === 'rule.create');
    expect(row).toMatchObject({ userId: 1, username: 'alice', gatewayId: GW });
    expect(row.ip).toBeTruthy();
  });

  test('relay command is audited', async () => {
    await as('alice', 'post', `${base}/devices/fan_01/command`).send({ command: 'ON' });
    expect(mockDb.audit.find((a) => a.action === 'device.command')).toMatchObject({ userId: 1, gatewayId: GW });
  });

  test('failed action is recorded with result failure; viewer attempt with denied', async () => {
    await as('alice', 'delete', `${base}/rules/999`);
    expect(actions()).toContain('rule.delete:failure');
    await as('bob', 'delete', `${base}/rules/7`);
    expect(actions()).toContain('rule.delete:denied');
    await as('bob', 'post', `${base}/devices/fan_01/command`).send({ command: 'ON' });
    expect(actions()).toContain('device.command:denied');
  });

  test('audit rows contain no password, token or measurement values', async () => {
    await as('alice', 'post', `${base}/members`).send({ username: 'carol', password: 'secret-pw-123', token: 'tok-abc' });
    const dump = JSON.stringify(mockDb.audit);
    expect(dump).not.toMatch(/secret-pw-123|tok-abc/);
  });

  test('GET /audit-log returns own entries and entries of owned gateways, never others', async () => {
    await as('bob', 'delete', `${base}/rules/7`); // denied, bob's own entry on alice's gateway
    mockDb.audit.push({ id: 900, createdAt: new Date(), userId: 3, username: 'carol', ip: '1.1.1.1', action: 'auth.login', result: 'success', gatewayId: null, detail: null });
    mockDb.audit.push({ id: 901, createdAt: new Date(), userId: 2, username: 'bob', ip: '1.1.1.1', action: 'rule.create', result: 'success', gatewayId: 'gw_own_bob', detail: null });

    const alice = (await as('alice', 'get', '/api/v1/audit-log')).body;
    expect(alice.some((r) => r.user_id === 2 && r.gateway_id === GW)).toBe(true); // alice owns the gateway
    expect(alice.some((r) => r.user_id === 3)).toBe(false);
    expect(alice.some((r) => r.gateway_id === 'gw_own_bob')).toBe(false);
    expect(Object.keys(alice[0]).sort()).toEqual(['action', 'created_at', 'detail', 'gateway_id', 'id', 'ip', 'result', 'user_id', 'username']);
    const ids = alice.map((r) => r.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));

    const bob = (await as('bob', 'get', '/api/v1/audit-log')).body;
    expect(bob.every((r) => r.user_id === 2 || r.gateway_id === 'gw_own_bob')).toBe(true);
    expect(bob.some((r) => r.user_id === 3)).toBe(false);
    const carol = (await as('carol', 'get', '/api/v1/audit-log')).body;
    expect(carol.map((r) => r.user_id)).toEqual([3]);
  });

  test('result is capped at 200 rows', async () => {
    for (let i = 0; i < 250; i++) mockDb.audit.push({ id: 1000 + i, createdAt: new Date(), userId: 1, username: 'alice', ip: null, action: 'x', result: 'success', gatewayId: null, detail: null });
    expect((await as('alice', 'get', '/api/v1/audit-log')).body).toHaveLength(200);
  });

  test('no route creates, edits or deletes audit rows', async () => {
    mockDb.audit.push({ id: 5, createdAt: new Date(), userId: 1, username: 'alice', ip: null, action: 'x', result: 'success', gatewayId: null, detail: null });
    for (const m of ['post', 'put', 'patch', 'delete']) {
      for (const url of ['/api/v1/audit-log', '/api/v1/audit-log/5']) {
        const res = await as('alice', m, url).send({ action: 'forged' });
        expect([403, 404, 405]).toContain(res.status);
      }
    }
    expect(mockDb.audit).toHaveLength(1);
    expect(mockDb.audit[0].action).toBe('x');
  });
});
