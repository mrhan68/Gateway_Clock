const express = require('express');
const crypto = require('crypto');
const prisma = require('../config/prisma');
const { getJwtSecret } = require('../middleware/auth');
const { createError } = require('../middleware/errorHandler');
const tokens = require('../services/tokens');
const { recordAudit } = require('../services/audit');
const config = require('../config');
const router = express.Router();

function verifyPassword(stored, provided) {
  if (!stored || !provided) return false;
  // Format salt:scrypt_hash (preferred secure salted hash)
  if (stored.includes(':')) {
    const [salt, key] = stored.split(':');
    if (salt && key) {
      try {
        const derived = crypto.scryptSync(provided, salt, 64);
        const keyBuf = Buffer.from(key, 'hex');
        if (derived.length === keyBuf.length) {
          return crypto.timingSafeEqual(derived, keyBuf);
        }
      } catch {
        return false;
      }
    }
  }
  // Format SHA-256 (64 hex characters)
  if (stored.length === 64 && /^[0-9a-fA-F]+$/.test(stored)) {
    const hash = crypto.createHash('sha256').update(provided).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(hash, 'hex'));
  }
  // Constant-time fallback for legacy strings
  const bStored = Buffer.from(stored);
  const bProvided = Buffer.from(provided);
  if (bStored.length !== bProvided.length) return false;
  return crypto.timingSafeEqual(bStored, bProvided);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Issues the access token + cookies; a refresh-token failure must not block the login itself. */
async function startSession(res, user, secret) {
  const accessToken = tokens.signAccessToken(user, secret);
  tokens.setAccessCookie(res, accessToken);
  try {
    tokens.setRefreshCookie(res, await tokens.issueRefreshToken(user.id));
  } catch (err) {
    console.error('[auth] refresh token not issued:', err && err.message);
  }
  return accessToken;
}

function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email || null };
}

function requireAllowedOrigin(req, _res, next) {
  const origin = req.headers.origin;
  if (origin !== undefined && !config.isOriginAllowed(origin)) {
    return next(createError('FORBIDDEN', 'Origin not allowed'));
  }
  return next();
}

const rateLimit = require('express-rate-limit');

// Rate limiting for auth routes: max 20 attempts per 15 minutes per IP
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Quá nhiều lần thử xác thực. Vui lòng thử lại sau 15 phút.' }
});

router.post('/login', authLimiter, async (req, res, next) => {
  const body = req.body;
  if (!isPlainObject(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
    return res.status(400).json({ error: 'Yêu cầu tên đăng nhập và mật khẩu' });
  }
  const { username, password } = body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Yêu cầu tên đăng nhập và mật khẩu' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user || !verifyPassword(user.passwordHash, password)) {
      await recordAudit({ req, userId: user ? user.id : null, username, action: 'auth.login', result: 'failure' });
      return res.status(401).json({ error: 'Tên đăng nhập hoặc mật khẩu không chính xác' });
    }

    const secretToUse = getJwtSecret();
    if (!secretToUse) {
      console.error('[FATAL SECURITY ERROR] JWT_SECRET is not configured');
      return res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET environment variable is missing' });
    }
    const token = await startSession(res, user, secretToUse);
    await recordAudit({ req, userId: user.id, username: user.username, action: 'auth.login', result: 'success' });
    return res.json({ access_token: token, user: publicUser(user) });
  } catch (err) {
    console.error('[auth/login] failed:', err);
    return next(createError('INTERNAL_ERROR'));
  }
});

