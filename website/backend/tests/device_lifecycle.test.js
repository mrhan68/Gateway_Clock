/**
 * Device list status, and what deleting a device must also clean up
 * (rules kept by the gateway, open alerts).
 */
jest.mock('../src/config/prisma', () => ({
  gateway: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  device: { findMany: jest.fn(), delete: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  automationRule: { count: jest.fn(), deleteMany: jest.fn() },
  alertRule: { deleteMany: jest.fn() },
  alert: { findMany: jest.fn(), updateMany: jest.fn(), create: jest.fn() }
}));
jest.mock('../src/mqtt/broker', () => ({
  publishScheduleConfig: jest.fn().mockResolvedValue(true),
  publishDevicesConfig: jest.fn().mockResolvedValue(true)
}));
jest.mock('../src/mqtt/relay', () => ({ sendCommand: jest.fn() }));

const prisma = require('../src/config/prisma');
const broker = require('../src/mqtt/broker');
const { listDevices, deleteDevice } = require('../src/controllers/deviceController');
const { checkOfflineAlerts } = require('../src/services/alerts');

const GW = 'gw_1';
const ago = (min) => new Date(Date.now() - min * 60 * 1000);
const makeRes = () => {
  const res = {};
  res.status = jest.fn((c) => { res.statusCode = c; return res; });
  res.json = jest.fn((b) => { res.body = b; return res; });
  res.send = jest.fn(() => res);
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.ALERT_OFFLINE_MINUTES;
  prisma.alert.updateMany.mockResolvedValue({ count: 0 });
  prisma.automationRule.count.mockResolvedValue(0);
});

describe('device list status', () => {
  const list = async (gateway, devices) => {
    prisma.gateway.findUnique.mockResolvedValue({ id: GW, ...gateway });
    prisma.device.findMany.mockResolvedValue(devices);
    const res = makeRes();
    const next = jest.fn();
    await listDevices({ params: { gateway_id: GW } }, res, next);
    expect(next).not.toHaveBeenCalled();
    return Object.fromEntries(res.body.map((d) => [d.device_id, d.status]));
  };
  const rows = [
    { deviceId: 'live', deviceType: 'sensor', status: 'online', lastSeen: ago(1) },
    { deviceId: 'silent', deviceType: 'sensor', status: 'online', lastSeen: ago(6) },
    { deviceId: 'never', deviceType: 'sensor', status: 'unknown', lastSeen: null },
    { deviceId: 'relay_1', deviceType: 'actuator', status: 'online', lastSeen: ago(5000) }
  ];

  test('a silent sensor is offline, an unchanged relay is not', async () => {
    expect(await list({ status: 'online', lastSeen: ago(0) }, rows))
      .toEqual({ live: 'online', silent: 'offline', never: 'unknown', relay_1: 'online' });
  });

  test('nothing is online behind an offline or silent gateway', async () => {
    for (const gw of [{ status: 'offline', lastSeen: ago(0) }, { status: 'online', lastSeen: ago(6) }]) {
      expect(new Set(Object.values(await list(gw, rows)))).toEqual(new Set(['offline']));
    }
  });
});

