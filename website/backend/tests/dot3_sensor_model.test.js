/**
 * Dot 3 backend — sensor model:
 *   GOAL-011 no auto-created sensors, GOAL-012 discovered list in RAM (TTL/cap/owner),
 *   GOAL-013 retained config/devices, GOAL-008 rule metric.
 */
const { EventEmitter } = require('events');
const jwt = require('jsonwebtoken');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn((topic, msg, opts, cb) => {
  if (typeof opts === 'function') opts(null);
  else if (cb) cb(null);
});
mockMqttClient.end = jest.fn();
jest.mock('mqtt', () => ({ connect: jest.fn(() => mockMqttClient) }));

const model = () => ({
  findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(),
  create: jest.fn(), update: jest.fn(), updateMany: jest.fn(),
  delete: jest.fn(), deleteMany: jest.fn(), count: jest.fn()
});
const mockPrisma = {
  gateway: model(), device: model(), schedule: model(), automationRule: model(),
  eventLog: model(), telemetryLog: model(), gatewayMember: model(),
  $connect: jest.fn(), $disconnect: jest.fn(),
  $transaction: jest.fn(async (fn) => fn(mockPrisma))
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const SECRET = 'dot3_test_secret';
process.env.JWT_SECRET = SECRET;
delete process.env.REQUIRE_AUTH;

const request = require('supertest');
const app = require('../src/app');
const broker = require('../src/mqtt/broker');

const OWNER = { id: 10, username: 'alice' };
const OTHER = { id: 20, username: 'bob' };
const auth = (u = OWNER) => ({ Authorization: `Bearer ${jwt.sign(u, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' })}` });
const GW = 'gw_a';
const GW2 = 'gw_b';
const GATEWAY_ROW = { id: GW, userId: OWNER.id, status: 'online', timezone: 'ICT-7' };
const MAC = (n) => `AA:BB:CC:DD:${String(Math.floor(n / 256)).padStart(2, '0')}:${(n % 256).toString(16).toUpperCase().padStart(2, '0')}`;
const flush = () => new Promise((r) => setImmediate(r));
const published = (topic) => mockMqttClient.publish.mock.calls.filter((c) => c[0] === topic);

function resetMocks() {
  jest.clearAllMocks();
  for (const m of Object.values(mockPrisma)) {
    if (m && typeof m === 'object') {
      for (const fn of Object.values(m)) if (jest.isMockFunction(fn)) fn.mockReset();
    }
  }
  mockPrisma.$transaction.mockImplementation(async (fn) => fn(mockPrisma));
  mockPrisma.gateway.findUnique.mockResolvedValue(GATEWAY_ROW);
  for (const k of ['device', 'schedule', 'automationRule', 'eventLog', 'telemetryLog']) {
    mockPrisma[k].findMany.mockResolvedValue([]);
    mockPrisma[k].count.mockResolvedValue(0);
  }
  mockPrisma.device.findFirst.mockResolvedValue(null);
  mockPrisma.telemetryLog.findFirst.mockResolvedValue(null);
  mockMqttClient.connected = true;
}

describe('Dot 3 sensor model', () => {
  beforeAll(async () => {
    await broker.startBroker();
    mockMqttClient.emit('connect');
  });
  afterAll(async () => { await broker.stopBroker(); });
  beforeEach(resetMocks);

  describe('GOAL-011 no auto-created sensors', () => {
    test('single telemetry from an unknown device_id creates no Device but is logged', async () => {
      await broker.handleTelemetry(GW, JSON.stringify({ device_id: 'ghost_01', temperature: 25, humidity: 60 }));
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
      expect(mockPrisma.device.update).not.toHaveBeenCalled();
      expect(mockPrisma.telemetryLog.create).toHaveBeenCalledTimes(2);
    });

    test('single telemetry from a known device still updates it', async () => {
      mockPrisma.device.findFirst.mockResolvedValue({ id: 5, deviceId: 'sensor_temp_01' });
      await broker.handleTelemetry(GW, JSON.stringify({ device_id: 'sensor_temp_01', temperature: 21.5 }));
      expect(mockPrisma.device.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 5 }, data: expect.objectContaining({ status: 'online', lastValue: 21.5 })
      }));
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
    });

    test('batch telemetry from an unknown device_id creates no Device', async () => {
      await broker.handleTelemetryBatch(GW, JSON.stringify([
        { device_id: 'ghost_02', temperature: 20, ts: (Math.floor(Date.now() / 1000) - 86400) },
        { device_id: 'ghost_03', humidity: 55, ts: (Math.floor(Date.now() / 1000) - 86400) + 1 }
      ]));
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
      expect(mockPrisma.device.update).not.toHaveBeenCalled();
      expect(mockPrisma.telemetryLog.create).toHaveBeenCalledTimes(2);
    });

    test('batch telemetry from a known device updates it', async () => {
      mockPrisma.device.findFirst.mockResolvedValue({ id: 7, deviceId: 'sensor_temp_01', lastSeen: null });
      await broker.handleTelemetryBatch(GW, JSON.stringify([{ device_id: 'sensor_temp_01', temperature: 22, ts: (Math.floor(Date.now() / 1000) - 86400) }]));
      expect(mockPrisma.device.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
    });

    test('creating a rule creates no sensor Device (actuator target may be ensured)', async () => {
      mockPrisma.automationRule.create.mockResolvedValue({ id: 1, metric: 'temperature' });
      const res = await request(app).post(`/api/v1/gateways/${GW}/rules`).set(auth())
        .send({ sensor_device_id: 'sensor_temp_01', condition_type: 'gt', threshold: 30, metric: 'temperature', target_device_id: 'fan_01', action_command: 'ON' });
      expect(res.statusCode).toBe(201);
      const created = mockPrisma.device.create.mock.calls.map((c) => c[0].data);
      expect(created.every((d) => d.deviceType === 'actuator')).toBe(true);
      expect(created.some((d) => d.deviceId === 'sensor_temp_01')).toBe(false);
    });

    test('rules/sync never creates sensor Devices', async () => {
      await broker.handleRulesSyncFromGateway(GW, JSON.stringify({ rules: [
        { sensor_device_id: 'sensor_new_9', condition_type: 'gt', threshold: 30, target_device_id: 'relay_1', action_command: 'ON', metric: 'temperature' }
      ] }));
      expect(mockPrisma.device.create).not.toHaveBeenCalled();
    });
  });

  describe('GOAL-012 discovered list', () => {
    let nowSpy;
    let t;
    beforeEach(() => {
      t = 1_800_000_000_000;
      nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => t);
      // clear any leftover state by expiring everything
    });
    afterEach(() => { nowSpy.mockRestore(); });

    const obj = (mac, extra = {}) => ({ mac_address: mac, name: 'ATC_1', rssi: -60, temperature: 23.4, humidity: 51.2, format: 'bthome', ...extra });

    test('subscribes to gateway/+/ble/discovered at QoS 1', () => {
      mockMqttClient.subscribe.mockClear();
      mockMqttClient.emit('connect');
      expect(mockMqttClient.subscribe).toHaveBeenCalledWith('gateway/+/ble/discovered', { qos: 1 });
    });

    test('stores a valid advertisement and returns the contract fields', async () => {
      expect(broker.handleBleDiscovered('gw_store', obj('aa:bb:cc:dd:ee:01'))).toBe(true);
      const list = await broker.getDiscoveredDevices('gw_store');
      expect(list).toHaveLength(1);
      expect(list[0]).toEqual({
        mac_address: 'AA:BB:CC:DD:EE:01', name: 'ATC_1', rssi: -60,
        temperature: 23.4, humidity: 51.2, last_seen: new Date(t).toISOString()
      });
    });

    test('accepts a JSON string payload and omitted humidity', async () => {
      broker.handleBleDiscovered('gw_str', JSON.stringify(obj('AA:BB:CC:DD:EE:02', { humidity: undefined })));
      const list = await broker.getDiscoveredDevices('gw_str');
      expect(list[0].humidity).toBeNull();
    });

    test('same MAC updates in place', async () => {
      broker.handleBleDiscovered('gw_upd', obj('AA:BB:CC:DD:EE:03', { temperature: 20 }));
      t += 1000;
      broker.handleBleDiscovered('gw_upd', obj('AA:BB:CC:DD:EE:03', { temperature: 25 }));
      const list = await broker.getDiscoveredDevices('gw_upd');
      expect(list).toHaveLength(1);
      expect(list[0].temperature).toBe(25);
    });

    test.each([
      ['missing mac', { name: 'x' }],
      ['short mac', obj('AA:BB:CC')],
      ['non-hex mac', obj('ZZ:BB:CC:DD:EE:FF')],
      ['no separators', obj('AABBCCDDEEFF')],
      ['numeric mac', obj(123)],
      ['null payload', null],
      ['array payload', [obj('AA:BB:CC:DD:EE:04')]],
      ['bad json string', '{not json']
    ])('malformed input is rejected (%s)', async (_n, payload) => {
      expect(broker.handleBleDiscovered('gw_bad', payload)).toBe(false);
      expect(await broker.getDiscoveredDevices('gw_bad')).toEqual([]);
    });

    test('entries older than 10 minutes are dropped (mocked clock)', async () => {
      broker.handleBleDiscovered('gw_ttl', obj('AA:BB:CC:DD:EE:05'));
      t += 9 * 60 * 1000 + 59 * 1000;
      expect(await broker.getDiscoveredDevices('gw_ttl')).toHaveLength(1);
      t += 2 * 1000;
      expect(await broker.getDiscoveredDevices('gw_ttl')).toHaveLength(0);
    });

    test('a refreshed advertisement restarts the TTL', async () => {
      broker.handleBleDiscovered('gw_ttl2', obj('AA:BB:CC:DD:EE:06'));
      t += 8 * 60 * 1000;
      broker.handleBleDiscovered('gw_ttl2', obj('AA:BB:CC:DD:EE:06'));
      t += 8 * 60 * 1000;
      expect(await broker.getDiscoveredDevices('gw_ttl2')).toHaveLength(1);
    });

    test('caps at 32 per gateway, evicting the oldest', async () => {
      for (let i = 0; i < 40; i++) {
        broker.handleBleDiscovered('gw_cap', obj(MAC(i)));
        t += 10;
      }
      const list = await broker.getDiscoveredDevices('gw_cap');
      expect(list).toHaveLength(32);
      const macs = list.map((e) => e.mac_address);
      expect(macs).not.toContain(MAC(0));
      expect(macs).not.toContain(MAC(7));
      expect(macs).toContain(MAC(8));
      expect(macs).toContain(MAC(39));
    });

    test('gateways are isolated, the cap is per gateway', async () => {
      for (let i = 0; i < 32; i++) broker.handleBleDiscovered('gw_iso1', obj(MAC(i)));
      broker.handleBleDiscovered('gw_iso2', obj(MAC(100)));
      expect(await broker.getDiscoveredDevices('gw_iso1')).toHaveLength(32);
      const l2 = await broker.getDiscoveredDevices('gw_iso2');
      expect(l2.map((e) => e.mac_address)).toEqual([MAC(100)]);
    });

    test('MACs already registered for that gateway are excluded (case-insensitive), others not', async () => {
      broker.handleBleDiscovered('gw_reg', obj('AA:BB:CC:DD:EE:10'));
      broker.handleBleDiscovered('gw_reg', obj('AA:BB:CC:DD:EE:11'));
      mockPrisma.device.findMany.mockResolvedValue([{ macAddress: 'aa:bb:cc:dd:ee:10' }, { macAddress: null }]);
      const list = await broker.getDiscoveredDevices('gw_reg');
      expect(list.map((e) => e.mac_address)).toEqual(['AA:BB:CC:DD:EE:11']);
      expect(mockPrisma.device.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { gatewayId: 'gw_reg', protocol: 'ble' }
      }));
    });

    test('MQTT message on gateway/<id>/ble/discovered feeds the store', async () => {
      mockMqttClient.emit('message', 'gateway/gw_mqtt/ble/discovered', Buffer.from(JSON.stringify(obj('AA:BB:CC:DD:EE:20'))));
      await flush();
      expect(await broker.getDiscoveredDevices('gw_mqtt')).toHaveLength(1);
    });

    describe('REST endpoint', () => {
      const url = `/api/v1/gateways/${GW}/devices/discovered`;
      test('owner gets 200 with the array', async () => {
        broker.handleBleDiscovered(GW, obj('AA:BB:CC:DD:EE:30'));
        const res = await request(app).get(url).set(auth());
        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body[0]).toMatchObject({ mac_address: 'AA:BB:CC:DD:EE:30', name: 'ATC_1', rssi: -60 });
      });
      test('empty list is []', async () => {
        const res = await request(app).get(`/api/v1/gateways/${GW2}/devices/discovered`).set(auth());
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual([]);
      });
      test('another user gets 404 and no data', async () => {
        broker.handleBleDiscovered(GW, obj('AA:BB:CC:DD:EE:31'));
        const res = await request(app).get(url).set(auth(OTHER));
        expect(res.statusCode).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain('AA:BB:CC:DD:EE:31');
      });
      test('no token gets 401', async () => {
        const res = await request(app).get(url);
        expect(res.statusCode).toBe(401);
      });
    });
  });

  describe('GOAL-013 retained config/devices', () => {
    const bleRows = [
      { id: 1, deviceId: 'sensor_a', macAddress: 'AA:BB:CC:DD:EE:01', protocol: 'ble' },
      { id: 2, deviceId: 'sensor_b', macAddress: null, protocol: 'ble' }
    ];

    test('publishDevicesConfig: retained QoS 1, payload devices + updated_at', async () => {
      mockPrisma.device.findMany.mockResolvedValue(bleRows);
      expect(await broker.publishDevicesConfig(GW)).toBe(true);
      const [topic, payload, opts] = mockMqttClient.publish.mock.calls[0];
      expect(topic).toBe(`gateway/${GW}/config/devices`);
      expect(opts).toEqual({ qos: 1, retain: true });
      const body = JSON.parse(payload);
      expect(body.devices).toEqual([
        { device_id: 'sensor_a', mac_address: 'AA:BB:CC:DD:EE:01' },
        { device_id: 'sensor_b', mac_address: '' }
      ]);
      expect(body.updated_at).toEqual(expect.any(Number));
      expect(mockPrisma.device.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { gatewayId: GW, protocol: 'ble' } }));
    });

    test('an empty list is published as an explicit empty array', async () => {
      await broker.publishDevicesConfig(GW);
      expect(JSON.parse(mockMqttClient.publish.mock.calls[0][1]).devices).toEqual([]);
    });

    test('returns false when MQTT is down', async () => {
      mockMqttClient.connected = false;
      expect(await broker.publishDevicesConfig(GW)).toBe(false);
      expect(mockMqttClient.publish).not.toHaveBeenCalled();
    });

    test('full config republish also publishes config/devices and keeps ble_sensors', async () => {
      mockPrisma.device.findMany.mockResolvedValue(bleRows);
      await broker.publishScheduleConfig(GW);
      const sched = published(`gateway/${GW}/config/schedule`);
      expect(sched).toHaveLength(1);
      expect(JSON.parse(sched[0][1]).ble_sensors).toHaveLength(2);
      const dev = published(`gateway/${GW}/config/devices`);
      expect(dev).toHaveLength(1);
      expect(dev[0][2]).toEqual({ qos: 1, retain: true });
    });

    test('creating a BLE device publishes config/devices', async () => {
      mockPrisma.device.create.mockResolvedValue({ id: 3, deviceId: 'sensor_c' });
      mockPrisma.device.findMany.mockResolvedValue([{ id: 3, deviceId: 'sensor_c', macAddress: 'AA:BB:CC:DD:EE:03' }]);
      const res = await request(app).post(`/api/v1/gateways/${GW}/devices`).set(auth())
        .send({ device_id: 'sensor_c', name: 'C', device_type: 'sensor', protocol: 'ble', mac_address: 'AA:BB:CC:DD:EE:03' });
      expect(res.statusCode).toBe(201);
      await flush(); await flush();
      const dev = published(`gateway/${GW}/config/devices`);
      expect(dev).toHaveLength(1);
      expect(JSON.parse(dev[0][1]).devices[0]).toEqual({ device_id: 'sensor_c', mac_address: 'AA:BB:CC:DD:EE:03' });
      expect(published(`gateway/${GW}/config/schedule`)).toHaveLength(1);
    });

    test('updating a BLE device publishes config/devices', async () => {
      mockPrisma.device.update.mockResolvedValue({ id: 1, deviceId: 'sensor_a', protocol: 'ble' });
      const res = await request(app).put(`/api/v1/gateways/${GW}/devices/sensor_a`).set(auth())
        .send({ device_id: 'sensor_a', name: 'A2', device_type: 'sensor', protocol: 'ble', mac_address: 'AA:BB:CC:DD:EE:09' });
      expect(res.statusCode).toBe(200);
      await flush(); await flush();
      expect(published(`gateway/${GW}/config/devices`)).toHaveLength(1);
    });

    test('deleting a BLE device publishes config/devices', async () => {
      mockPrisma.automationRule.count.mockResolvedValue(0);
      mockPrisma.device.delete.mockResolvedValue({ id: 1, deviceId: 'sensor_a', protocol: 'ble' });
      const res = await request(app).delete(`/api/v1/gateways/${GW}/devices/sensor_a`).set(auth());
      expect(res.statusCode).toBe(204);
      await flush(); await flush();
      expect(published(`gateway/${GW}/config/devices`)).toHaveLength(1);
    });

    test('deleting a non-BLE device does not publish config/devices', async () => {
      mockPrisma.automationRule.count.mockResolvedValue(0);
      mockPrisma.device.delete.mockResolvedValue({ id: 9, deviceId: 'fan_01', protocol: 'mqtt' });
      await request(app).delete(`/api/v1/gateways/${GW}/devices/fan_01`).set(auth());
      await flush(); await flush();
      expect(published(`gateway/${GW}/config/devices`)).toHaveLength(0);
    });

    test('factory reset clears the retained config/devices (empty retained payload) and the discovered list', async () => {
      broker.handleBleDiscovered(GW, { mac_address: 'AA:BB:CC:DD:EE:77', name: 'x', rssi: -50, temperature: 20 });
      await broker.handleGatewayFactoryReset(GW, '{}');
      const clear = published(`gateway/${GW}/config/devices`);
      expect(clear).toHaveLength(1);
      expect(clear[0][1]).toBe('');
      expect(clear[0][2]).toEqual({ qos: 1, retain: true });
      expect(published(`gateway/${GW}/config/schedule`)[0][1]).toBe('');
      expect(await broker.getDiscoveredDevices(GW)).toEqual([]);
    });
  });

  describe('GOAL-008 rule metric', () => {
    const base = { sensor_device_id: 'sensor_temp_01', condition_type: 'gt', threshold: 30, target_device_id: 'fan_01', action_command: 'ON' };

    test.each([
      ['post', `/api/v1/gateways/${GW}/rules`],
      ['put', `/api/v1/gateways/${GW}/rules/1`]
    ])('%s without metric is 400', async (method, url) => {
      const res = await request(app)[method](url).set(auth()).send(base);
      expect(res.statusCode).toBe(400);
      expect(mockPrisma.automationRule.create).not.toHaveBeenCalled();
      expect(mockPrisma.automationRule.update).not.toHaveBeenCalled();
    });

    test.each(['pressure', '', 'Temperature ', 5, null])('invalid metric %p is 400', async (m) => {
      const res = await request(app).post(`/api/v1/gateways/${GW}/rules`).set(auth()).send({ ...base, metric: m });
      expect(res.statusCode).toBe(400);
      const res2 = await request(app).put(`/api/v1/gateways/${GW}/rules/1`).set(auth()).send({ ...base, metric: m });
      expect(res2.statusCode).toBe(400);
    });

    test.each(['temperature', 'humidity'])('POST stores and returns metric=%s and publishes it', async (m) => {
      mockPrisma.device.findFirst.mockResolvedValue({ id: 1, deviceId: 'fan_01' });
      mockPrisma.automationRule.create.mockResolvedValue({ id: 4, metric: m });
      mockPrisma.automationRule.findMany.mockResolvedValue([
        { id: 4, sensorDeviceId: 'sensor_x', conditionType: 'gt', threshold: 30, hysteresis: 1.5, cooldownS: 60, targetDeviceId: 'fan_01', actionCommand: 'ON', metric: m, enabled: true }
      ]);
      const res = await request(app).post(`/api/v1/gateways/${GW}/rules`).set(auth()).send({ ...base, metric: m });
      expect(res.statusCode).toBe(201);
      expect(res.body.metric).toBe(m);
      expect(mockPrisma.automationRule.create).toHaveBeenCalledWith({ data: expect.objectContaining({ metric: m }) });
      await flush(); await flush();
      const cfg = JSON.parse(published(`gateway/${GW}/config/schedule`)[0][1]);
      expect(cfg.rules[0].metric).toBe(m);
    });

    test('PUT stores metric', async () => {
      mockPrisma.automationRule.update.mockResolvedValue({ id: 1, metric: 'humidity' });
      const res = await request(app).put(`/api/v1/gateways/${GW}/rules/1`).set(auth()).send({ ...base, metric: 'humidity' });
      expect(res.statusCode).toBe(200);
      expect(res.body.metric).toBe('humidity');
      expect(mockPrisma.automationRule.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ metric: 'humidity' })
      }));
    });

    test('list API returns metric (stored, or inferred when null)', async () => {
      mockPrisma.automationRule.findMany.mockResolvedValue([
        { id: 1, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true, metric: 'humidity' },
        { id: 2, gatewayId: GW, sensorDeviceId: 'sensor_hum_01', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true, metric: null },
        { id: 3, gatewayId: GW, sensorDeviceId: 'sensor_temp_01', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', enabled: true, metric: null }
      ]);
      const res = await request(app).get(`/api/v1/gateways/${GW}/rules`).set(auth());
      expect(res.body.map((r) => r.metric)).toEqual(['humidity', 'humidity', 'temperature']);
    });

    test.each([
      ['s1', 'relay_3', 'humidity'],
      ['s1', 'dehumidifier_01', 'humidity'],
      ['s1', 'dehum_x', 'humidity'],
      ['sensor_hum_01', 'fan_01', 'humidity'],
      ['s1', 'relay_1', 'temperature'],
      ['s1', 'heater_01', 'temperature'],
      ['s1', undefined, 'temperature']
    ])('inference: sensor %p target %p -> %s', (sensor, target, expected) => {
      expect(broker.inferMetricFromSensorId(sensor, target)).toBe(expected);
    });

    test('relay_3 target infers humidity in list, config/schedule and rules/sync', async () => {
      mockPrisma.automationRule.findMany.mockResolvedValue([
        { id: 1, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 1, targetDeviceId: 'relay_3', actionCommand: 'ON', enabled: true, metric: null },
        { id: 2, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 1, targetDeviceId: 'dehumidifier_01', actionCommand: 'ON', enabled: true, metric: null },
        { id: 3, gatewayId: GW, sensorDeviceId: 's1', conditionType: 'gt', threshold: 1, targetDeviceId: 'relay_1', actionCommand: 'ON', enabled: true, metric: null }
      ]);
      const res = await request(app).get(`/api/v1/gateways/${GW}/rules`).set(auth());
      expect(res.body.map((r) => r.metric)).toEqual(['humidity', 'humidity', 'temperature']);
      await broker.publishScheduleConfig(GW);
      const cfg = JSON.parse(published(`gateway/${GW}/config/schedule`)[0][1]);
      expect(cfg.rules.map((r) => r.metric)).toEqual(['humidity', 'humidity', 'temperature']);
      await broker.handleRulesSyncFromGateway(GW, JSON.stringify({ rules: [
        { sensor_device_id: 's1', condition_type: 'gt', threshold: 1, target_device_id: 'relay_3', action_command: 'ON' },
        { sensor_device_id: 's1', condition_type: 'gt', threshold: 1, target_device_id: 'relay_1', action_command: 'ON' }
      ] }));
      expect(mockPrisma.automationRule.create.mock.calls.map((c) => c[0].data.metric)).toEqual(['humidity', 'temperature']);
    });

    test('config/schedule rules[] infer metric when the row has none', async () => {
      mockPrisma.automationRule.findMany.mockResolvedValue([
        { id: 1, sensorDeviceId: 'sensor_hum_01', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', metric: null, enabled: true },
        { id: 2, sensorDeviceId: 'sensor_a', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', metric: null, enabled: true },
        { id: 3, sensorDeviceId: 'sensor_a', conditionType: 'gt', threshold: 1, targetDeviceId: 'fan_01', actionCommand: 'ON', metric: 'humidity', enabled: true }
      ]);
      await broker.publishScheduleConfig(GW);
      const cfg = JSON.parse(published(`gateway/${GW}/config/schedule`)[0][1]);
      expect(cfg.rules.map((r) => r.metric)).toEqual(['humidity', 'temperature', 'humidity']);
    });

    test('rules/sync stores the gateway metric, inferring when absent or invalid', async () => {
      await broker.handleRulesSyncFromGateway(GW, JSON.stringify({ rules: [
        { sensor_device_id: 's1', condition_type: 'gt', threshold: 1, target_device_id: 'relay_1', action_command: 'ON', metric: 'humidity' },
        { sensor_device_id: 'sensor_hum_01', condition_type: 'gt', threshold: 1, target_device_id: 'relay_1', action_command: 'ON' },
        { sensor_device_id: 'sensor_t', condition_type: 'gt', threshold: 1, target_device_id: 'relay_1', action_command: 'ON', metric: 'bogus' }
      ] }));
      const metrics = mockPrisma.automationRule.create.mock.calls.map((c) => c[0].data.metric);
      expect(metrics).toEqual(['humidity', 'humidity', 'temperature']);
    });
  });
});
