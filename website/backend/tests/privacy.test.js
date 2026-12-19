/**
 * Privacy tests, one describe block per goal:
 *   GOAL-059 — EventLog keeps no measurement data and is purged after 90 days (VD-14)
 *   (GOAL-060 account deletion tests are appended below by a later task)
 */
jest.mock('mqtt', () => ({ connect: jest.fn(() => ({ on: jest.fn(), subscribe: jest.fn(), publish: jest.fn(), end: jest.fn() })) }));
jest.mock('../src/services/alerts', () => ({
  onTelemetry: jest.fn(async () => {}),
  onGatewayStatus: jest.fn(async () => {}),
  checkOfflineAlerts: jest.fn(async () => {}),
  startAlertMonitor: jest.fn(),
  stopAlertMonitor: jest.fn()
}));

const mockDb = { eventLog: [], telemetryLog: [], alert: [], nextId: 1 };
function mockMatch(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    const x = row[k];
    if (v instanceof Date) return x instanceof Date && x.getTime() === v.getTime();
    if (v && typeof v === 'object') {
      if ('lt' in v) return x != null && x < v.lt;
      return true;
    }
    return x === v;
  });
}
function mockTable(name) {
  return {
    create: jest.fn(async ({ data }) => { const r = { id: mockDb.nextId++, ...data }; mockDb[name].push(r); return r; }),
    findFirst: jest.fn(async ({ where }) => mockDb[name].find((r) => mockMatch(r, where)) || null),
    findMany: jest.fn(async ({ where } = {}) => mockDb[name].filter((r) => mockMatch(r, where)).map((r) => ({ ...r }))),
    update: jest.fn(async ({ where, data }) => { const r = mockDb[name].find((x) => x.id === where.id); Object.assign(r, data); return r; }),
    deleteMany: jest.fn(async ({ where } = {}) => {
      const keep = mockDb[name].filter((r) => !mockMatch(r, where));
      const count = mockDb[name].length - keep.length;
      mockDb[name] = keep;
      return { count };
    })
  };
}
const mockPrisma = {
  eventLog: mockTable('eventLog'),
  telemetryLog: mockTable('telemetryLog'),
  alert: mockTable('alert'),
  device: { findFirst: jest.fn(async () => null), update: jest.fn() },
  gateway: { updateMany: jest.fn(async () => ({ count: 1 })) },
  $connect: jest.fn(), $disconnect: jest.fn(),
  $transaction: jest.fn(async (fn) => fn(mockPrisma))
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

process.env.JWT_SECRET = 'privacy_test_secret';

const broker = require('../src/mqtt/broker');
const { purgeOldEvents, scrubRawPayloads, startEventRetentionJob } = require('../src/jobs/eventLogRetention');

const DAY = 86400000;
const nowS = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  mockDb.eventLog = []; mockDb.telemetryLog = []; mockDb.alert = [];
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GOAL-059 EventLog privacy and retention', () => {
  test('exports keep their names', () => {
    expect(typeof purgeOldEvents).toBe('function');
    expect(typeof scrubRawPayloads).toBe('function');
    expect(typeof startEventRetentionJob).toBe('function');
  });

  describe('backfill event carries counts only', () => {
    test('payload has exactly the four counters and no raw measurement data', async () => {
      const t = nowS() - 60;
      const raw = JSON.stringify([
        { device_id: 'sensor_a', temperature: 23.456, humidity: 61.25, ts: t },
        { device_id: 'sensor_a', temperature: 999, ts: t + 1 }
      ]);
      await broker.handleTelemetryBatch('gw1', raw);
      const ev = mockDb.eventLog.find((e) => e.eventType === 'telemetry_batch_backfill');
      expect(ev).toBeDefined();
      const body = JSON.parse(ev.payload);
      expect(Object.keys(body).sort()).toEqual(['deduplicated_count', 'inserted_count', 'rejected_count', 'total_received']);
      expect(body).toEqual({ total_received: 2, inserted_count: 2, deduplicated_count: 0, rejected_count: 1 });
      expect(ev.payload).not.toMatch(/raw|23\.456|61\.25|999/);
    });
    test('non-JSON batch payload is not stored verbatim either', async () => {
      await broker.handleTelemetryBatch('gw1', 'SECRET-NOT-JSON');
      for (const e of mockDb.eventLog) expect(String(e.payload)).not.toContain('SECRET-NOT-JSON');
    });
  });

  describe('scrubRawPayloads', () => {
    const seed = () => {
      mockDb.eventLog.push(
        { id: 1, gatewayId: 'g', eventType: 'telemetry_batch_backfill', occurredAt: new Date(),
          payload: JSON.stringify({ total_received: 2, inserted_count: 1, deduplicated_count: 1, raw: '[{"temperature":22}]' }) },
        { id: 2, gatewayId: 'g', eventType: 'telemetry_batch_backfill', occurredAt: new Date(),
          payload: JSON.stringify({ total_received: 1, inserted_count: 1, deduplicated_count: 0, raw: { a: 1 } }) },
        { id: 3, gatewayId: 'g', eventType: 'telemetry_batch_backfill', occurredAt: new Date(),
          payload: JSON.stringify({ total_received: 1, inserted_count: 1, deduplicated_count: 0, rejected_count: 0 }) },
        { id: 4, gatewayId: 'g', eventType: 'telemetry_batch_backfill', occurredAt: new Date(), payload: 'not json {raw' },
        { id: 5, gatewayId: 'g', eventType: 'telemetry_batch_backfill', occurredAt: new Date(), payload: null },
        { id: 6, gatewayId: 'g', eventType: 'relay_state_changed', occurredAt: new Date(),
          payload: JSON.stringify({ relay_id: 1, state: 'ON', raw: 'keep me' }) }
      );
    };
    test('removes raw, keeps counts, leaves other events and non-JSON untouched; returns rows changed', async () => {
      seed();
      const before6 = mockDb.eventLog[5].payload;
      const n = await scrubRawPayloads();
      expect(n).toBe(2);
      expect(JSON.parse(mockDb.eventLog[0].payload)).toEqual({ total_received: 2, inserted_count: 1, deduplicated_count: 1 });
      expect(JSON.parse(mockDb.eventLog[1].payload)).toEqual({ total_received: 1, inserted_count: 1, deduplicated_count: 0 });
      expect(JSON.parse(mockDb.eventLog[2].payload).rejected_count).toBe(0);
      expect(mockDb.eventLog[3].payload).toBe('not json {raw');
      expect(mockDb.eventLog[4].payload).toBeNull();
      expect(mockDb.eventLog[5].payload).toBe(before6);
    });
    test('is idempotent: second run changes 0 rows', async () => {
      seed();
      expect(await scrubRawPayloads()).toBe(2);
      const snapshot = JSON.stringify(mockDb.eventLog);
      expect(await scrubRawPayloads()).toBe(0);
      expect(JSON.stringify(mockDb.eventLog)).toBe(snapshot);
    });
    test('survives a database error and returns a number', async () => {
      mockPrisma.eventLog.findMany.mockRejectedValueOnce(new Error('db down'));
      await expect(scrubRawPayloads()).resolves.toBe(0);
    });
  });

  describe('purgeOldEvents', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    const ago = (d) => new Date(now.getTime() - d * DAY);
    const seed = () => {
      mockDb.eventLog.push(
        { id: 1, gatewayId: 'g', eventType: 'x', occurredAt: ago(91) },
        { id: 2, gatewayId: 'g', eventType: 'x', occurredAt: ago(89) },
        { id: 3, gatewayId: 'g', eventType: 'x', occurredAt: ago(400) }
      );
      mockDb.alert.push(
        { id: 1, status: 'closed', closedAt: ago(91) },
        { id: 2, status: 'closed', closedAt: ago(10) },
        { id: 3, status: 'open', closedAt: null, openedAt: ago(200) },
        { id: 4, status: 'open', closedAt: ago(200) }
      );
    };
    test('deletes events older than 90 days by default and closed alerts closed longer ago', async () => {
      seed();
      const n = await purgeOldEvents({ now });
      expect(mockDb.eventLog.map((e) => e.id)).toEqual([2]);
      expect(mockDb.alert.map((a) => a.id).sort()).toEqual([2, 3, 4]);
      expect(n).toBe(3);
    });
    test('days option overrides the default', async () => {
      seed();
      await purgeOldEvents({ now, days: 5 });
      expect(mockDb.eventLog).toHaveLength(0);
      expect(mockDb.alert.map((a) => a.id).sort()).toEqual([3, 4]);
    });
    test('EVENT_RETENTION_DAYS sets the default', async () => {
      process.env.EVENT_RETENTION_DAYS = '30';
      try {
        mockDb.eventLog.push({ id: 1, gatewayId: 'g', eventType: 'x', occurredAt: ago(40) }, { id: 2, gatewayId: 'g', eventType: 'x', occurredAt: ago(20) });
        await purgeOldEvents({ now });
        expect(mockDb.eventLog.map((e) => e.id)).toEqual([2]);
      } finally {
        delete process.env.EVENT_RETENTION_DAYS;
      }
    });
    test('works without options and survives database errors', async () => {
      await expect(purgeOldEvents()).resolves.toBe(0);
      mockPrisma.eventLog.deleteMany.mockRejectedValueOnce(new Error('db'));
      mockPrisma.alert.deleteMany.mockRejectedValueOnce(new Error('db'));
      await expect(purgeOldEvents({ now })).resolves.toBe(0);
    });
  });
});

