// GOAL-040 / GOAL-041: auth routes survive DB failures and reject non-string input.
jest.mock('mqtt', () => {
  const { EventEmitter } = require('events');
  return {
    connect: jest.fn().mockImplementation(() => {
      const client = new EventEmitter();
      client.connected = true;
      client.subscribe = jest.fn();
      client.publish = jest.fn();
      client.end = jest.fn();
      return client;
    })
  };
});

const mockUser = { findUnique: jest.fn(), create: jest.fn() };
jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn().mockImplementation(() => ({
    $connect: jest.fn().mockResolvedValue(),
    $disconnect: jest.fn().mockResolvedValue(),
    user: mockUser
  }))
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');

const SECRET = 'test_jwt_secret_key_123456'; // gitleaks:allow (test-only JWT fixture, not a real secret)
const DB_ERROR_TEXT = 'db.internal.example:5432 PrismaClientInitializationError invocation';

let app;
let hashPassword;

beforeEach(() => {
  jest.resetModules();
  process.env.JWT_SECRET = SECRET;
  mockUser.findUnique.mockReset();
  mockUser.create.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  app = require('../src/app');
  hashPassword = require('../src/routes/auth').hashPassword;
});

afterEach(() => {
  console.error.mockRestore();
});

function dbError() {
  return new Error(`Can't reach database server at ${DB_ERROR_TEXT}`);
}

function expectInternal(res) {
  expect(res.status).toBe(500);
  expect(res.body.error.code).toBe('INTERNAL_ERROR');
  expect(res.body.error.status).toBe(500);
  expect(typeof res.body.error.message).toBe('string');
  const text = JSON.stringify(res.body);
  expect(text).not.toMatch(/db\.internal|5432|Prisma|reach database|invocation/i);
}

