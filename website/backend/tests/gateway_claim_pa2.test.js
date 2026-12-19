const { EventEmitter } = require('events');

const mockMqttClient = new EventEmitter();
mockMqttClient.connected = true;
mockMqttClient.subscribe = jest.fn();
mockMqttClient.publish = jest.fn((topic, msg, opts, cb) => {
  if (typeof opts === 'function') opts(null);
  else if (cb) cb(null);
});
mockMqttClient.end = jest.fn((force, cb) => {
  if (typeof force === 'function') force();
  else if (cb) cb();
});

jest.mock('mqtt', () => ({
  connect: jest.fn(() => mockMqttClient)
}));

let mockUser = { id: 10, username: 'alice' };
jest.mock('../src/middleware/auth', () => ({
  authenticate: (req, res, next) => {
    req.user = mockUser;
    next();
  }
}));

const mockPrisma = {
  gateway: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn()
  },
  gatewayMember: {
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([])
  }
};

jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn(() => mockPrisma)
}));

const request = require('supertest');
const app = require('../src/app');
const broker = require('../src/mqtt/broker');

const VALID_IMEI = '869868925433880';

describe('PA2: IMEI Luhn Validation, MQTT Announce & Secure Claim/Unclaim', () => {
  beforeAll(async () => {
    await broker.startBroker();
    mockMqttClient.emit('connect');
  });

  afterAll(async () => {
    await broker.stopBroker();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockUser = { id: 10, username: 'alice' };
    mockMqttClient.connected = true;
  });

  describe('1. Luhn IMEI Validator', () => {
    test('accepts valid 15-digit IMEI test vectors 869868925433880 and 869868958201881', () => {
      expect(broker.isValidImei(VALID_IMEI)).toBe(true);
      expect(broker.isValidImei('869868958201881')).toBe(true);
    });

    test('rejects invalid Luhn check digit', () => {
      expect(broker.isValidImei('869868925433881')).toBe(false);
    });

    test('rejects wrong length or non-digit strings', () => {
      expect(broker.isValidImei('86986892543388')).toBe(false);
      expect(broker.isValidImei('8698689254338801')).toBe(false);
      expect(broker.isValidImei('86986892543388A')).toBe(false);
      expect(broker.isValidImei('')).toBe(false);
      expect(broker.isValidImei(null)).toBe(false);
    });
  });

  describe('2. MQTT Announce & Unclaim', () => {
    test('subscribes to gateway/+/announce on MQTT connect', async () => {
      await broker.stopBroker();
      mockMqttClient.subscribe.mockClear();
      await broker.startBroker();
      mockMqttClient.emit('connect');

      expect(mockMqttClient.subscribe).toHaveBeenCalledWith('gateway/+/announce', { qos: 1 });
    });

    test('creates new unclaimed gateway on valid announce', async () => {
      mockPrisma.gateway.findFirst.mockResolvedValueOnce(null);
      mockPrisma.gateway.create.mockResolvedValueOnce({ id: 'gw_smartclock_01' });

      await broker.handleGatewayAnnounce('gw_smartclock_01', JSON.stringify({
        gateway_id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        mac_address: '30:30:F9:1A:65:9C',
        claim_pin: 'k7p9m2',
        firmware_version: '2.1.0'
      }));

      expect(mockPrisma.gateway.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: 'gw_smartclock_01',
          name: 'SmartClock 3880',
          imei: VALID_IMEI,
          macAddress: '30:30:F9:1A:65:9C',
          claimCode: 'K7P9M2',
          firmwareVersion: '2.1.0',
          status: 'unclaimed',
          userId: null
        })
      });
      const createArg = mockPrisma.gateway.create.mock.calls[0][0].data;
      expect(createArg.claimExpiresAt).toBeInstanceOf(Date);
      expect(createArg.claimExpiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3600 * 1000);
    });

    test('updates existing claimed gateway without overwriting userId or status=unclaimed', async () => {
      mockPrisma.gateway.findFirst.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        userId: 42,
        status: 'offline',
        claimCode: null,
        macAddress: '30:30:F9:1A:65:9C',
        firmwareVersion: '2.0.0'
      });

      await broker.handleGatewayAnnounce('gw_smartclock_01', JSON.stringify({
        gateway_id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        mac_address: '30:30:F9:1A:65:9C',
        claim_pin: 'NEWPIN',
        firmware_version: '2.1.0'
      }));

      expect(mockPrisma.gateway.update).toHaveBeenCalledTimes(1);
      const updateData = mockPrisma.gateway.update.mock.calls[0][0].data;
      expect(updateData.status).toBe('online');
      expect(updateData.imei).toBe(VALID_IMEI);
      expect(updateData.firmwareVersion).toBe('2.1.0');
      expect(updateData).not.toHaveProperty('userId');
      expect(updateData).not.toHaveProperty('claimCode');
    });

    test('ignores announce with invalid IMEI', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await broker.handleGatewayAnnounce('gw_bad', JSON.stringify({
        gateway_id: 'gw_bad',
        imei: '869868925433881',
        mac_address: '30:30:F9:1A:65:9C',
        claim_pin: 'K7P9M2'
      }));

      expect(mockPrisma.gateway.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.gateway.create).not.toHaveBeenCalled();
      expect(mockPrisma.gateway.update).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe('3. POST /api/v1/gateways/claim', () => {
    test('claims unclaimed gateway with valid IMEI and case-insensitive PIN', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        name: 'SmartClock 3880',
        userId: null,
        claimCode: 'K7P9M2',
        claimExpiresAt: new Date(Date.now() + 60 * 60 * 1000)
      });
      mockPrisma.gateway.update.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        name: 'Living Room Clock',
        status: 'online'
      });

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_pin: ' k7p9m2 ', name: 'Living Room Clock' });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        name: 'Living Room Clock',
        status: 'online',
        message: 'Gateway claimed successfully'
      });
      expect(mockPrisma.gateway.update).toHaveBeenCalledWith({
        where: { id: 'gw_smartclock_01' },
        data: expect.objectContaining({
          userId: 10,
          name: 'Living Room Clock',
          status: 'online',
          claimCode: null,
          claimExpiresAt: null
        })
      });
    });

    test('supports backward-compatible claim_code alias when claim_pin omitted', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        name: 'SmartClock 3880',
        userId: null,
        claimCode: 'K7P9M2',
        claimExpiresAt: new Date(Date.now() + 60 * 60 * 1000)
      });
      mockPrisma.gateway.update.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        name: 'Kitchen Clock',
        status: 'online'
      });

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_code: 'K7P9M2', name: 'Kitchen Clock' });

      expect(res.statusCode).toBe(200);
      expect(res.body.id).toBe('gw_smartclock_01');
    });

    test('returns 400 VALIDATION_ERROR for invalid IMEI', async () => {
      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: '12345', claim_pin: 'K7P9M2', name: 'Clock' });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    test('returns 404 GATEWAY_NOT_FOUND for unknown IMEI', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce(null);

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_pin: 'K7P9M2', name: 'Clock' });

      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
    });

    test('returns 403 CLAIM_PIN_INVALID for wrong PIN', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        userId: null,
        claimCode: 'K7P9M2',
        claimExpiresAt: new Date(Date.now() + 60 * 60 * 1000)
      });

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_pin: 'WRONG9', name: 'Clock' });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('CLAIM_PIN_INVALID');
    });

    test('returns 403 CLAIM_PIN_INVALID for expired PIN', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        userId: null,
        claimCode: 'K7P9M2',
        claimExpiresAt: new Date(Date.now() - 1000)
      });

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_pin: 'K7P9M2', name: 'Clock' });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('CLAIM_PIN_INVALID');
    });

    test('returns 409 GATEWAY_ALREADY_CLAIMED on hijack attempt', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        imei: VALID_IMEI,
        userId: 99,
        claimCode: null,
        claimExpiresAt: null
      });

      const res = await request(app)
        .post('/api/v1/gateways/claim')
        .send({ imei: VALID_IMEI, claim_pin: 'K7P9M2', name: 'Hijack' });

      expect(res.statusCode).toBe(409);
      expect(res.body.error.code).toBe('GATEWAY_ALREADY_CLAIMED');
    });
  });

  describe('4. POST /api/v1/gateways/:id/unclaim & Isolation', () => {
    test('owner unclaims gateway and publishes MQTT system/unclaim', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        userId: 10
      });
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        userId: 10
      });
      mockPrisma.gateway.update.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        status: 'unclaimed'
      });

      const res = await request(app)
        .post('/api/v1/gateways/gw_smartclock_01/unclaim');

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        id: 'gw_smartclock_01',
        status: 'unclaimed',
        message: 'Gateway unclaimed successfully'
      });
      expect(mockPrisma.gateway.update).toHaveBeenCalledWith({
        where: { id: 'gw_smartclock_01' },
        data: {
          userId: null,
          status: 'unclaimed',
          claimCode: null,
          claimExpiresAt: null
        }
      });
      expect(mockMqttClient.publish).toHaveBeenCalledWith(
        'gateway/gw_smartclock_01/system/unclaim',
        expect.stringContaining('"action":"unclaim"'),
        { qos: 1 },
        expect.any(Function)
      );
    });

    test('non-owner unclaim returns 404 (BE-06)', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_smartclock_01',
        userId: 99
      });

      const res = await request(app)
        .post('/api/v1/gateways/gw_smartclock_01/unclaim');

      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
      expect(mockPrisma.gateway.update).not.toHaveBeenCalled();
    });

    test('GET /api/v1/gateways filters strictly by req.user.id and selects imei/macAddress', async () => {
      mockPrisma.gateway.findMany.mockResolvedValueOnce([
        { id: 'gw_1', name: 'Mine', imei: VALID_IMEI, macAddress: '30:30:F9:1A:65:9C', status: 'online' }
      ]);

      const res = await request(app).get('/api/v1/gateways');

      expect(res.statusCode).toBe(200);
      expect(mockPrisma.gateway.findMany).toHaveBeenCalledWith({
        where: { userId: 10 },
        orderBy: { createdAt: 'desc' },
        select: expect.objectContaining({
          id: true,
          imei: true,
          macAddress: true
        })
      });
    });

    test('GET /api/v1/gateways/:id returns 404 for another user gateway (BE-06)', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_other',
        userId: 99,
        _count: { devices: 0 }
      });

      const res = await request(app).get('/api/v1/gateways/gw_other');

      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
    });

    test('GET /api/v1/gateways/:id returns 404 for unclaimed gateway (userId: null)', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_unclaimed',
        userId: null,
        imei: VALID_IMEI,
        claimCode: 'K7P9M2',
        claimExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        _count: { devices: 0 }
      });

      const res = await request(app).get('/api/v1/gateways/gw_unclaimed');

      expect(res.statusCode).toBe(404);
      expect(res.body.error.code).toBe('GATEWAY_NOT_FOUND');
    });

    test('GET /api/v1/gateways/:id strips claimCode and claimExpiresAt when owned', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_mine',
        userId: 10,
        imei: VALID_IMEI,
        macAddress: '30:30:F9:1A:65:9C',
        claimCode: 'SECRET',
        claimExpiresAt: new Date(),
        _count: { devices: 2 }
      });
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_mine',
        userId: 10,
        imei: VALID_IMEI,
        macAddress: '30:30:F9:1A:65:9C',
        claimCode: 'SECRET',
        claimExpiresAt: new Date(),
        _count: { devices: 2 }
      });

      const res = await request(app).get('/api/v1/gateways/gw_mine');

      expect(res.statusCode).toBe(200);
      expect(res.body.id).toBe('gw_mine');
      expect(res.body.deviceCount).toBe(2);
      expect(res.body).not.toHaveProperty('claimCode');
      expect(res.body).not.toHaveProperty('claimExpiresAt');
    });

    test('PUT /api/v1/gateways/:id blocks unclaimed gateway and strips claimCode/claimExpiresAt', async () => {
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_unclaimed',
        userId: null
      });

      const forbiddenRes = await request(app)
        .put('/api/v1/gateways/gw_unclaimed')
        .send({ name: 'Hijacked' });

      expect(forbiddenRes.statusCode).toBe(404);
      expect(forbiddenRes.body.error.code).toBe('GATEWAY_NOT_FOUND');

      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_mine',
        userId: 10
      });
      mockPrisma.gateway.findUnique.mockResolvedValueOnce({
        id: 'gw_mine',
        userId: 10
      });
      mockPrisma.gateway.update.mockResolvedValueOnce({
        id: 'gw_mine',
        userId: 10,
        name: 'Renamed',
        claimCode: 'SECRET',
        claimExpiresAt: new Date()
      });

      const okRes = await request(app)
        .put('/api/v1/gateways/gw_mine')
        .send({ name: 'Renamed' });

      expect(okRes.statusCode).toBe(200);
      expect(okRes.body.name).toBe('Renamed');
      expect(okRes.body).not.toHaveProperty('claimCode');
      expect(okRes.body).not.toHaveProperty('claimExpiresAt');
    });
  });
});
