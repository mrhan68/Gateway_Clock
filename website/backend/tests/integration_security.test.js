/**
 * Integration security positive/negative pairs (C4-J2, VD-17, VD-19).
 * Uses real Express app, real authenticate middleware, and in-memory Prisma + mocked MQTT.
 * No real secrets, IMEIs, or hardware endpoints.
 */
jest.mock('mqtt', () => {
  const { EventEmitter } = require('events');
  return {
    connect: jest.fn().mockImplementation(() => {
      const c = new EventEmitter();
      c.connected = true;
      c.subscribe = jest.fn();
      c.publish = jest.fn((_t, _m, opts, cb) => {
        if (typeof opts === 'function') opts(null);
        else if (cb) cb(null);
      });
      c.end = jest.fn();
      return c;
    })
  };
});

const TABLES = [
  'user', 'refreshToken', 'gateway', 'gatewayMember', 'device',
  'schedule', 'automationRule', 'eventLog', 'telemetryLog',
  'alertRule', 'alert', 'auditLog'
];

const db = {};
const writes = [];
let seq = 1;

function match(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof Date) return row[k] instanceof Date && row[k].getTime() === v.getTime();
    if (v && typeof v === 'object') {
      if ('in' in v) return v.in.includes(row[k]);
      if ('gte' in v) return row[k] >= v.gte;
      if ('lt' in v) return row[k] != null && row[k] < v.lt;
      return true;
    }
    return row[k] === v;
  });
}