router.post('/register', authLimiter, async (req, res, next) => {
  const body = req.body;
  if (!isPlainObject(body) || typeof body.username !== 'string' || typeof body.password !== 'string') {
    return res.status(400).json({ error: 'Yêu cầu tên đăng nhập và mật khẩu' });
  }
  const { username, password, email, consent } = body;
  if (consent !== undefined && consent !== true) {
    return res.status(400).json({ error: 'Cần đồng ý chính sách quyền riêng tư (consent phải là true)' });
  }
  if (email !== undefined && email !== null && typeof email !== 'string') {
    return res.status(400).json({ error: 'Email không hợp lệ' });
  }
  if (!username || !password) {
    return res.status(400).json({ error: 'Yêu cầu tên đăng nhập và mật khẩu' });
  }
  if (username.length < 3) {
    return res.status(400).json({ error: 'Tên đăng nhập tối thiểu 3 ký tự' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Mật khẩu tối thiểu 6 ký tự' });
  }

  try {
    const existing = await prisma.user.findUnique({ where: { username } });
    if (existing) {
      return res.status(409).json({ error: 'Tên đăng nhập đã tồn tại' });
    }

    const passwordHash = hashPassword(password);
    const user = await prisma.user.create({
      data: {
        username: username.trim(),
        email: email ? email.trim() : null,
        passwordHash,
        ...(consent === true ? { consentAt: new Date() } : {})
      }
    });

    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
      return res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET environment variable is missing' });
    }
    const token = await startSession(res, user, jwtSecret);
    await recordAudit({ req, userId: user.id, username: user.username, action: 'auth.register', result: 'success' });
    return res.status(201).json({ access_token: token, user: publicUser(user) });
  } catch (err) {
    if (err && err.code === 'P2002') {
      // Unique constraint: a concurrent registration took the username between the check and the insert
      return res.status(409).json({ error: 'Tên đăng nhập đã tồn tại' });
    }
    console.error('[auth/register] failed:', err);
    return next(createError('INTERNAL_ERROR'));
  }
});

router.get('/me', async (req, res, next) => {
  const token = req.cookies?.token || req.headers.authorization?.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: 'Chưa xác thực' });
  }

  const jwtSecret = getJwtSecret();
  if (!jwtSecret) {
    return res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET environment variable is missing' });
  }
  let decoded;
  try {
    decoded = tokens.verifyAccessToken(token, jwtSecret);
  } catch {
    return res.status(401).json({ error: 'Token không hợp lệ hoặc đã hết hạn' });
  }
  if (!decoded || typeof decoded !== 'object' || decoded.id === undefined || decoded.id === null) {
    return res.status(401).json({ error: 'Token không hợp lệ hoặc đã hết hạn' });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, username: true, email: true, createdAt: true }
    });
    if (!user) {
      return res.status(401).json({ error: 'Không tìm thấy người dùng' });
    }
    return res.json({ user });
  } catch (err) {
    console.error('[auth/me] failed:', err);
    return next(createError('INTERNAL_ERROR'));
  }
});

router.post('/refresh', requireAllowedOrigin, async (req, res, next) => {
  try {
    const result = await tokens.rotateRefreshToken(req.cookies && req.cookies[tokens.REFRESH_COOKIE]);
    if (!result.ok) {
      tokens.clearRefreshCookie(res);
      return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn' });
    }
    const secret = getJwtSecret();
    if (!secret) {
      return res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET environment variable is missing' });
    }
    const user = await prisma.user.findUnique({ where: { id: result.userId } });
    if (!user) {
      tokens.clearRefreshCookie(res);
      return res.status(401).json({ error: 'Không tìm thấy người dùng' });
    }
    const accessToken = tokens.signAccessToken(user, secret);
    tokens.setAccessCookie(res, accessToken);
    tokens.setRefreshCookie(res, result.token);
    return res.json({ access_token: accessToken, user: publicUser(user) });
  } catch (err) {
    console.error('[auth/refresh] failed:', err);
    return next(createError('INTERNAL_ERROR'));
  }
});

router.post('/logout', requireAllowedOrigin, async (req, res, next) => {
  try {
    const userId = await tokens.revokeRefreshToken(req.cookies && req.cookies[tokens.REFRESH_COOKIE]);
    tokens.clearRefreshCookie(res);
    res.clearCookie('token');
    if (userId != null) {
      await recordAudit({ req, userId, action: 'auth.logout', result: 'success' });
    }
    return res.status(204).end();
  } catch (err) {
    console.error('[auth/logout] failed:', err);
    return next(createError('INTERNAL_ERROR'));
  }
});

module.exports = router;
module.exports.verifyPassword = verifyPassword;
module.exports.hashPassword = hashPassword;
