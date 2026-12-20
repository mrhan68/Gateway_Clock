/**
 * VD-29: Backend cursor pagination (recordedAt, id) & server-side bucket aggregation (1h/1d).
 * In-memory fake Prisma matching Prisma.sql/Prisma.join contract via requireActual.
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

const mockDb = { telemetryLog: [], devices: [] };

function matchValue(actual, cond) {
  if (cond instanceof Date) return actual instanceof Date && actual.getTime() === cond.getTime();
  if (cond && typeof cond === 'object') {
    if ('lt' in cond) {
      return actual instanceof Date && cond.lt instanceof Date
        ? actual.getTime() < cond.lt.getTime()
        : actual < cond.lt;
    }
    if ('gte' in cond) {
      return actual instanceof Date && cond.gte instanceof Date
        ? actual.getTime() >= cond.gte.getTime()
        : actual >= cond.gte;
    }
    if ('lte' in cond) {
      return actual instanceof Date && cond.lte instanceof Date
        ? actual.getTime() <= cond.lte.getTime()
        : actual <= cond.lte;
    }
    return true;
  }
  return actual === cond;
}

function mockMatch(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'AND') return v.every((clause) => mockMatch(row, clause));
    if (k === 'OR') return v.some((clause) => mockMatch(row, clause));
    return matchValue(row[k], v);
  });
}

function sortRows(rows, orderBy) {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const [[field, dir]] = Object.entries(spec);
      const av = a[field] instanceof Date ? a[field].getTime() : a[field];
      const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
      if (av !== bv) return dir === 'desc' ? bv - av : av - bv;
    }
    return 0;
  });
}

const mockQueryRaw = jest.fn();
const mockFindMany = jest.fn(async ({ where, orderBy, skip = 0, take } = {}) => {
  const filtered = sortRows(mockDb.telemetryLog.filter((r) => mockMatch(r, where)), orderBy);
  return filtered.slice(skip, take !== undefined ? skip + take : undefined);
});

const mockPrisma = {
  telemetryLog: { findMany: mockFindMany },
  gateway: {
    findUnique: jest.fn(async () => ({ id: 'gw1', userId: 10 }))
  },
  gatewayMember: { findFirst: jest.fn(async () => null) },
  auditLog: { create: jest.fn(async () => ({})) },
  device: {
    findFirst: jest.fn(async ({ where }) =>
      mockDb.devices.find((d) => d.gatewayId === where.gatewayId && d.deviceId === where.deviceId) || null
    )
  },
  $queryRaw: mockQueryRaw,
  $connect: jest.fn(),
  $disconnect: jest.fn()
};

jest.mock('@prisma/client', () => ({
  Prisma: jest.requireActual('@prisma/client').Prisma,
  PrismaClient: jest.fn(() => mockPrisma)
}));

const SECRET = 'telemetry_cursor_agg_secret';
process.env.JWT_SECRET = SECRET;
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const app = require('../src/app');

const token = jwt.sign({ id: 10, username: 'alice' }, SECRET, {
  expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web'
});

const BASE = '/api/v1/gateways/gw1/devices/dht22_01/telemetry';
const auth = (req) => req.set('Authorization', `Bearer ${token}`);

beforeEach(() => {
  mockFindMany.mockClear();
  mockQueryRaw.mockReset();
  mockDb.devices = [{ id: 1, gatewayId: 'gw1', deviceId: 'dht22_01' }];
  // Include two rows sharing the exact same recordedAt to test (recordedAt, id) tie-breaker
  mockDb.telemetryLog = [
    { id: 101, gatewayId: 'gw1', deviceId: 'dht22_01', value: 24.0, unit: '°C', recordedAt: new Date('2026-12-20T08:00:00.000Z') },
    { id: 102, gatewayId: 'gw1', deviceId: 'dht22_01', value: 24.5, unit: '°C', recordedAt: new Date('2026-12-20T08:30:00.000Z') },
    { id: 103, gatewayId: 'gw1', deviceId: 'dht22_01', value: 25.0, unit: '°C', recordedAt: new Date('2026-12-20T09:00:00.000Z') },
    { id: 104, gatewayId: 'gw1', deviceId: 'dht22_01', value: 60.0, unit: '%',  recordedAt: new Date('2026-12-20T09:00:00.000Z') },
    { id: 105, gatewayId: 'gw1', deviceId: 'dht22_01', value: 26.0, unit: '°C', recordedAt: new Date('2026-12-20T10:00:00.000Z') }
  ];
});

describe('VD-29 cursor pagination', () => {
  test('walks all pages without duplicates or gaps (tie-breaking on id)', async () => {
    const seen = [];
    let cursor = '';
    let pageCount = 0;

    while (true) {
      const res = await auth(request(app).get(`${BASE}?cursor=${encodeURIComponent(cursor)}&limit=2`));
      expect(res.statusCode).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body).toHaveProperty('nextCursor');
      seen.push(...res.body.data.map((r) => r.id));
      pageCount++;
      if (res.body.nextCursor === null) break;
      expect(typeof res.body.nextCursor).toBe('string');
      cursor = res.body.nextCursor;
      expect(pageCount).toBeLessThan(10);
    }

    // Expected order: (10:00, 105), (09:00, 104), (09:00, 103), (08:30, 102), (08:00, 101)
    expect(seen).toEqual([105, 104, 103, 102, 101]);
    expect(pageCount).toBe(3);

    // First call must request take: limit + 1 and orderBy (recordedAt desc, id desc)
    expect(mockFindMany.mock.calls[0][0].take).toBe(3);
    expect(mockFindMany.mock.calls[0][0].orderBy).toEqual([
      { recordedAt: 'desc' },
      { id: 'desc' }
    ]);
  });

  test.each([
    'not-valid-cursor!!!',
    Buffer.from('not json').toString('base64url'),
    Buffer.from(JSON.stringify({ t: 'invalid-date', id: 1 })).toString('base64url'),
    Buffer.from(JSON.stringify({ t: '2026-12-20T09:00:00.000Z', id: -5 })).toString('base64url'),
    Buffer.from(JSON.stringify({ t: '2026-12-20T09:00:00.000Z', id: 'abc' })).toString('base64url'),
    Buffer.from(JSON.stringify({ t: '2026-12-20T09:00:00.000Z' })).toString('base64url')
  ])('rejects malformed cursor %s with 400 INVALID_CURSOR', async (badCursor) => {
    const res = await auth(request(app).get(`${BASE}?cursor=${encodeURIComponent(badCursor)}`));
    expect(res.statusCode).toBe(400);
    expect(res.body.error?.code).toBe('INVALID_CURSOR');
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test('remains backward compatible when cursor is omitted (returns array with offset/limit)', async () => {
    const res = await auth(request(app).get(`${BASE}?offset=1&limit=2`));
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.map((r) => r.id)).toEqual([104, 103]);
  });

  test('rejects limit > 200 with 400', async () => {
    const res = await auth(request(app).get(`${BASE}?cursor=&limit=201`));
    expect(res.statusCode).toBe(400);
  });
});

describe('VD-29 server-side aggregation', () => {
  test('bucket=1h returns normalized numeric fields and handles BigInt count & null metrics', async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        bucket: new Date('2026-12-20T08:00:00.000Z'),
        avgTemp: '24.25',
        minTemp: 24.0,
        maxTemp: 24.5,
        avgHumidity: null,
        minHumidity: null,
        maxHumidity: null,
        count: 2n
      },
      {
        bucket: new Date('2026-12-20T09:00:00.000Z'),
        avgTemp: 25.0,
        minTemp: 25.0,
        maxTemp: 25.0,
        avgHumidity: 60.0,
        minHumidity: 60.0,
        maxHumidity: 60.0,
        count: 2n
      }
    ]);

    const res = await auth(request(app).get(`${BASE}?bucket=1h&from=2026-12-20T08:00:00.000Z&to=2026-12-20T10:00:00.000Z`));
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      bucket: '1h',
      data: [
        {
          bucket: '2026-12-20T08:00:00.000Z',
          avgTemp: 24.25,
          minTemp: 24,
          maxTemp: 24.5,
          avgHumidity: null,
          minHumidity: null,
          maxHumidity: null,
          count: 2
        },
        {
          bucket: '2026-12-20T09:00:00.000Z',
          avgTemp: 25,
          minTemp: 25,
          maxTemp: 25,
          avgHumidity: 60,
          minHumidity: 60,
          maxHumidity: 60,
          count: 2
        }
      ]
    });

    // Verify parameterized query uses date_trunc('hour', ...) and binds values safely
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...exprs] = mockQueryRaw.mock.calls[0];
    const sqlObj = jest.requireActual('@prisma/client').Prisma.sql(strings, ...exprs);
    expect(sqlObj.sql).toContain("date_trunc('hour', \"recordedAt\")");
    expect(sqlObj.sql).toContain('"TelemetryLog"');
    expect(sqlObj.sql).not.toContain('gw1');
    expect(sqlObj.sql).not.toContain('dht22_01');
    expect(sqlObj.values).toEqual(expect.arrayContaining(['gw1', 'dht22_01']));
  });

  test('bucket=1d uses date_trunc day', async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        bucket: new Date('2026-12-20T00:00:00.000Z'),
        avgTemp: 24.875,
        minTemp: 24.0,
        maxTemp: 26.0,
        avgHumidity: 60.0,
        minHumidity: 60.0,
        maxHumidity: 60.0,
        count: 5n
      }
    ]);

    const res = await auth(request(app).get(`${BASE}?bucket=1d`));
    expect(res.statusCode).toBe(200);
    expect(res.body.bucket).toBe('1d');
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].count).toBe(5);
    const [strings, ...exprs] = mockQueryRaw.mock.calls[0];
    const sqlObj = jest.requireActual('@prisma/client').Prisma.sql(strings, ...exprs);
    expect(sqlObj.sql).toContain("date_trunc('day', \"recordedAt\")");
  });

  test('bucket=5m returns 400 INVALID_BUCKET', async () => {
    const res = await auth(request(app).get(`${BASE}?bucket=5m`));
    expect(res.statusCode).toBe(400);
    expect(res.body.error?.code).toBe('INVALID_BUCKET');
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });
});