function makeTable(name) {
  return {
    create: jest.fn(async ({ data }) => {
      if (name !== 'auditLog') writes.push(`${name}.create`);
      const row = { id: seq++, createdAt: new Date(), revokedAt: null, ...data };
      db[name].push(row);
      return row;
    }),
    createMany: jest.fn(async ({ data }) => {
      writes.push(`${name}.createMany`);
      data.forEach((d) => db[name].push({ id: seq++, ...d }));
      return { count: data.length };
    }),
    findUnique: jest.fn(async ({ where }) =>
      db[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null),
    findFirst: jest.fn(async ({ where } = {}) =>
      db[name].find((r) => match(r, where)) || null),
    findMany: jest.fn(async ({ where } = {}) =>
      db[name].filter((r) => match(r, where)).map((r) => {
        if (name === 'gatewayMember') {
          return { ...r, user: db.user.find((u) => u.id === r.userId) };
        }
        return { ...r };
      })),
    count: jest.fn(async ({ where } = {}) => db[name].filter((r) => match(r, where)).length),
    update: jest.fn(async ({ where, data }) => {
      writes.push(`${name}.update`);
      const row = db[name].find((r) => match(r, where));
      Object.assign(row, data);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      writes.push(`${name}.updateMany`);
      const rows = db[name].filter((r) => match(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
    delete: jest.fn(async ({ where }) => {
      writes.push(`${name}.delete`);
      const idx = db[name].findIndex((r) => match(r, where));
      const [removed] = db[name].splice(idx, 1);
      return removed;
    }),
    deleteMany: jest.fn(async ({ where } = {}) => {
      writes.push(`${name}.deleteMany`);
      const keep = db[name].filter((r) => !match(r, where));
      const count = db[name].length - keep.length;
      db[name] = keep;
      return { count };
    })
  };
}

const mockPrisma = {
  $connect: jest.fn().mockResolvedValue(),
  $disconnect: jest.fn().mockResolvedValue(),
  $transaction: jest.fn(async (fn) => fn(mockPrisma))
};
TABLES.forEach((t) => { mockPrisma[t] = makeTable(t); });

jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const request = require('supertest');
const jwt = require('jsonwebtoken');

const SECRET = 'integration_security_test_secret'; // gitleaks:allow (test-only fixture)
const ORIGIN = 'https://mrhan68.github.io';
const ISS = 'smartclock-backend';
const AUD = 'smartclock-web';
const GW = 'gw_int_01';

let app;
let hashPassword;

const signToken = (user, opts = {}) =>
  jwt.sign({ id: user.id, username: user.username }, SECRET, {
    algorithm: 'HS256',
    issuer: ISS,
    audience: AUD,
    expiresIn: '15m',
    ...opts
  });

const cookieOf = (res, name) =>
  [].concat(res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));
const cookieVal = (c) => c.split(';')[0].split('=')[1];
const nowS = () => Math.floor(Date.now() / 1000);
const rec = (over = {}) => ({ device_id: 'sensor_temp_01', value: 22.5, timestamp: nowS() - 60, ...over });

beforeEach(() => {
  jest.resetModules();
  TABLES.forEach((t) => { db[t] = []; });
  writes.length = 0;
  seq = 100;

  process.env.JWT_SECRET = SECRET;
  process.env.ALLOWED_ORIGIN = ORIGIN;
  delete process.env.JWT_ISSUER;
  delete process.env.JWT_AUDIENCE;
  delete process.env.REQUIRE_AUTH;
  process.env.NODE_ENV = 'test';

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  app = require('../src/app');
  hashPassword = require('../src/routes/auth').hashPassword;

  db.user.push(
    { id: 1, username: 'alice', email: null, consentAt: null, passwordHash: hashPassword('alice_pw_1') },
    { id: 2, username: 'bob', email: null, consentAt: null, passwordHash: hashPassword('bob_pw_2') },
    { id: 3, username: 'carol', email: null, consentAt: null, passwordHash: hashPassword('carol_pw_3') }
  );
  db.gateway.push({ id: GW, userId: 1, name: 'Lab Gateway', status: 'online', createdAt: new Date() });
  db.gatewayMember.push({ id: 50, gatewayId: GW, userId: 2, role: 'viewer' });
  db.device.push({ id: 60, deviceId: 'fan_01', gatewayId: GW, deviceType: 'actuator', protocol: 'mqtt', name: 'Fan' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('C4-J2 / VD-17: JWT verification pairs', () => {
  const callApi = (token) => {
    const r = request(app).get('/api/v1/gateways');
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  test('valid HS256 token with iss+aud returns 200', async () => {
    const t = signToken(db.user[0]);
    expect((await callApi(t)).status).toBe(200);
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${t}`)).status).toBe(200);
  });

  test('missing Authorization header returns 401', async () => {
    expect((await callApi(null)).status).toBe(401);
  });

  test('expired HS256 token returns 401', async () => {
    const t = signToken(db.user[0], { expiresIn: '-10s' });
    expect((await callApi(t)).status).toBe(401);
  });

  test('wrong iss returns 401', async () => {
    const t = signToken(db.user[0], { issuer: 'wrong-issuer' });
    expect((await callApi(t)).status).toBe(401);
  });

  test('wrong aud returns 401', async () => {
    const t = signToken(db.user[0], { audience: 'wrong-audience' });
    expect((await callApi(t)).status).toBe(401);
  });

  test('alg=none unsigned token returns 401', async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      id: 1, username: 'alice', iss: ISS, aud: AUD, exp: nowS() + 600
    })}.`;
    expect((await callApi(forged)).status).toBe(401);
  });

  test('wrong signing secret returns 401', async () => {
    const t = jwt.sign({ id: 1, username: 'alice' }, 'other_secret', {
      algorithm: 'HS256', issuer: ISS, audience: AUD, expiresIn: '15m'
    });
    expect((await callApi(t)).status).toBe(401);
  });
});

describe('C4-J2 / VD-17: CORS / Origin refresh pairs', () => {
  async function loginAlice() {
    const res = await request(app).post('/auth/login').send({ username: 'alice', password: 'alice_pw_1' });
    expect(res.status).toBe(200);
    return cookieVal(cookieOf(res, 'refresh_token'));
  }

  test('foreign Origin on /auth/refresh returns 403 and keeps token active', async () => {
    const rt = await loginAlice();
    const bad = await request(app)
      .post('/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', `refresh_token=${rt}`);
    expect(bad.status).toBe(403);
    expect(db.refreshToken[0].revokedAt).toBeNull();
  });

  test('allowed Origin with valid refresh cookie returns 200 and rotates token', async () => {
    const rt = await loginAlice();
    const ok = await request(app)
      .post('/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', `refresh_token=${rt}`);
    expect(ok.status).toBe(200);
    expect(ok.body.access_token).toBeTruthy();
    expect(cookieVal(cookieOf(ok, 'refresh_token'))).not.toBe(rt);
  });

  test('allowed Origin without cookie returns 401', async () => {
    const res = await request(app).post('/auth/refresh').set('Origin', ORIGIN);
    expect(res.status).toBe(401);
  });
});

describe('C4-J2 / VD-17: RBAC pairs (owner vs viewer vs outsider)', () => {
  const base = `/api/v1/gateways/${GW}`;
  const ruleBody = {
    sensor_device_id: 'sensor_temp_01',
    condition_type: 'gt',
    threshold: 30,
    metric: 'temperature',
    target_device_id: 'fan_01',
    action_command: 'ON'
  };

  test('owner can write gateway (200) and create rule (201)', async () => {
    const t = signToken(db.user[0]);
    const put = await request(app).put(base).set('Authorization', `Bearer ${t}`).send({ name: 'Renamed' });
    expect(put.status).toBe(200);
    const post = await request(app).post(`${base}/rules`).set('Authorization', `Bearer ${t}`).send(ruleBody);
    expect(post.status).toBe(201);
  });

  test('viewer can read (200) but cannot write (403, zero DB writes)', async () => {
    const t = signToken(db.user[1]);
    expect((await request(app).get(base).set('Authorization', `Bearer ${t}`)).status).toBe(200);
    writes.length = 0;
    const put = await request(app).put(base).set('Authorization', `Bearer ${t}`).send({ name: 'Hack' });
    const post = await request(app).post(`${base}/rules`).set('Authorization', `Bearer ${t}`).send(ruleBody);
    const bf = await request(app).post(`${base}/telemetry/backfill`).set('Authorization', `Bearer ${t}`).send({ records: [rec()] });
    expect(put.status).toBe(403);
    expect(post.status).toBe(403);
    expect(bf.status).toBe(403);
    expect(writes).toEqual([]);
  });

  test('outsider gets 404 on both read and write (zero DB writes)', async () => {
    const t = signToken(db.user[2]);
    writes.length = 0;
    expect((await request(app).get(base).set('Authorization', `Bearer ${t}`)).status).toBe(404);
    expect((await request(app).put(base).set('Authorization', `Bearer ${t}`).send({ name: 'Hack' })).status).toBe(404);
    expect(writes).toEqual([]);
  });
});

describe('C4-J2 / VD-17: Backfill validation pairs', () => {
  const url = `/api/v1/gateways/${GW}/telemetry/backfill`;
  const post = (body) => request(app).post(url).set('Authorization', `Bearer ${signToken(db.user[0])}`).send(body);

  test('valid batch of 20 records returns 200 and stores all', async () => {
    const t = nowS() - 1000;
    const records = Array.from({ length: 20 }, (_, i) => rec({ timestamp: t + i }));
    const res = await post({ records });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, total_received: 20, inserted_count: 20, deduplicated_count: 0 });
    expect(db.telemetryLog).toHaveLength(20);
  });

  test('oversize batch (> maxBatch 100) returns 413 PAYLOAD_TOO_LARGE, not 500', async () => {
    const t = nowS() - 1000;
    const records = Array.from({ length: 101 }, (_, i) => rec({ timestamp: t + i }));
    const res = await post({ records });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(db.telemetryLog).toHaveLength(0);
  });

  test('batch containing null returns 400 VALIDATION_ERROR, not 500', async () => {
    const res = await post({ records: [rec(), null] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(db.telemetryLog).toHaveLength(0);
  });

  test('out-of-range values return 400 VALIDATION_ERROR, not 500', async () => {
    for (const bad of [{ value: 999 }, { value: -41 }, { value: 101, unit: '%' }]) {
      const res = await post({ records: [rec(bad)] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(db.telemetryLog).toHaveLength(0);
  });

  test('malformed body (null / empty object) returns 400, not 500', async () => {
    const r1 = await post({});
    expect(r1.status).toBe(400);
    const r2 = await request(app).post(url).set('Authorization', `Bearer ${signToken(db.user[0])}`).set('Content-Type', 'application/json').send('null');
    expect(r2.status).toBe(400);
  });
});

describe('C4-J2 / VD-17: Account deletion pairs', () => {
  async function loginAlice() {
    const res = await request(app).post('/auth/login').send({ username: 'alice', password: 'alice_pw_1' });
    return {
      token: res.body.access_token,
      refreshCookie: cookieOf(res, 'refresh_token').split(';')[0]
    };
  }

  test('wrong password returns 403 and preserves account + gateway', async () => {
    const { token } = await loginAlice();
    const res = await request(app)
      .delete('/api/v1/account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'wrong_password' });
    expect(res.status).toBe(403);
    expect(db.user.some((u) => u.id === 1)).toBe(true);
    expect(db.gateway.some((g) => g.id === GW)).toBe(true);
  });

  test('correct password returns 204 and invalidates old token + refresh cookie', async () => {
    const { token, refreshCookie } = await loginAlice();
    const res = await request(app)
      .delete('/api/v1/account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'alice_pw_1' });
    expect(res.status).toBe(204);
    expect(db.user.some((u) => u.id === 1)).toBe(false);
    expect(db.gateway.some((g) => g.id === GW)).toBe(false);
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await request(app).post('/auth/refresh').set('Cookie', refreshCookie)).status).toBe(401);
  });
});
