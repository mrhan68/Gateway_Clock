const { verifyAccessToken } = require('../services/tokens');

/**
 * FSD §5 BE-05 — authentication is closed by default.
 * It can only be switched off with an explicit REQUIRE_AUTH=false, and never in production.
 */
function isAuthDisabled() {
  return process.env.REQUIRE_AUTH === 'false' && process.env.NODE_ENV !== 'production';
}

/** Returns the signing secret, or null when it is not configured. There is no fallback. */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  return typeof secret === 'string' && secret.length > 0 ? secret : null;
}

/** Throws when the process must not start (BE-05: missing JWT_SECRET). */
function assertAuthConfig() {
  if (!getJwtSecret()) {
    throw new Error('JWT_SECRET is not set — refusing to start (FSD BE-05)');
  }
}

function authenticate(req, res, next) {
  if (isAuthDisabled()) {
    return next();
  }

  const token = req.cookies?.token || req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  const secret = getJwtSecret();
  if (!secret) {
    return res.status(500).json({ error: 'Server misconfiguration: JWT_SECRET is missing' });
  }

  try {
    req.user = verifyAccessToken(token, secret);
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

module.exports = { authenticate, isAuthDisabled, getJwtSecret, assertAuthConfig };