// ── GOAL-060: account deletion end to end ──
describe('GOAL-060 account deletion', () => {
  const request = require('supertest');
  const TABLES = ['user', 'refreshToken', 'gateway', 'device', 'schedule', 'automationRule', 'eventLog',
    'telemetryLog', 'gatewayMember', 'alertRule', 'alert', 'auditLog'];
  const saved = {};
  let db;
  let app;
  let hashPassword;

  const test_in = (x, v) => v.includes(x);
  function match(row, where = {}) {
    return Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('in' in v) return test_in(row[k], v.in);
        if ('lt' in v) return row[k] != null && row[k] < v.lt;
        if ('gte' in v) return row[k] >= v.gte;
        return true;
      }
      return row[k] === v;
    });
  }
  // FK guard: parents may not be removed while children still reference them
  const CHILDREN = {
    gateway: [['device', 'gatewayId', 'id'], ['schedule', 'gatewayId', 'id'], ['automationRule', 'gatewayId', 'id'],
      ['eventLog', 'gatewayId', 'id'], ['telemetryLog', 'gatewayId', 'id'], ['gatewayMember', 'gatewayId', 'id'],
      ['alertRule', 'gatewayId', 'id'], ['alert', 'gatewayId', 'id']],
    user: [['refreshToken', 'userId', 'id'], ['gatewayMember', 'userId', 'id'], ['gateway', 'userId', 'id'], ['alert', 'userId', 'id']]
  };
  function guardFk(name, rows) {
    for (const [child, col, key] of (CHILDREN[name] || [])) {
      for (const r of rows) {
        if (db[child].some((c) => c[col] === r[key])) throw new Error(`FK violation: ${child}.${col} -> ${name}`);
      }
    }
  }
  function table(name) {
    return {
      create: jest.fn(async ({ data }) => { const r = { id: db.seq++, ...data }; db[name].push(r); return r; }),
      findUnique: jest.fn(async ({ where }) => db[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null),
      findFirst: jest.fn(async ({ where }) => db[name].find((r) => match(r, where)) || null),
      findMany: jest.fn(async ({ where } = {}) => db[name].filter((r) => match(r, where)).map((r) => ({ ...r }))),
      count: jest.fn(async ({ where } = {}) => db[name].filter((r) => match(r, where)).length),
      update: jest.fn(async ({ where, data }) => { const r = db[name].find((x) => match(x, where)); Object.assign(r, data); return r; }),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = db[name].filter((r) => match(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      }),
      delete: jest.fn(async ({ where }) => {
        const rows = db[name].filter((r) => match(r, where));
        guardFk(name, rows);
        db[name] = db[name].filter((r) => !rows.includes(r));
        return rows[0];
      }),
      deleteMany: jest.fn(async ({ where } = {}) => {
        const rows = db[name].filter((r) => match(r, where));
        guardFk(name, rows);
        db[name] = db[name].filter((r) => !rows.includes(r));
        return { count: rows.length };
      })
    };
  }

  beforeAll(() => {
    TABLES.forEach((t) => { saved[t] = mockPrisma[t]; });
  });
  afterAll(() => {
    TABLES.forEach((t) => { mockPrisma[t] = saved[t]; });
  });

  beforeEach(() => {
    db = {};
    TABLES.forEach((t) => { db[t] = []; mockPrisma[t] = table(t); });
    db.seq = 1000;
    mockPrisma.$transaction = jest.fn(async (fn) => fn(mockPrisma));
    process.env.JWT_SECRET = 'privacy_test_secret';
    jest.resetModules();
    app = require('../src/app');
    hashPassword = require('../src/routes/auth').hashPassword;
    db.user.push(
      { id: 1, username: 'alice', email: 'a@x.io', consentAt: null, passwordHash: hashPassword('secret1') },
      { id: 2, username: 'bob', email: null, consentAt: null, passwordHash: hashPassword('secret2') }
    );
    db.gateway.push(
      { id: 'GW_A', userId: 1, name: 'A' }, { id: 'GW_A2', userId: 1, name: 'A2' }, { id: 'GW_B', userId: 2, name: 'B' }
    );
    for (const gw of ['GW_A', 'GW_A2', 'GW_B']) {
      db.device.push({ id: db.seq++, gatewayId: gw, deviceId: 'd1' });
      db.schedule.push({ id: db.seq++, gatewayId: gw });
      db.automationRule.push({ id: db.seq++, gatewayId: gw });
      db.eventLog.push({ id: db.seq++, gatewayId: gw });
      db.telemetryLog.push({ id: db.seq++, gatewayId: gw, deviceId: 'd1', value: 1 });
      db.alertRule.push({ id: db.seq++, gatewayId: gw });
      db.alert.push({ id: db.seq++, gatewayId: gw, type: 'threshold' });
    }
    db.gatewayMember.push(
      { id: db.seq++, gatewayId: 'GW_A', userId: 2, role: 'viewer' },   // bob on alice's gateway
      { id: db.seq++, gatewayId: 'GW_B', userId: 1, role: 'viewer' },   // alice on bob's gateway
      { id: db.seq++, gatewayId: 'GW_B', userId: 2, role: 'owner' }
    );
    db.alert.push({ id: db.seq++, userId: 1, type: 'login_failures' }, { id: db.seq++, userId: 2, type: 'login_failures' });
    db.auditLog.push(
      { id: db.seq++, userId: 1, username: 'alice', ip: '1.1.1.1', action: 'auth.login', result: 'success' },
      { id: db.seq++, userId: 2, username: 'bob', ip: '2.2.2.2', action: 'auth.login', result: 'success' }
    );
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  const login = (u, p) => request(app).post('/auth/login').send({ username: u, password: p });
  const cookies = (res) => [].concat(res.headers['set-cookie'] || []);
  async function session(u = 'alice', p = 'secret1') {
    const res = await login(u, p);
    const rc = cookies(res).find((c) => c.startsWith('refresh_token='));
    return { token: res.body.access_token, refresh: rc ? rc.split(';')[0] : null };
  }
  const del = (token, body) => {
    const r = request(app).delete('/api/v1/account').set('Authorization', `Bearer ${token}`);
    return body === undefined ? r : r.send(body);
  };

  test('wrong or missing password deletes nothing', async () => {
    const { token } = await session();
    for (const body of [undefined, {}, { password: '' }, { password: 'nope' }, { password: 123 }]) {
      const res = await del(token, body);
      expect([400, 403]).toContain(res.status);
    }
    expect(db.user.map((u) => u.id)).toEqual([1, 2]);
    expect(db.gateway).toHaveLength(3);
    expect(db.device).toHaveLength(3);
    expect(db.refreshToken).toHaveLength(1);
  });

  test('requires an access token', async () => {
    const res = await request(app).delete('/api/v1/account').send({ password: 'secret1' });
    expect(res.status).toBe(401);
    expect(db.user).toHaveLength(2);
  });

  test('success removes the user and everything they own without FK errors', async () => {
    const { token } = await session();
    const res = await del(token, { password: 'secret1' });
    expect(res.status).toBe(204);
    expect(db.user.map((u) => u.username)).toEqual(['bob']);
    expect(db.refreshToken.filter((t) => t.userId === 1)).toHaveLength(0);
    expect(db.gateway.map((g) => g.id)).toEqual(['GW_B']);
    for (const t of ['device', 'schedule', 'automationRule', 'eventLog', 'telemetryLog', 'alertRule']) {
      expect(db[t].every((r) => r.gatewayId === 'GW_B')).toBe(true);
      expect(db[t]).toHaveLength(1);
    }
    expect(db.alert.filter((a) => a.gatewayId && a.gatewayId !== 'GW_B')).toHaveLength(0);
    expect(db.alert.some((a) => a.userId === 1)).toBe(false);
  });

  test('memberships of the user and of others on the user\'s gateways are removed; other users untouched', async () => {
    const { token } = await session();
    await del(token, { password: 'secret1' });
    expect(db.gatewayMember.filter((m) => m.userId === 1 || m.gatewayId === 'GW_A')).toHaveLength(0);
    expect(db.gatewayMember.filter((m) => m.gatewayId === 'GW_B' && m.userId === 2)).toHaveLength(1);
    expect(db.alert.some((a) => a.userId === 2 && a.type === 'login_failures')).toBe(true);
    expect(db.alert.some((a) => a.gatewayId === 'GW_B')).toBe(true);
    expect(db.user.find((u) => u.id === 2).username).toBe('bob');
  });

  test('audit rows stay but lose id, username and ip; account.delete is written without them', async () => {
    const { token } = await session();
    await del(token, { password: 'secret1' });
    const successLogins = db.auditLog.filter((r) => r.action === 'auth.login' && r.result === 'success');
    expect(successLogins).toHaveLength(3); // seeded alice, seeded bob, alice's login in this test
    expect(db.auditLog.some((r) => r.userId === 1 || r.username === 'alice' || r.ip === '1.1.1.1')).toBe(false);
    const bobRow = db.auditLog.find((r) => r.userId === 2);
    expect(bobRow).toMatchObject({ username: 'bob', ip: '2.2.2.2' });
    const entry = db.auditLog.filter((r) => r.action === 'account.delete');
    expect(entry).toHaveLength(1);
    expect(entry[0]).toMatchObject({ result: 'success', userId: null, username: null, ip: null });
  });

  test('refresh cookie is cleared in the response', async () => {
    const { token } = await session();
    const res = await del(token, { password: 'secret1' });
    const rc = cookies(res).find((c) => c.startsWith('refresh_token='));
    expect(rc).toBeDefined();
    expect(rc).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
  });

  test('afterwards old refresh cookie, old access token on /auth/me and a new login all give 401', async () => {
    const { token, refresh } = await session();
    expect(refresh).toBeTruthy();
    expect((await del(token, { password: 'secret1' })).status).toBe(204);
    const r = await request(app).post('/auth/refresh').set('Cookie', refresh);
    expect(r.status).toBe(401);
    const me = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
    expect((await login('alice', 'secret1')).status).toBe(401);
    expect((await login('bob', 'secret2')).status).toBe(200);
  });

  test('an audit write failure does not break the deletion', async () => {
    const { token } = await session();
    mockPrisma.auditLog.create.mockRejectedValueOnce(new Error('audit down'));
    expect((await del(token, { password: 'secret1' })).status).toBe(204);
    expect(db.user.some((u) => u.id === 1)).toBe(false);
  });

  test('a database error answers 500', async () => {
    const { token } = await session();
    mockPrisma.user.delete.mockRejectedValueOnce(new Error('db'));
    const res = await del(token, { password: 'secret1' });
    expect(res.status).toBe(500);
  });
});