describe('DB failures answer generic 500 and the process keeps serving', () => {
  test('POST /auth/login', async () => {
    mockUser.findUnique.mockRejectedValueOnce(dbError());
    const res = await request(app).post('/auth/login').send({ username: 'alice', password: 'secret1' });
    expectInternal(res);
    const next = await request(app).post('/auth/login').send({ username: 'alice', password: 'secret1' });
    expect(next.status).toBe(401);
  });

  test('POST /auth/register concurrent duplicate (unique violation) -> 409', async () => {
    mockUser.findUnique.mockResolvedValueOnce(null);
    mockUser.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed on the fields: (`username`)'), { code: 'P2002' }));
    const res = await request(app).post('/auth/register').send({ username: 'racer', password: 'secret1' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).not.toMatch(/Unique constraint/);
  });

  test('POST /auth/register (findUnique rejects)', async () => {
    mockUser.findUnique.mockRejectedValueOnce(dbError());
    const res = await request(app).post('/auth/register').send({ username: 'alice', password: 'secret1' });
    expectInternal(res);
    mockUser.findUnique.mockResolvedValueOnce({ id: 1 });
    const next = await request(app).post('/auth/register').send({ username: 'alice', password: 'secret1' });
    expect(next.status).toBe(409);
  });

  test('POST /auth/register (create rejects)', async () => {
    mockUser.findUnique.mockResolvedValueOnce(null);
    mockUser.create.mockRejectedValueOnce(dbError());
    const res = await request(app).post('/auth/register').send({ username: 'alice', password: 'secret1' });
    expectInternal(res);
  });

  test('GET /auth/me with valid token', async () => {
    const token = jwt.sign({ id: 1, username: 'alice' }, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' });
    mockUser.findUnique.mockRejectedValueOnce(dbError());
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expectInternal(res);
    mockUser.findUnique.mockResolvedValueOnce({ id: 1, username: 'alice', email: null, createdAt: new Date() });
    const next = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(next.status).toBe(200);
  });
});

describe('GET /auth/me stays 401 for bad tokens', () => {
  test('missing token', async () => {
    const res = await request(app).get('/auth/me');
    expect(res.status).toBe(401);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test('malformed token', async () => {
    const res = await request(app).get('/auth/me').set('Authorization', 'Bearer garbage');
    expect(res.status).toBe(401);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test('expired token', async () => {
    const token = jwt.sign({ id: 1, username: 'a' }, SECRET, { expiresIn: -10, issuer: 'smartclock-backend', audience: 'smartclock-web' });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test('wrongly signed token', async () => {
    const token = jwt.sign({ id: 1, username: 'a' }, 'another_secret', { expiresIn: '1h' });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test('valid token but user does not exist', async () => {
    const token = jwt.sign({ id: 99, username: 'ghost' }, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' });
    mockUser.findUnique.mockResolvedValueOnce(null);
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('validly signed token without a user id', async () => {
    const token = jwt.sign({ username: 'noid' }, SECRET, { expiresIn: '1h', issuer: 'smartclock-backend', audience: 'smartclock-web' });
    const res = await request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });
});

describe('non-string inputs answer 400 without touching the DB', () => {
  const bad = [{ a: 1 }, ['x'], 12345678, true, null];

  test.each(bad.map((v) => [JSON.stringify(v), v]))('login username=%s', async (_n, v) => {
    const res = await request(app).post('/auth/login').send({ username: v, password: 'secret1' });
    expect(res.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test.each(bad.map((v) => [JSON.stringify(v), v]))('login password=%s', async (_n, v) => {
    const res = await request(app).post('/auth/login').send({ username: 'alice', password: v });
    expect(res.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test.each(bad.map((v) => [JSON.stringify(v), v]))('register username=%s', async (_n, v) => {
    const res = await request(app).post('/auth/register').send({ username: v, password: 'secret1' });
    expect(res.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
    expect(mockUser.create).not.toHaveBeenCalled();
  });

  test.each(bad.filter((v) => v !== null).map((v) => [JSON.stringify(v), v]))('register password=%s', async (_n, v) => {
    const res = await request(app).post('/auth/register').send({ username: 'alice', password: v });
    expect(res.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });

  test.each([[{ a: 1 }], [['x']], [123], [true]])('register email=%j', async (v) => {
    const res = await request(app).post('/auth/register').send({ username: 'alice', password: 'secret1', email: v });
    expect(res.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
    expect(mockUser.create).not.toHaveBeenCalled();
  });

  test('JSON body that is an array', async () => {
    const l = await request(app).post('/auth/login').send([1, 2]);
    const r = await request(app).post('/auth/register').send([1, 2]);
    expect(l.status).toBe(400);
    expect(r.status).toBe(400);
    expect(mockUser.findUnique).not.toHaveBeenCalled();
  });
});

describe('existing behaviour is kept', () => {
  test('login success sets httpOnly cookie', async () => {
    mockUser.findUnique.mockResolvedValueOnce({ id: 1, username: 'alice', email: null, passwordHash: hashPassword('secret1') });
    const res = await request(app).post('/auth/login').send({ username: 'alice', password: 'secret1' });
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBeTruthy();
    expect(res.headers['set-cookie'][0]).toMatch(/token=.*HttpOnly/i);
  });

  test('login wrong password 401, missing 400', async () => {
    mockUser.findUnique.mockResolvedValueOnce({ id: 1, username: 'alice', passwordHash: hashPassword('secret1') });
    expect((await request(app).post('/auth/login').send({ username: 'alice', password: 'nope' })).status).toBe(401);
    expect((await request(app).post('/auth/login').send({ username: '', password: '' })).status).toBe(400);
  });

  test('register 201 with null email, short values 400', async () => {
    mockUser.findUnique.mockResolvedValueOnce(null);
    mockUser.create.mockImplementationOnce(({ data }) => Promise.resolve({ id: 2, ...data }));
    const ok = await request(app).post('/auth/register').send({ username: 'alice', password: 'secret1', email: null });
    expect(ok.status).toBe(201);
    expect(ok.body.access_token).toBeTruthy();
    expect((await request(app).post('/auth/register').send({ username: 'ab', password: 'secret1' })).status).toBe(400);
    expect((await request(app).post('/auth/register').send({ username: 'alice', password: '123' })).status).toBe(400);
  });
});
