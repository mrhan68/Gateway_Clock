/**
 * Access tokens (JWT HS256, iss + aud pinned, 30 min) and refresh tokens
 * (opaque, stored only as SHA-256, rotated on use, family revoked on reuse).
 */
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const prisma = require('../config/prisma');
const config = require('../config');

const ACCESS_TTL_S = config.ACCESS_TOKEN_TTL_S;
const REFRESH_TTL_S = config.REFRESH_TOKEN_TTL_S;
const REFRESH_COOKIE = 'refresh_token';
const REFRESH_PATH = '/auth';

function signAccessToken(user, secret) {
  return jwt.sign({ id: user.id, username: user.username }, secret, {
    algorithm: 'HS256',
    expiresIn: ACCESS_TTL_S,
    issuer: config.jwtIssuer(),
    audience: config.jwtAudience()
  });
}

/** Throws when the token is invalid, expired, or not HS256 / wrong issuer / wrong audience. */
function verifyAccessToken(token, secret) {
  return jwt.verify(token, secret, {
    algorithms: ['HS256'],
    issuer: config.jwtIssuer(),
    audience: config.jwtAudience()
  });
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

/** Creates a refresh token row; returns the raw value (never stored). */
async function issueRefreshToken(userId, familyId) {
  const raw = crypto.randomBytes(32).toString('base64url');
  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(raw),
      familyId: familyId || crypto.randomUUID(),
      expiresAt: new Date(Date.now() + REFRESH_TTL_S * 1000)
    }
  });
  return raw;
}

async function revokeFamily(familyId) {
  await prisma.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}

/**
 * Rotates a presented refresh token.
 * Returns { ok:true, userId, token } or { ok:false, reason }.
 * Presenting an already revoked (rotated) token revokes its whole family.
 */
async function rotateRefreshToken(raw) {
  if (typeof raw !== 'string' || !raw) return { ok: false, reason: 'missing' };
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(raw) } });
  if (!row) return { ok: false, reason: 'unknown' };
  if (row.revokedAt) {
    await revokeFamily(row.familyId);
    return { ok: false, reason: 'reused', userId: row.userId };
  }
  if (new Date(row.expiresAt).getTime() <= Date.now()) return { ok: false, reason: 'expired' };

  // Atomic claim: only one concurrent request can revoke the live token.
  const claimed = await prisma.refreshToken.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  if (!claimed || claimed.count !== 1) {
    await revokeFamily(row.familyId);
    return { ok: false, reason: 'reused', userId: row.userId };
  }
  const token = await issueRefreshToken(row.userId, row.familyId);
  return { ok: true, userId: row.userId, token };
}

/** Revokes the presented token. Returns its userId, or null when unknown. */
async function revokeRefreshToken(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const hash = hashToken(raw);
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hash } });
  if (!row) return null;
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hash, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  return row.userId;
}

function cookieHeader(value, maxAgeS) {
  const parts = [`${REFRESH_COOKIE}=${value}`, `Path=${REFRESH_PATH}`, `Max-Age=${maxAgeS}`, 'HttpOnly'];
  if (config.isProduction()) parts.push('Secure', 'SameSite=None', 'Partitioned');
  else parts.push('SameSite=Lax');
  return parts.join('; ');
}

function setRefreshCookie(res, raw) {
  res.append('Set-Cookie', cookieHeader(raw, REFRESH_TTL_S));
}

function clearRefreshCookie(res) {
  res.append('Set-Cookie', cookieHeader('', 0));
}

/** Legacy compatibility cookie holding the access token (lifetime <= access token). */
function setAccessCookie(res, token) {
  res.cookie('token', token, { httpOnly: true, sameSite: 'strict', maxAge: ACCESS_TTL_S * 1000 });
}

module.exports = {
  ACCESS_TTL_S, REFRESH_TTL_S, REFRESH_COOKIE,
  signAccessToken, verifyAccessToken, hashToken,
  issueRefreshToken, rotateRefreshToken, revokeRefreshToken,
  setRefreshCookie, clearRefreshCookie, setAccessCookie
};
