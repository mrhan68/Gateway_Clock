/**
 * Central configuration for the backend.
 */
require('dotenv').config();

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

/** Exact origins from ALLOWED_ORIGIN (comma separated). '*' and blanks are not origins. */
function configuredOrigins() {
  return String(process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*');
}

/**
 * Exact-match origin check (no suffix matching).
 * Production: only configured origins. Elsewhere with ALLOWED_ORIGIN unset: localhost / 127.0.0.1 on any port too.
 */
function isOriginAllowed(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  const list = configuredOrigins();
  if (list.includes(origin)) return true;
  if (!isProduction() && list.length === 0) return LOCAL_ORIGIN.test(origin);
  return false;
}

module.exports = {
  port: process.env.PORT || 3000,
  mqttPort: process.env.MQTT_PORT || 1883,
  databaseUrl: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/smartclock',
  jwtSecret: process.env.JWT_SECRET, // no default — FSD BE-05
  gatewayKey: process.env.GATEWAY_KEY || 'dev-gateway-key-change-me',
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  configuredOrigins,
  isOriginAllowed,
  jwtIssuer: () => process.env.JWT_ISSUER || 'smartclock-backend',
  jwtAudience: () => process.env.JWT_AUDIENCE || 'smartclock-web',
  ACCESS_TOKEN_TTL_S: 30 * 60,
  REFRESH_TOKEN_TTL_S: 7 * 24 * 60 * 60
};
