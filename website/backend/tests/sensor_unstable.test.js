/**
 * GOAL-079 (b, c) — sensor_unstable event -> one alert, closed 60 minutes after the last drop.
 */
jest.mock('mqtt', () => ({ connect: jest.fn() }));
const mockDb = { gateways: [], devices: [], alerts: [], seq: 1 };
jest.mock('../src/config/prisma', () => {
  const match = (row, where = {}) => Object.entries(where).every(([k, v]) => row[k] === v);
  const find = (name) => async ({ where } = {}) => mockDb[name].filter((r) => match(r, where)).map((r) => ({ ...r }));
  const first = (name) => async (q) => (await find(name)(q))[0] || null;
  return {
    gateway: { findMany: jest.fn(find('gateways')), updateMany: jest.fn(async () => ({ count: 1 })) },
    device: { findFirst: jest.fn(first('devices')), findMany: jest.fn(find('devices')) },
    eventLog: { create: jest.fn(async () => ({})) },
    alertRule: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({})) },
    alert: {
      findMany: jest.fn(find('alerts')),
      findFirst: jest.fn(first('alerts')),
      create: jest.fn(async ({ data }) => { const r = { id: mockDb.seq++, ...data }; mockDb.alerts.push(r); return r; }),
      update: jest.fn(async ({ where, data }) => Object.assign(mockDb.alerts.find((r) => match(r, where)), data)),
      updateMany: jest.fn(async ({ where, data }) => {
        const hit = mockDb.alerts.filter((r) => match(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      })
    }
  };
});

const alerts = require('../src/services/alerts');
const broker = require('../src/mqtt/broker');

const GW = 'gw_1';
const NOW = new Date('2026-12-26T10:00:00Z');
const min = (m) => new Date(NOW.getTime() + m * 60000);
const epoch = (d) => Math.floor(d.getTime() / 1000);
const event = (extra = {}) => ({ type: 'sensor_unstable', device_id: 's1', drops: 3, last_drop_age_s: 0, timestamp: epoch(NOW), ...extra });
const receive = (extra, now = NOW) => alerts.onSensorUnstable({ gatewayId: GW, event: event(extra), now });
const open = () => mockDb.alerts.filter((a) => a.type === 'sensor_unstable' && a.status === 'open');

beforeEach(() => {
  mockDb.alerts = [];
  mockDb.gateways = [{ id: GW, userId: 1, status: 'online', lastSeen: NOW }];
  mockDb.devices = [{ gatewayId: GW, deviceId: 's1', name: 'Phòng ngủ', deviceType: 'sensor', lastSeen: null }];
});

test('the events topic handler opens one alert naming the sensor; repeats add none', async () => {
  const payload = JSON.stringify(event({ timestamp: undefined }));
  await broker.handleEvents(GW, payload);
  await broker.handleEvents(GW, payload);
  expect(mockDb.alerts).toHaveLength(1);
  expect(mockDb.alerts[0]).toMatchObject({ type: 'sensor_unstable', deviceId: 's1', gatewayId: GW, status: 'open' });
  expect(mockDb.alerts[0].message).toBe("Cảm biến 'Phòng ngủ' (s1) mất tín hiệu hoặc báo lỗi nhiều lần liên tiếp");
});

test('closes 60 minutes after the last drop (not after the report), also with the gateway offline', async () => {
  await receive({ last_drop_age_s: 600 });
  mockDb.gateways = [];
  await alerts.checkOfflineAlerts({ now: min(49) });
  expect(open()).toHaveLength(1);
  await alerts.checkOfflineAlerts({ now: min(50) });
  expect(open()).toHaveLength(0);
  expect(mockDb.alerts[0].closedAt).toEqual(min(50));
});

test('a further drop restarts the 60 minutes; a late copy does not move it back', async () => {
  await receive({});
  await receive({ timestamp: epoch(min(30)) }, min(30));
  await receive({}, min(31));
  await alerts.checkOfflineAlerts({ now: min(89) });
  expect(open()).toHaveLength(1);
  await alerts.checkOfflineAlerts({ now: min(90) });
  expect(open()).toHaveLength(0);
});

test('telemetry does not close it, deleting the sensor does', async () => {
  await receive({});
  await alerts.onTelemetry({ gatewayId: GW, deviceId: 's1', metric: 'temperature', value: 20, now: min(1) });
  expect(open()).toHaveLength(1);
  await alerts.onDeviceDeleted(GW, 's1');
  expect(open()).toHaveLength(0);
});

test.each([
  ['too old by age', { last_drop_age_s: 3600 }],
  ['too old by sending time', { timestamp: epoch(min(-60)) }],
  ['unknown sensor', { device_id: 'nope' }],
  ['no device_id', { device_id: undefined }],
  ['no age', { last_drop_age_s: undefined }],
  ['negative age', { last_drop_age_s: -1 }],
  ['text age', { last_drop_age_s: '5' }]
])('%s opens nothing', async (_name, extra) => {
  await receive(extra);
  expect(mockDb.alerts).toHaveLength(0);
});
