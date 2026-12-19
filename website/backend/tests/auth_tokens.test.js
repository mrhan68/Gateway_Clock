// GOAL-049..053, 058, 060: access/refresh tokens, CORS, consent, audit + failed-login alert.
jest.mock('mqtt', () => {
  const { EventEmitter } = require('events');
  return {
    connect: jest.fn().mockImplementation(() => {
      const c = new EventEmitter();
      c.connected = true; c.subscribe = jest.fn(); c.publish = jest.fn(); c.end = jest.fn();
      return c;
    })
  };
});

// ── in-memory fake DB ──
const db = { users: [], tokens: [], audit: [], alerts: [], seq: 1 };
const match = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('gte' in v) return row[k] >= v.gte;
    return true;
  }
  return row[k] === v;
});
const mockPrisma = {
  $connect: jest.fn().mockResolvedValue(),
  $disconnect: jest.fn().mockResolvedValue(),
  user: {
    findUnique: jest.fn(async ({ where }) => db.users.find((u) => (where.id !== undefined ? u.id === where.id : u.username === where.username)) || null),
    create: jest.fn(async ({ data }) => { const u = { id: db.seq++, email: null, consentAt: null, ...data }; db.users.push(u); return u; })
  },
  refreshToken: {
    create: jest.fn(async ({ data }) => { const t = { id: db.seq++, revokedAt: null, ...data }; db.tokens.push(t); return t; }),
    findUnique: jest.fn(async ({ where }) => db.tokens.find((t) => t.tokenHash === where.tokenHash) || null),
    updateMany: jest.fn(async ({ where, data }) => {
      const rows = db.tokens.filter((t) => match(t, where));
      rows.forEach((t) => Object.assign(t, data));
      return { count: rows.length };
    })
  },
  auditLog: {
    create: jest.fn(async ({ data }) => { const r = { id: db.seq++, createdAt: new Date(), ...data }; db.audit.push(r); return r; }),
    count: jest.fn(async ({ where }) => db.audit.filter((r) => match(r, where)).length),
    findFirst: jest.fn(async ({ where }) => db.audit.filter((r) => match(r, where)).slice(-1)[0] || null)
  },
  alert: {
    findFirst: jest.fn(async ({ where }) => db.alerts.find((a) => match(a, where)) || null),
    create: jest.fn(async ({ data }) => { const a = { id: db.seq++, closedAt: null, ...data }; db.alerts.push(a); return a; }),
    updateMany: jest.fn(async ({ where, data }) => {
      const rows = db.alerts.filter((a) => match(a, where));
      rows.forEach((a) => Object.assign(a, data));
      return { count: rows.length };
    })
  }
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const SECRET = 'auth_tokens_test_secret'; // gitleaks:allow (test-only fixture)
const ORIGIN = 'https://mrhan68.github.io';
let app;
let hashPassword;

beforeEach(() => {
  jest.resetModules();
  db.users = []; db.tokens = []; db.audit = []; db.alerts = [];
  process.env.JWT_SECRET = SECRET;
  process.env.ALLOWED_ORIGIN = ORIGIN;
  delete process.env.JWT_ISSUER;
  delete process.env.JWT_AUDIENCE;
  process.env.NODE_ENV = 'test';
  jest.spyOn(console, 'error').mockImplementation(() => {});
  app = require('../src/app');
  hashPassword = require('../src/routes/auth').hashPassword;
  db.users.push({ id: 1, username: 'alice', email: null, consentAt: null, passwordHash: hashPassword('secret1') });
  db.seq = 100;
});
afterEach(() => { console.error.mockRestore(); process.env.NODE_ENV = 'test'; });

const setCookies = (res) => [].concat(res.headers['set-cookie'] || []);
const refreshCookie = (res) => setCookies(res).find((c) => c.startsWith('refresh_token='));
const cookieValue = (c) => c.split(';')[0].split('=')[1];

async function login(username = 'alice', password = 'secret1') {
  return request(app).post('/auth/login').send({ username, password });
}

describe('access token (GOAL-051)', () => {
  test('login signs HS256 with iss, aud and 30 minute lifetime', async () => {
    const res = await login();
    expect(res.status).toBe(200);
    const { header, payload } = jwt.decode(res.body.access_token, { complete: true });
    expect(header.alg).toBe('HS256');
    expect(payload.iss).toBe('smartclock-backend');
    expect(payload.aud).toBe('smartclock-web');
    expect(payload.exp - payload.iat).toBe(30 * 60);
    expect(payload.id).toBe(1);
    const tokenCookie = setCookies(res).find((c) => c.startsWith('token='));
    expect(tokenCookie).toMatch(/HttpOnly/i);
    expect(tokenCookie).toMatch(/Max-Age=1800/);
  });

  test('JWT_ISSUER / JWT_AUDIENCE override the defaults', async () => {
    process.env.JWT_ISSUER = 'iss-x';
    process.env.JWT_AUDIENCE = 'aud-x';
    jest.resetModules();
    app = require('../src/app');
    const res = await login();
    const payload = jwt.decode(res.body.access_token);
    expect(payload.iss).toBe('iss-x');
    expect(payload.aud).toBe('aud-x');
  });

  const claims = { id: 1, username: 'alice' };
  const base = { issuer: 'smartclock-backend', audience: 'smartclock-web', expiresIn: '10m' };
  const me = (t) => request(app).get('/auth/me').set('Authorization', `Bearer ${t}`);
  const api = (t) => request(app).get('/api/v1/alerts').set('Authorization', `Bearer ${t}`);

  test('valid token accepted by /auth/me and authenticate', async () => {
    const t = jwt.sign(claims, SECRET, { ...base, algorithm: 'HS256' });
    expect((await me(t)).status).toBe(200);
    expect((await api(t)).status).not.toBe(401);
  });

  test.each([
    ['no iss/aud', { expiresIn: '10m' }],
    ['wrong iss', { ...base, issuer: 'other' }],
    ['wrong aud', { ...base, audience: 'other' }],
    ['HS512', { ...base, algorithm: 'HS512' }]
  ])('rejects token with %s', async (_n, opts) => {
    const t = jwt.sign(claims, SECRET, opts);
    expect((await me(t)).status).toBe(401);
    expect((await api(t)).status).toBe(401);
  });

  test('rejects alg=none token', async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...claims, iss: 'smartclock-backend', aud: 'smartclock-web', exp: now + 600 })}.`;
    expect((await me(t)).status).toBe(401);
    expect((await api(t)).status).toBe(401);
  });

  test('rejects token signed with another secret', async () => {
    const t = jwt.sign(claims, 'other_secret', { ...base, algorithm: 'HS256' });
    expect((await me(t)).status).toBe(401);
  });
});

describe('refresh token (GOAL-052)', () => {
  test('login sets httpOnly refresh cookie (Path=/auth, 7 days), stored hashed', async () => {
    const res = await login();
    const c = refreshCookie(res);
    expect(c).toBeDefined();
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Path=\/auth/);
    expect(c).toMatch(/Max-Age=604800/);
    expect(c).toMatch(/SameSite=Lax/);
    expect(c).not.toMatch(/Secure|Partitioned/);
    const raw = cookieValue(c);
    expect(Buffer.from(raw, 'base64url').length).toBeGreaterThanOrEqual(32);
    expect(db.tokens).toHaveLength(1);
    expect(db.tokens[0].tokenHash).toBe(crypto.createHash('sha256').update(raw).digest('hex'));
    expect(JSON.stringify(db.tokens)).not.toContain(raw);
  });

  test('production cookie is Secure; SameSite=None; Partitioned', async () => {
    process.env.NODE_ENV = 'production';
    jest.resetModules();
    app = require('../src/app');
    const res = await login();
    const c = refreshCookie(res);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=None/);
    expect(c).toMatch(/Partitioned/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Path=\/auth/);
  });

  test('refresh rotates: new cookie + access token, old token revoked', async () => {
    const first = cookieValue(refreshCookie(await login()));
    const res = await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${first}`);
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBeTruthy();
    expect(res.body.user.username).toBe('alice');
    const second = cookieValue(refreshCookie(res));
    expect(second).not.toBe(first);
    expect(db.tokens.filter((t) => !t.revokedAt)).toHaveLength(1);
    expect(db.tokens[0].familyId).toBe(db.tokens[1].familyId);
    const again = await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${second}`);
    expect(again.status).toBe(200);
  });

  test('reuse of a rotated token -> 401 and the whole family is revoked', async () => {
    const first = cookieValue(refreshCookie(await login()));
    const second = cookieValue(refreshCookie(await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${first}`)));
    const reuse = await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${first}`);
    expect(reuse.status).toBe(401);
    expect(db.tokens.every((t) => t.revokedAt)).toBe(true);
    const victim = await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${second}`);
    expect(victim.status).toBe(401);
  });

  test('missing, unknown and expired tokens -> 401', async () => {
    expect((await request(app).post('/auth/refresh')).status).toBe(401);
    expect((await request(app).post('/auth/refresh').set('Cookie', 'refresh_token=nope')).status).toBe(401);
    const raw = cookieValue(refreshCookie(await login()));
    db.tokens[0].expiresAt = new Date(Date.now() - 1000);
    expect((await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${raw}`)).status).toBe(401);
  });

  test('logout revokes, clears cookie, answers 204 (also without cookie)', async () => {
    const raw = cookieValue(refreshCookie(await login()));
    const res = await request(app).post('/auth/logout').set('Cookie', `refresh_token=${raw}`);
    expect(res.status).toBe(204);
    expect(refreshCookie(res)).toMatch(/Max-Age=0/);
    expect(db.tokens[0].revokedAt).toBeTruthy();
    expect((await request(app).post('/auth/refresh').set('Cookie', `refresh_token=${raw}`)).status).toBe(401);
    expect((await request(app).post('/auth/logout')).status).toBe(204);
    expect(db.audit.some((a) => a.action === 'auth.logout' && a.userId === 1)).toBe(true);
  });

  test('refresh and logout answer 403 for a foreign Origin, accept the allowed one and no Origin', async () => {
    const raw = cookieValue(refreshCookie(await login()));
    for (const path of ['/auth/refresh', '/auth/logout']) {
      const bad = await request(app).post(path).set('Origin', 'https://evil.example').set('Cookie', `refresh_token=${raw}`);
      expect(bad.status).toBe(403);
    }
    expect(db.tokens[0].revokedAt).toBeNull();
    const ok = await request(app).post('/auth/refresh').set('Origin', ORIGIN).set('Cookie', `refresh_token=${raw}`);
    expect(ok.status).toBe(200);
  });

  test('refresh/logout are not counted by the login limiter', async () => {
    for (let i = 0; i < 25; i++) {
      expect((await request(app).post('/auth/refresh')).status).toBe(401);
    }
    expect((await login()).status).toBe(200);
  });
});

describe('CORS exact origins (GOAL-053)', () => {
  const preflight = (origin) => request(app).options('/auth/refresh')
    .set('Origin', origin).set('Access-Control-Request-Method', 'POST');

  test('configured origin allowed with credentials', async () => {
    const res = await preflight(ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  test.each(['https://evil.github.io', 'https://mrhan68.github.io.evil.com', 'http://localhost:5173'])(
    'does not allow %s when ALLOWED_ORIGIN is set', async (o) => {
      expect((await preflight(o)).headers['access-control-allow-origin']).toBeUndefined();
    });

  test('outside production with ALLOWED_ORIGIN unset: localhost allowed, github.io not', async () => {
    delete process.env.ALLOWED_ORIGIN;
    jest.resetModules();
    app = require('../src/app');
    expect((await preflight('http://localhost:5173')).headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect((await preflight('http://127.0.0.1:8080')).headers['access-control-allow-origin']).toBe('http://127.0.0.1:8080');
    expect((await preflight('https://x.github.io')).headers['access-control-allow-origin']).toBeUndefined();
  });

  test.each([undefined, '', '*'])('production with ALLOWED_ORIGIN=%j allows nobody', async (v) => {
    process.env.NODE_ENV = 'production';
    if (v === undefined) delete process.env.ALLOWED_ORIGIN; else process.env.ALLOWED_ORIGIN = v;
    jest.resetModules();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    app = require('../src/app');
    expect((await preflight('http://localhost:5173')).headers['access-control-allow-origin']).toBeUndefined();
    expect((await preflight('https://mrhan68.github.io')).headers['access-control-allow-origin']).toBeUndefined();
    const r = await request(app).post('/auth/refresh').set('Origin', 'https://mrhan68.github.io');
    expect(r.status).toBe(403);
    console.warn.mockRestore();
  });
});

describe('registration consent (GOAL-060)', () => {
  const reg = (extra) => request(app).post('/auth/register').send({ username: 'newuser', password: 'secret1', ...extra });

  test('consent true -> 201 and consentAt recorded', async () => {
    const res = await reg({ consent: true });
    expect(res.status).toBe(201);
    expect(db.users.find((u) => u.username === 'newuser').consentAt).toBeInstanceOf(Date);
    expect(refreshCookie(res)).toBeDefined();
  });

  test('consent absent -> 201, consentAt null', async () => {
    const res = await reg({});
    expect(res.status).toBe(201);
    expect(db.users.find((u) => u.username === 'newuser').consentAt).toBeNull();
  });

  test.each([[false], ['true'], [1], [null], [{}]])('consent=%j -> 400 and no user', async (v) => {
    const res = await reg({ consent: v });
    expect(res.status).toBe(400);
    expect(db.users.find((u) => u.username === 'newuser')).toBeUndefined();
  });
});

describe('audit + failed-login alert (GOAL-058)', () => {
  test('login success and failure are audited (no password in the row)', async () => {
    await login('alice', 'wrongpw');
    await login('ghost', 'whatever');
    await login();
    const rows = db.audit.filter((a) => a.action === 'auth.login');
    expect(rows.map((r) => [r.userId, r.result])).toEqual([[1, 'failure'], [null, 'failure'], [1, 'success']]);
    expect(JSON.stringify(db.audit)).not.toMatch(/wrongpw|secret1|whatever/);
  });

  test('5 failures open exactly one alert; success closes it', async () => {
    for (let i = 0; i < 4; i++) await login('alice', 'bad');
    expect(db.alerts).toHaveLength(0);
    await login('alice', 'bad');
    expect(db.alerts).toHaveLength(1);
    expect(db.alerts[0]).toMatchObject({ type: 'login_failures', severity: 'warning', userId: 1, status: 'open' });
    await login('alice', 'bad');
    expect(db.alerts.filter((a) => a.status === 'open')).toHaveLength(1);
    expect(db.alerts).toHaveLength(1);
    await login();
    expect(db.alerts[0].status).toBe('closed');
    expect(db.alerts[0].closedAt).toBeInstanceOf(Date);
  });

  test('unknown username never opens an alert', async () => {
    for (let i = 0; i < 6; i++) await login('ghost', 'bad');
    expect(db.alerts).toHaveLength(0);
  });

  test('audit writer never throws when the DB fails', async () => {
    const { recordAudit } = require('../src/services/audit');
    mockPrisma.auditLog.create.mockRejectedValueOnce(new Error('db down'));
    await expect(recordAudit({ action: 'auth.login', result: 'failure', userId: 1 })).resolves.toBeUndefined();
    expect((await login()).status).toBe(200);
  });
});
