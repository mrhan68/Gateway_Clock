jest.mock('../src/config/prisma', () => ({
  gateway: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    updateMany: jest.fn()
  },
  gatewayMember: {
    findMany: jest.fn()
  },
  alert: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn()
  },
  device: {
    findMany: jest.fn()
  }
}));

jest.mock('../src/mqtt/broker', () => ({
  isValidImei: jest.fn(() => true),
  publishScheduleConfig: jest.fn(),
  publishGatewayUnclaim: jest.fn()
}));

const prisma = require('../src/config/prisma');
const { getGateway, listGateways } = require('../src/controllers/gatewayController');
const { checkOfflineAlerts } = require('../src/services/alerts');

function makeRes() {
  const res = { body: undefined, statusCode: 200 };
  res.status = jest.fn((code) => { res.statusCode = code; return res; });
  res.json = jest.fn((data) => { res.body = data; return res; });
  return res;
}

describe('gateway offline status fallback by lastSeen', () => {
  const origEnv = process.env.ALERT_OFFLINE_MINUTES;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ALERT_OFFLINE_MINUTES;
    prisma.gatewayMember.findMany.mockResolvedValue([]);
    prisma.alert.findMany.mockResolvedValue([]);
    prisma.alert.findFirst.mockResolvedValue(null);
    prisma.alert.create.mockResolvedValue({ id: 1 });
    prisma.gateway.updateMany.mockResolvedValue({ count: 1 });
    prisma.device.findMany.mockResolvedValue([]);
  });

  afterAll(() => {
    if (origEnv === undefined) delete process.env.ALERT_OFFLINE_MINUTES;
    else process.env.ALERT_OFFLINE_MINUTES = origEnv;
  });

  test('fresh lastSeen (< 5 min) stays online in listGateways and getGateway', async () => {
    const fresh = new Date(Date.now() - 2 * 60 * 1000);
    const gw = { id: 'gw_fresh', status: 'online', lastSeen: fresh };
    prisma.gateway.findMany.mockResolvedValueOnce([gw]);
    prisma.gateway.findUnique.mockResolvedValueOnce({ ...gw, _count: { devices: 1 } });

    const listRes = makeRes();
    await listGateways({ user: { id: 1 } }, listRes, jest.fn());
    expect(listRes.body[0].status).toBe('online');

    const getRes = makeRes();
    await getGateway({ params: { gateway_id: 'gw_fresh' }, gatewayRole: 'owner' }, getRes, jest.fn());
    expect(getRes.body.status).toBe('online');
  });

  test('stale lastSeen (> 5 min) returns offline in listGateways and getGateway', async () => {
    const stale = new Date(Date.now() - 6 * 60 * 1000);
    const gw = { id: 'gw_stale', status: 'online', lastSeen: stale };
    const sharedGw = { id: 'gw_shared', status: 'online', lastSeen: stale };
    prisma.gateway.findMany
      .mockResolvedValueOnce([gw])
      .mockResolvedValueOnce([sharedGw]);
    prisma.gatewayMember.findMany.mockResolvedValueOnce([{ gatewayId: 'gw_shared' }]);
    prisma.gateway.findUnique.mockResolvedValueOnce({ ...gw, _count: { devices: 2 } });

    const listRes = makeRes();
    await listGateways({ user: { id: 1 } }, listRes, jest.fn());
    expect(listRes.body).toEqual([
      expect.objectContaining({ id: 'gw_stale', status: 'offline', role: 'owner' }),
      expect.objectContaining({ id: 'gw_shared', status: 'offline', role: 'viewer' })
    ]);

    const getRes = makeRes();
    await getGateway({ params: { gateway_id: 'gw_stale' }, gatewayRole: 'owner' }, getRes, jest.fn());
    expect(getRes.body.status).toBe('offline');
  });

  test('gateway without lastSeen keeps stored online status', async () => {
    const gw = { id: 'gw_new', status: 'online', lastSeen: null };
    prisma.gateway.findMany.mockResolvedValueOnce([gw]);
    prisma.gateway.findUnique.mockResolvedValueOnce({ ...gw, _count: { devices: 0 } });

    const listRes = makeRes();
    await listGateways({ user: { id: 1 } }, listRes, jest.fn());
    expect(listRes.body[0].status).toBe('online');

    const getRes = makeRes();
    await getGateway({ params: { gateway_id: 'gw_new' }, gatewayRole: 'owner' }, getRes, jest.fn());
    expect(getRes.body.status).toBe('online');
  });

  test('checkOfflineAlerts updates DB status to offline for stale online gateway', async () => {
    const now = new Date('2026-12-20T09:30:00Z');
    prisma.gateway.findMany.mockResolvedValueOnce([
      { id: 'gw_stale', userId: 1, name: 'Stale', status: 'online', lastSeen: new Date(now.getTime() - 6 * 60 * 1000) },
      { id: 'gw_fresh', userId: 1, name: 'Fresh', status: 'online', lastSeen: new Date(now.getTime() - 2 * 60 * 1000) }
    ]);

    await checkOfflineAlerts({ now });

    expect(prisma.gateway.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.gateway.updateMany).toHaveBeenCalledWith({
      where: { id: 'gw_stale', status: 'online' },
      data: { status: 'offline' }
    });
  });
});
