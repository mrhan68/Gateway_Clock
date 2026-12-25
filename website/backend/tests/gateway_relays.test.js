/**
 * FSD BE-20 — the four built-in relays are always in the device list:
 * after an announce, a claim, a factory reset and a relay delete.
 */
const mockRows = new Map(); // "gateway/device" -> row, behaves like the unique key of the Device table
const mockGateways = new Map();
const mockKey = (gatewayId, deviceId) => `${gatewayId}/${deviceId}`;
const mockDeleteWhere = async ({ where }) => {
  const ids = where.deviceId && where.deviceId.in;
  for (const [k, r] of mockRows) {
    if (r.gatewayId === where.gatewayId && (!ids || ids.includes(r.deviceId))) mockRows.delete(k);
  }
};
const mockNoop = () => ({ deleteMany: jest.fn(async () => ({ count: 0 })), create: jest.fn(), count: jest.fn(async () => 0) });

jest.mock('../src/config/prisma', () => {
  const prisma = {
    gateway: {
      findUnique: jest.fn(async ({ where }) =>
        [...mockGateways.values()].find((g) => g.id === where.id || (where.imei && g.imei === where.imei)) || null),
      findFirst: jest.fn(async ({ where }) => mockGateways.get(where.OR[0].id) || null),
      create: jest.fn(async ({ data }) => { mockGateways.set(data.id, { ...data }); return data; }),
      update: jest.fn(async ({ where, data }) => Object.assign(mockGateways.get(where.id), data))
    },
    device: {
      createMany: jest.fn(async ({ data, skipDuplicates }) => {
        for (const row of data) {
          const k = mockKey(row.gatewayId, row.deviceId);
          if (mockRows.has(k)) {
            if (!skipDuplicates) throw new Error('unique constraint');
          } else mockRows.set(k, row);
        }
      }),
      deleteMany: jest.fn(mockDeleteWhere),
      delete: jest.fn(async ({ where: { gatewayId_deviceId: w } }) => {
        const k = mockKey(w.gatewayId, w.deviceId);
        const row = mockRows.get(k);
        if (!row) throw Object.assign(new Error('not found'), { code: 'P2025' });
        mockRows.delete(k);
        return row;
      })
    },
    automationRule: mockNoop(), schedule: mockNoop(), gatewayMember: mockNoop(), eventLog: mockNoop(),
    alertRule: mockNoop(), alert: { updateMany: jest.fn(async () => ({ count: 0 })) }
  };
  prisma.$transaction = async (fn) => fn(prisma);
  return prisma;
});

const prisma = require('../src/config/prisma');
const broker = require('../src/mqtt/broker');
const { claimGateway } = require('../src/controllers/gatewayController');
const { deleteDevice } = require('../src/controllers/deviceController');

const GW = 'gw_1';
const IMEI = '869868925433880';
const RELAYS = ['relay_1', 'relay_2', 'relay_3', 'relay_4'];
const ids = () => [...mockRows.values()].filter((r) => r.gatewayId === GW).map((r) => r.deviceId).sort();
const announce = () => broker.handleGatewayAnnounce(GW, JSON.stringify({ gateway_id: GW, imei: IMEI, claim_pin: 'ABC123' }));
const addRow = (deviceId, extra) => mockRows.set(mockKey(GW, deviceId), { gatewayId: GW, deviceId, ...extra });
const makeRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() });

beforeEach(() => {
  mockRows.clear();
  mockGateways.clear();
  for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('a new gateway gets its four relays, with an unknown state', async () => {
  await announce();
  expect(ids()).toEqual(RELAYS);
  for (const r of mockRows.values()) {
    expect(r).toMatchObject({ deviceType: 'actuator', protocol: 'mqtt', name: expect.stringMatching(/^Relay \d/) });
    expect(r.lastValue).toBeUndefined();
  }
});

test('announcing again keeps the names users gave and adds only what is missing', async () => {
  mockGateways.set(GW, { id: GW, imei: IMEI, userId: 1 });
  addRow('relay_1', { name: 'Quạt phòng ngủ', lastValue: 1 });
  addRow('s1', { deviceType: 'sensor' });
  await announce();
  await announce();
  expect(ids()).toEqual([...RELAYS, 's1']);
  expect(mockRows.get(mockKey(GW, 'relay_1'))).toMatchObject({ name: 'Quạt phòng ngủ', lastValue: 1 });
});

test('a factory reset removes the sensors but leaves four fresh relays', async () => {
  mockGateways.set(GW, { id: GW, imei: IMEI, userId: 1 });
  addRow('relay_1', { name: 'Quạt phòng ngủ', lastValue: 1 });
  addRow('fan_01', {});
  addRow('s1', { deviceType: 'sensor' });
  await broker.handleGatewayFactoryReset(GW, '{}');
  expect(ids()).toEqual(RELAYS);
  expect(mockRows.get(mockKey(GW, 'relay_1')).name).toBe('Relay 1 (Quạt)');
  expect(mockGateways.get(GW).userId).toBeNull();
});

test('a claimed gateway has its relays, and only a successful claim adds them', async () => {
  mockGateways.set(GW, { id: GW, imei: IMEI, userId: null, claimCode: 'ABC123', claimExpiresAt: new Date(Date.now() + 1e6) });
  const claim = async (claim_pin) => {
    const res = makeRes();
    await claimGateway({ body: { imei: IMEI, claim_pin }, user: { id: 7 } }, res, (e) => { throw e; });
    return res.status.mock.calls[0][0];
  };
  expect(await claim('WRONG1')).toBe(403);
  expect(ids()).toEqual([]);
  expect(await claim('ABC123')).toBe(200);
  expect(ids()).toEqual(RELAYS);
});

test('a deleted relay comes back, a deleted sensor does not', async () => {
  for (const id of [...RELAYS, 's1']) addRow(id, { protocol: 'mqtt' });
  const del = (device_id) => deleteDevice({ params: { gateway_id: GW, device_id } }, makeRes(), (e) => { throw e; });
  await del('relay_3');
  await del('s1');
  expect(ids()).toEqual(RELAYS);
});

test('a database error there does not undo the factory reset', async () => {
  mockGateways.set(GW, { id: GW, imei: IMEI, userId: 1 });
  prisma.device.createMany.mockRejectedValueOnce(new Error('db down'));
  await broker.handleGatewayFactoryReset(GW, '{}');
  expect(mockGateways.get(GW)).toMatchObject({ userId: null, status: 'unclaimed' });
  await announce();
  expect(ids()).toEqual(RELAYS);
});
