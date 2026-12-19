/**
 * GOAL-056 / GOAL-057 — threshold alerts, offline alerts, alert-rules + alerts API.
 * Uses a small in-memory fake of the Prisma models the alert code touches.
 */
const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn();
mockMqttClient.end = jest.fn();
jest.mock('mqtt', () => ({ connect: jest.fn(() => mockMqttClient) }));

jest.mock('../src/config/prisma', () => {
  const match = (row, where = {}) => Object.entries(where).every(([k, v]) => v === undefined || row[k] === v);
  const table = (idField = 'id') => {
    const t = { rows: [], seq: 1 };
    t.findMany = jest.fn(async ({ where } = {}) => t.rows.filter((r) => match(r, where)).map((r) => ({ ...r })));
    t.findFirst = jest.fn(async ({ where } = {}) => {
      const r = t.rows.find((x) => match(x, where));
      return r ? { ...r } : null;
    });
    t.findUnique = jest.fn(async ({ where }) => {
      const r = t.rows.find((x) => match(x, where));
      return r ? { ...r } : null;
    });
    t.create = jest.fn(async ({ data }) => {
      const r = { ...data };
      if (idField === 'id' && r.id === undefined) r.id = t.seq++;
      if (r.createdAt === undefined) r.createdAt = new Date();
      t.rows.push(r);
      return { ...r };
    });
    t.update = jest.fn(async ({ where, data }) => {
      const r = t.rows.find((x) => match(x, where));
      Object.assign(r, data);
      return { ...r };
    });
    t.updateMany = jest.fn(async ({ where, data }) => {
      const hit = t.rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    });
    t.delete = jest.fn(async ({ where }) => {
      const i = t.rows.findIndex((x) => match(x, where));
      return t.rows.splice(i, 1)[0];
    });
    t.deleteMany = jest.fn(async () => ({ count: 0 }));
    t.count = jest.fn(async ({ where } = {}) => t.rows.filter((r) => match(r, where)).length);
    return t;
  };
  return {
    gateway: table(), device: table(), alertRule: table(), alert: table(), gatewayMember: table(),
    auditLog: table(), user: table(), $connect: jest.fn(), $disconnect: jest.fn()
  };
});

const SECRET = 'alerts_test_secret';
process.env.JWT_SECRET = SECRET;
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const prisma = require('../src/config/prisma');
const app = require('../src/app');
const alerts = require('../src/services/alerts');

