/**
 * Smart Clock Gateway Backend — Express Application
 *
 * This server provides:
 * 1. REST API for the Web App (manages gateways, devices, schedules, rules, events)
 * 2. Sync API for the ESP32 Gateway (pull config, push events)
 * 3. Embedded MQTT broker (aedes) for real-time device communication
 *
 * Deployment: Render (Docker)
 * Database: Aiven PostgreSQL
 */
const express = require('express');
const cookieParser = require('cookie-parser');
const { authenticate, assertAuthConfig } = require('./middleware/auth');
const cors = require('cors');
const http = require('http');
const config = require('./config');
const { errorHandler } = require('./middleware/errorHandler');
const mqttBroker = require('./mqtt/broker');
const telemetryRetention = require('./jobs/telemetryRetention');
const eventLogRetention = require('./jobs/eventLogRetention');
const alertService = require('./services/alerts');

// ─── Routes ───
const gatewayRoutes = require('./routes/gateways');
const deviceRoutes = require('./routes/devices');
const scheduleRoutes = require('./routes/schedules');
const ruleRoutes = require('./routes/rules');
const eventRoutes = require('./routes/events');
const telemetryRoutes = require('./routes/telemetry');
const memberRoutes = require('./routes/members');
const alertRoutes = require('./routes/alerts');
const accountRoutes = require('./routes/account');
const auditRoutes = require('./routes/audit');

const app = express();
app.set('trust proxy', 1); // Render single-hop reverse proxy (required by express-rate-limit for X-Forwarded-For)

// ─── Middleware ───
// CORS: exact configured origins only (see config.isOriginAllowed); no suffix matching, never reflect-any.
if (config.isProduction() && config.configuredOrigins().length === 0) {
  console.warn('[CORS] ALLOWED_ORIGIN is unset/empty/* in production: no cross-origin caller is allowed');
}
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || config.isOriginAllowed(origin)),
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Auth routes
app.use('/auth', require('./routes/auth'));

// Logging (dev only)
if (config.nodeEnv === 'development') {
  app.use(require('morgan')('dev'));
}

// ─── Health & Root check ───
app.get('/', (req, res) => {
  res.json({
    service: 'Smart Clock Gateway Backend API',
    status: 'online',
    version: '1.6.0',
    health: '/health',
    gateways: '/api/v1/gateways',
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── API Routes ───
// Web App routes (require JWT in production)
app.use('/api/v1/gateways', authenticate, gatewayRoutes);
app.use('/api/v1/gateways', authenticate, deviceRoutes);
app.use('/api/v1/gateways', authenticate, scheduleRoutes);
app.use('/api/v1/gateways', authenticate, ruleRoutes);
app.use('/api/v1/gateways', authenticate, eventRoutes);
app.use('/api/v1/gateways', authenticate, telemetryRoutes);
app.use('/api/v1/gateways/:gateway_id', authenticate, memberRoutes);
app.use('/api/v1/gateways/:gateway_id', authenticate, alertRoutes.gatewayRouter || alertRoutes);
app.use('/api/v1/alerts', authenticate, alertRoutes);
app.use('/api/v1/account', authenticate, accountRoutes);
app.use('/api/v1/audit-log', authenticate, auditRoutes);

// ─── Error handler (must be last) ───
app.use(errorHandler);

// ─── Start server ───
async function startServer() {
  try {
    // FSD BE-05: refuse to start without a JWT secret (checked before touching the DB)
    assertAuthConfig();

    // Verify DB connection
    const prisma = require('./config/prisma');
    await prisma.$connect();
    console.log('[DB] Connected to PostgreSQL');

    // Start HTTP server
    const server = http.createServer(app);
    server.listen(config.port, () => {
      console.log(`[HTTP] REST API listening on port ${config.port}`);
      console.log(`[HTTP] Health check: http://localhost:${config.port}/health`);
    });

    // Start MQTT broker
    await mqttBroker.startBroker(config.mqttPort);

    // FSD BE-13: telemetry retention
    telemetryRetention.startTelemetryRetention();
    if (config.nodeEnv !== 'test') {
      eventLogRetention.startEventRetentionJob();
      alertService.startAlertMonitor();
    }

    // Graceful shutdown
    process.on('SIGTERM', async () => {
      console.log('[SERVER] SIGTERM received, shutting down...');
      alertService.stopAlertMonitor();
      await mqttBroker.stopBroker();
      await prisma.$disconnect();
      server.close(() => process.exit(0));
    });

    process.on('SIGINT', async () => {
      console.log('[SERVER] SIGINT received, shutting down...');
      alertService.stopAlertMonitor();
      await mqttBroker.stopBroker();
      await prisma.$disconnect();
      server.close(() => process.exit(0));
    });

  } catch (err) {
    console.error('[STARTUP] Failed to start server:', err);
    process.exit(1);
  }
}

// Only start if run directly (not in tests)
if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