describe('deleting a device', () => {
  const del = async (deviceId) => {
    const res = makeRes();
    const next = jest.fn();
    await deleteDevice({ params: { gateway_id: GW, device_id: deviceId } }, res, next);
    return { res, next };
  };

  test('a relay used by rules: the gateway is told the new rule list', async () => {
    prisma.automationRule.count.mockResolvedValue(2);
    prisma.device.delete.mockResolvedValue({ deviceId: 'relay_1', protocol: 'mqtt' });
    expect((await del('relay_1')).res.statusCode).toBe(204);
    expect(prisma.automationRule.deleteMany).toHaveBeenCalledTimes(1);
    expect(broker.publishScheduleConfig).toHaveBeenCalledTimes(1);
    expect(broker.publishScheduleConfig.mock.calls[0][0]).toBe(GW);
    expect(broker.publishDevicesConfig).not.toHaveBeenCalled();
  });

  test('a relay goes with its alias row and the rules stored under either id', async () => {
    prisma.automationRule.count.mockResolvedValue(1);
    prisma.device.delete.mockResolvedValue({ deviceId: 'relay_1', protocol: 'mqtt' });
    await del('relay_1');
    const [{ where }] = prisma.automationRule.deleteMany.mock.calls[0];
    expect(where.OR[1].targetDeviceId.in.sort()).toEqual(['fan_01', 'relay_1']);
    expect(prisma.device.deleteMany.mock.calls[0][0].where.deviceId.in.sort()).toEqual(['fan_01', 'relay_1']);
  });

  test('a sensor deletes no other device row', async () => {
    prisma.device.delete.mockResolvedValue({ deviceId: 's1', protocol: 'ble' });
    await del('s1');
    expect(prisma.device.deleteMany).not.toHaveBeenCalled();
  });

  test('a relay without rules publishes nothing', async () => {
    prisma.device.delete.mockResolvedValue({ deviceId: 'relay_2', protocol: 'mqtt' });
    await del('relay_2');
    expect(broker.publishScheduleConfig).not.toHaveBeenCalled();
  });

  test('its alert rules go first, then its open alerts are closed; a failure there does not fail the delete', async () => {
    prisma.device.delete.mockResolvedValue({ deviceId: 's1', protocol: 'ble' });
    await del('s1');
    expect(prisma.alert.updateMany).toHaveBeenCalledWith({
      where: { gatewayId: GW, deviceId: 's1', status: 'open' },
      data: { status: 'closed', closedAt: expect.any(Date) }
    });
    expect(prisma.alertRule.deleteMany).toHaveBeenCalledWith({ where: { gatewayId: GW, deviceId: 's1' } });
    expect(prisma.alertRule.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.alert.updateMany.mock.invocationCallOrder[0]);
    prisma.alert.updateMany.mockRejectedValueOnce(new Error('db down'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { res, next } = await del('s1');
    quiet.mockRestore();
    expect(res.statusCode).toBe(204);
    expect(next).not.toHaveBeenCalled();
  });

  test('an unknown device touches no rule and no alert', async () => {
    prisma.automationRule.count.mockResolvedValue(1);
    prisma.device.delete.mockRejectedValue(Object.assign(new Error('x'), { code: 'P2025' }));
    const { next } = await del('ghost');
    expect(next.mock.calls[0][0].code).toBe('DEVICE_NOT_FOUND');
    expect(prisma.automationRule.deleteMany).not.toHaveBeenCalled();
    expect(prisma.alert.updateMany).not.toHaveBeenCalled();
  });
});

describe('periodic check', () => {
  const open = (deviceId, type = 'sensor_offline') => ({ type, gatewayId: GW, deviceId, status: 'open' });

  test('closes sensor_offline alerts of removed sensors only', async () => {
    prisma.gateway.findMany.mockResolvedValue([{ id: GW, userId: 1, status: 'online', lastSeen: new Date() }]);
    prisma.alert.findMany.mockResolvedValue([open('removed'), open('kept'), open('removed', 'threshold')]);
    prisma.device.findMany.mockResolvedValue([{ gatewayId: GW, deviceId: 'kept', deviceType: 'sensor', lastSeen: ago(60) }]);
    await checkOfflineAlerts({});
    expect(prisma.alert.updateMany.mock.calls.map(([a]) => a.where)).toEqual([
      { type: 'sensor_offline', gatewayId: GW, deviceId: 'removed', status: 'open' }
    ]);
    expect(prisma.alert.create).not.toHaveBeenCalled();
  });

  test('closes nothing when the device list could not be read', async () => {
    prisma.gateway.findMany.mockResolvedValue([{ id: GW, userId: 1, status: 'online', lastSeen: new Date() }]);
    prisma.alert.findMany.mockResolvedValue([open('kept')]);
    prisma.device.findMany.mockRejectedValue(new Error('db down'));
    await expect(checkOfflineAlerts({})).rejects.toThrow('db down');
    expect(prisma.alert.updateMany).not.toHaveBeenCalled();
  });
});