const OWNER = { id: 10, username: 'alice' };
const tokenFor = (u) => jwt.sign(u, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' });
const AUTH = { Authorization: `Bearer ${tokenFor(OWNER)}` };
const GW = 'gw_alice_01';
const T0 = new Date('2026-12-19T10:00:00Z');
const at = (s) => new Date(T0.getTime() + s * 1000);

function reset() {
  for (const t of Object.values(prisma)) if (t && t.rows) { t.rows.length = 0; t.seq = 1; }
  prisma.gateway.rows.push({ id: GW, userId: OWNER.id, name: 'GW', status: 'online', lastSeen: T0 });
  delete process.env.ALERT_OFFLINE_MINUTES;
}
beforeEach(reset);
afterAll(() => alerts.stopAlertMonitor());

const rule = (extra = {}) => ({
  device_id: 'sensor_1', metric: 'temperature', condition: 'gt', threshold: 30, hysteresis: 2, close_delay_s: 60, ...extra
});
const mkRule = async (extra) => {
  const res = await request(app).post(`/api/v1/gateways/${GW}/alert-rules`).set(AUTH).send(rule(extra));
  expect(res.status).toBe(201);
  return res.body;
};
const feed = (value, s, metric = 'temperature', deviceId = 'sensor_1') =>
  alerts.onTelemetry({ gatewayId: GW, deviceId, metric, value, now: at(s) });
const list = async (q = '') => (await request(app).get(`/api/v1/gateways/${GW}/alerts${q}`).set(AUTH)).body;

describe('alert-rules CRUD', () => {
  test('POST 201 with defaults, PUT 200, GET lists, DELETE 204', async () => {
    const created = await mkRule();
    expect(created).toMatchObject({ device_id: 'sensor_1', metric: 'temperature', condition: 'gt', threshold: 30,
      hysteresis: 2, close_delay_s: 60, severity: 'warning', enabled: true });
    expect(created.id).toBeDefined();
    const defaults = await request(app).post(`/api/v1/gateways/${GW}/alert-rules`).set(AUTH)
      .send({ device_id: 'd2', metric: 'humidity', condition: 'lt', threshold: 20 });
    expect(defaults.status).toBe(201);
    expect(defaults.body).toMatchObject({ hysteresis: 0.5, close_delay_s: 60, severity: 'warning', enabled: true });

    const put = await request(app).put(`/api/v1/gateways/${GW}/alert-rules/${created.id}`).set(AUTH)
      .send(rule({ threshold: 35, severity: 'critical' }));
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ id: created.id, threshold: 35, severity: 'critical' });

    const got = await request(app).get(`/api/v1/gateways/${GW}/alert-rules`).set(AUTH);
    expect(got.status).toBe(200);
    expect(got.body).toHaveLength(2);

    const del = await request(app).delete(`/api/v1/gateways/${GW}/alert-rules/${created.id}`).set(AUTH);
    expect(del.status).toBe(204);
    expect((await request(app).delete(`/api/v1/gateways/${GW}/alert-rules/${created.id}`).set(AUTH)).status).toBe(404);
  });

  test.each([
    ['metric', { metric: 'pressure' }], ['condition', { condition: 'eq' }], ['threshold string', { threshold: '30' }],
    ['negative hysteresis', { hysteresis: -1 }], ['close delay too big', { close_delay_s: 86401 }],
    ['severity', { severity: 'fatal' }], ['enabled', { enabled: 'yes' }], ['device_id empty', { device_id: '' }],
    ['device_id long', { device_id: 'x'.repeat(33) }]
  ])('invalid %s -> 400', async (_n, extra) => {
    const res = await request(app).post(`/api/v1/gateways/${GW}/alert-rules`).set(AUTH).send(rule(extra));
    expect(res.status).toBe(400);
    expect(prisma.alertRule.rows).toHaveLength(0);
  });

  test('PUT with invalid value -> 400', async () => {
    const r = await mkRule();
    const res = await request(app).put(`/api/v1/gateways/${GW}/alert-rules/${r.id}`).set(AUTH).send(rule({ metric: 'x' }));
    expect(res.status).toBe(400);
  });

  test('another user gets 404; no token 401', async () => {
    const other = { Authorization: `Bearer ${tokenFor({ id: 20, username: 'bob' })}` };
    expect((await request(app).get(`/api/v1/gateways/${GW}/alert-rules`).set(other)).status).toBe(404);
    expect((await request(app).get(`/api/v1/gateways/${GW}/alert-rules`)).status).toBe(401);
  });

  test('viewer: GET allowed, writes 403 FORBIDDEN', async () => {
    const r = await mkRule();
    // exercise the guard through an isolated router whose owner check sets role 'viewer'
    const express = require('express');
    let viewerRoutes;
    jest.isolateModules(() => {
      jest.doMock('../src/middleware/gatewayOwner', () => ({
        requireGatewayOwner: (req, res, next) => { req.gatewayRole = 'viewer'; next(); }
      }));
      viewerRoutes = require('../src/routes/alerts');
    });
    const a = express();
    a.use(express.json());
    a.use('/g/:gateway_id', viewerRoutes.gatewayRouter);
    a.use((err, req, res, next) => res.status(err.status || 500).json({ error: { code: err.code } }));
    expect((await request(a).get(`/g/${GW}/alert-rules`)).status).toBe(200);
    expect((await request(a).get(`/g/${GW}/alerts`)).status).toBe(200);
    for (const [m, p] of [['post', 'alert-rules'], ['put', `alert-rules/${r.id}`], ['delete', `alert-rules/${r.id}`]]) {
      const res = await request(a)[m](`/g/${GW}/${p}`).send(rule());
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });
});

describe('threshold alerts', () => {
  test('gt: one crossing opens exactly one alert, further readings add none', async () => {
    await mkRule();
    await feed(25, 0);
    expect(await list()).toHaveLength(0);
    await feed(31, 1);
    await feed(33, 2);
    await feed(40, 3);
    const open = await list('?status=open');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ type: 'threshold', severity: 'warning', status: 'open', gateway_id: GW,
      device_id: 'sensor_1', value: 31, closed_at: null });
    expect(open[0].opened_at).toBe(at(1).toISOString());
  });

  test('lt: crossing opens once and closes after normal for delay', async () => {
    await mkRule({ condition: 'lt', threshold: 10, hysteresis: 1, close_delay_s: 0 });
    await feed(9, 0);
    await feed(8, 1);
    expect(await list('?status=open')).toHaveLength(1);
    await feed(10.5, 2); // inside hysteresis band (needs > 11): stays open
    expect(await list('?status=open')).toHaveLength(1);
    await feed(11.5, 3);
    expect(await list('?status=open')).toHaveLength(0);
    expect(await list('?status=closed')).toHaveLength(1);
  });

  test('hysteresis band does not close; close delay required; renewed crossing restarts delay', async () => {
    await mkRule(); // gt 30, hyst 2 -> normal below 28, delay 60 s
    await feed(31, 0);
    await feed(29, 10);   // in band
    await feed(29, 200);
    expect(await list('?status=open')).toHaveLength(1);
    await feed(27, 300);  // normal starts
    await feed(27, 330);  // 30 s < 60 s
    expect(await list('?status=open')).toHaveLength(1);
    await feed(31, 340);  // crossing again: restart, still one alert
    expect(await list('?status=open')).toHaveLength(1);
    await feed(27, 350);
    await feed(27, 400);  // only 50 s since restart
    expect(await list('?status=open')).toHaveLength(1);
    await feed(27, 411);  // 61 s
    expect(await list('?status=open')).toHaveLength(0);
    const closed = await list('?status=closed');
    expect(closed).toHaveLength(1);
    expect(closed[0].closed_at).toBe(at(411).toISOString());
  });

  test('a later crossing after closing opens a new alert', async () => {
    await mkRule({ close_delay_s: 0 });
    await feed(31, 0);
    await feed(20, 1);
    await feed(32, 2);
    expect(await list()).toHaveLength(2);
    expect(await list('?status=open')).toHaveLength(1);
    const all = await list();
    expect(new Date(all[0].opened_at) >= new Date(all[1].opened_at)).toBe(true);
  });

  test('disabled rule raises nothing; other device/metric ignored', async () => {
    await mkRule({ enabled: false });
    await feed(99, 0);
    await alerts.onTelemetry({ gatewayId: GW, deviceId: 'other', metric: 'temperature', value: 99, now: at(1) });
    await feed(99, 2, 'humidity');
    expect(prisma.alert.rows).toHaveLength(0);
    await mkRule();
    await feed(99, 3, 'humidity');
    await alerts.onTelemetry({ gatewayId: GW, deviceId: 'other', metric: 'temperature', value: 99, now: at(4) });
    expect(prisma.alert.rows).toHaveLength(0);
  });

  test('state lives in the database, so a restart (fresh service state) continues the alert', async () => {
    await mkRule();
    await feed(31, 0);
    await feed(27, 10);
    // the service keeps no state in memory: a "restart" is just the next call
    await alerts.onTelemetry({ gatewayId: GW, deviceId: 'sensor_1', metric: 'temperature', value: 27, now: at(75) });
    expect(prisma.alert.rows[0].status).toBe('closed');
    expect(prisma.alert.rows).toHaveLength(1);
  });

  test('GET /api/v1/alerts lists alerts of own gateways and own login_failures, not others', async () => {
    await mkRule();
    await feed(31, 0);
    prisma.gateway.rows.push({ id: 'gw_bob', userId: 20, name: 'B', status: 'online', lastSeen: T0 });
    prisma.alert.rows.push(
      { id: 90, type: 'gateway_offline', severity: 'warning', status: 'open', gatewayId: 'gw_bob', message: 'x', openedAt: T0 },
      { id: 91, type: 'login_failures', severity: 'warning', status: 'open', userId: OWNER.id, gatewayId: null, message: 'f', openedAt: at(5) },
      { id: 92, type: 'login_failures', severity: 'warning', status: 'open', userId: 20, gatewayId: null, message: 'f', openedAt: at(5) }
    );
    const res = await request(app).get('/api/v1/alerts').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.map((a) => a.type).sort()).toEqual(['login_failures', 'threshold']);
    expect((await request(app).get('/api/v1/alerts?status=closed').set(AUTH)).body).toHaveLength(0);
    expect((await request(app).get('/api/v1/alerts?status=bogus').set(AUTH)).status).toBe(400);
  });
});

describe('offline alerts', () => {
  const addSensor = (id, lastSeen, gatewayId = GW, deviceType = 'sensor') =>
    prisma.device.rows.push({ id: prisma.device.rows.length + 1, deviceId: id, gatewayId, deviceType, lastSeen });
  const types = () => prisma.alert.rows.filter((a) => a.status === 'open').map((a) => `${a.type}:${a.deviceId || ''}`).sort();

  test('stale sensor opens one sensor_offline alert; repeated checks add none; telemetry closes', async () => {
    addSensor('s_old', at(-600));
    addSensor('s_new', at(-60));
    await alerts.checkOfflineAlerts({ now: T0 });
    await alerts.checkOfflineAlerts({ now: T0 });
    expect(types()).toEqual(['sensor_offline:s_old']);
    const api = await list('?status=open');
    expect(api).toHaveLength(1);
    expect(api[0]).toMatchObject({ type: 'sensor_offline', device_id: 's_old' });
    await alerts.onTelemetry({ gatewayId: GW, deviceId: 's_old', metric: 'temperature', value: 20, now: at(10) });
    expect(types()).toEqual([]);
  });

  test('limit follows ALERT_OFFLINE_MINUTES and defaults to 5', async () => {
    addSensor('s1', at(-240));
    await alerts.checkOfflineAlerts({ now: T0 });
    expect(types()).toEqual([]);
    process.env.ALERT_OFFLINE_MINUTES = '3';
    await alerts.checkOfflineAlerts({ now: T0 });
    expect(types()).toEqual(['sensor_offline:s1']);
  });

  test('stale gateway opens one gateway_offline alert and no sensor alerts while it is down', async () => {
    prisma.gateway.rows[0].lastSeen = at(-900);
    addSensor('s_old', at(-900));
    await alerts.checkOfflineAlerts({ now: T0 });
    await alerts.checkOfflineAlerts({ now: T0 });
    expect(types()).toEqual(['gateway_offline:']);
    await alerts.onTelemetry({ gatewayId: GW, deviceId: 's_old', metric: 'temperature', value: 20, now: at(5) });
    expect(types()).toEqual([]);
  });

  test('gateway status offline in DB opens an alert; LWT offline opens at once, online closes', async () => {
    prisma.gateway.rows[0].status = 'offline';
    await alerts.checkOfflineAlerts({ now: T0 });
    expect(types()).toEqual(['gateway_offline:']);
    await alerts.onGatewayStatus(GW, 'online');
    expect(types()).toEqual([]);
    await alerts.onGatewayStatus(GW, 'offline');
    await alerts.onGatewayStatus(GW, 'offline');
    expect(types()).toEqual(['gateway_offline:']);
    await alerts.onGatewayStatus(GW, 'online');
    expect(types()).toEqual([]);
    expect(prisma.alert.rows).toHaveLength(2); // one per outage, never duplicates
  });

  test('unclaimed gateways, actuators and never-seen sensors raise nothing', async () => {
    prisma.gateway.rows.push({ id: 'gw_free', userId: null, name: 'F', status: 'offline', lastSeen: at(-9000) });
    addSensor('s_free', at(-9000), 'gw_free');
    addSensor('act', at(-9000), GW, 'actuator');
    addSensor('never', null);
    await alerts.checkOfflineAlerts({ now: T0 });
    await alerts.onGatewayStatus('gw_free', 'offline');
    await alerts.onGatewayStatus('gw_unknown', 'offline');
    expect(prisma.alert.rows).toHaveLength(0);
  });

  test('monitor starts and stops without leaking a timer', () => {
    jest.useFakeTimers();
    alerts.startAlertMonitor();
    alerts.startAlertMonitor();
    expect(jest.getTimerCount()).toBe(1);
    alerts.stopAlertMonitor();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
});
