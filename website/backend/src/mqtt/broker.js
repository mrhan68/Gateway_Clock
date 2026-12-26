const mqtt = require('mqtt');
const prisma = require('../config/prisma');
const crypto = require('crypto');
const {
  ALIAS_TO_RELAY,
  RELAY_TO_ALIAS,
  DEFAULT_ACTUATOR_NAMES,
  resolveRelayTargets,
  recordPendingCommand,
  consumePendingCommand
} = require('./relayAliases');
const alerts = require('../services/alerts');
const { ensureGatewayRelays } = require('../services/gatewayRelays');
const {
  LIMITS: TELEMETRY_LIMITS,
  isValidDeviceId,
  checkValue,
  checkTimestamp,
  parseTimestamp
} = require('../validation/telemetry');

let mqttClient = null;
let isRunning = false;
let persistentSession = false;
let stopping = null;
let mqttMsgQueue = Promise.resolve();
let closing = false;
let accepting = true; // false: QoS 1 messages are left unacknowledged, for the next connection
let redeliveryTimer = null;
let handledMessages = new Map(); // packet id -> message, for redeliveries whose PUBACK was lost
const batchFailures = new Map(); // hash of a batch -> failures without a known reason

// EMQX Serverless drops an MQTT 3.x session after a fixed 2 hours; an MQTT 5 client asks for its own
// expiry. The broker may grant less (reported in CONNACK).
const SESSION_EXPIRY_S = 7 * 24 * 3600;
const STOP_TIMEOUT_MS = 8000; // Render allows 30 s between SIGTERM and SIGKILL
// A batch that cannot be stored is retried, then left unacknowledged together with everything behind it; the
// broker resends them after a reconnect.
const STORE_RETRY = { delaysMs: [1000, 3000], reconnectMs: 30000 };
const HANDLED_MESSAGES_MAX = 200;
// How often a batch may fail for no known reason, while the database answers, before its rows are dropped.
const MAX_UNEXPLAINED_FAILURES = 3;
const LIVE_TELEMETRY_TOPIC = 'gateway/+/telemetry/#';
const BATCH_TELEMETRY_TOPIC = 'gateway/+/telemetry/batch';
const DISCOVERED_TOPIC = 'gateway/+/ble/discovered';

const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

function defaultHysteresisForSensor(sensorDeviceId) {
  return String(sensorDeviceId || '').toLowerCase().includes('hum') ? 2.0 : 1.5;
}

const VALID_METRICS = ['temperature', 'humidity'];

// Same inference the firmware applies to rules without a metric: humidity when the sensor id
// contains "hum" or the normalized target is relay_3 (dehumidifier), otherwise temperature.
function inferMetricFromSensorId(sensorDeviceId, targetDeviceId) {
  if (String(sensorDeviceId || '').toLowerCase().includes('hum')) return 'humidity';
  const t = String(targetDeviceId || '').trim().toLowerCase();
  const normalized = ALIAS_TO_RELAY[t] || (t.includes('dehum') ? 'relay_3' : t);
  return normalized === 'relay_3' ? 'humidity' : 'temperature';
}

function resolveRuleMetric(metric, sensorDeviceId, targetDeviceId) {
  const m = typeof metric === 'string' ? metric.trim().toLowerCase() : '';
  return VALID_METRICS.includes(m) ? m : inferMetricFromSensorId(sensorDeviceId, targetDeviceId);
}

// ---- Discovered BLE sensors: RAM only, per gateway (GOAL-012) ----
const DISCOVERED_TTL_MS = 10 * 60 * 1000;
const DISCOVERED_MAX_PER_GATEWAY = 32;
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
// EMQX Cloud Serverless allows at most 10 subscriptions per client (fixed quota); a SUBSCRIBE over
// the quota is refused with SUBACK 128 and its topic is silently never delivered. Wildcards keep the
// backend at 9 filters. Messages the backend itself publishes that also match (device/+/command,
// config/*) fall through the dispatcher untouched.
const SUBSCRIBE_TOPICS = [
  LIVE_TELEMETRY_TOPIC,             // telemetry, telemetry/batch
  'gateway/+/device/+/+',           // device/<id>/action, device/<id>/command_ack
  'gateway/+/+/sync',               // schedule/sync, rules/sync
  'gateway/+/events',
  'gateway/+/status',
  'gateway/+/alarm',
  'gateway/+/announce',
  'gateway/+/system/factory_reset',
  DISCOVERED_TOPIC
];
// Filters used before SUBSCRIBE_TOPICS (now covered by its wildcards).
const LEGACY_SUBSCRIBE_TOPICS = [
  'gateway/+/telemetry',
  'gateway/+/telemetry/batch',
  'gateway/+/device/+/command_ack',
  'gateway/+/device/+/action',
  'gateway/+/schedule/sync',
  'gateway/+/rules/sync'
];
const discoveredStore = new Map(); // gatewayId -> Map(MAC -> entry)

function normalizeMac(mac) {
  if (typeof mac !== 'string') return null;
  const m = mac.trim().toUpperCase();
  return MAC_RE.test(m) ? m : null;
}

function purgeExpired(gatewayId) {
  const bucket = discoveredStore.get(gatewayId);
  if (!bucket) return null;
  const cutoff = Date.now() - DISCOVERED_TTL_MS;
  for (const [mac, e] of bucket) {
    if (e.lastSeenMs <= cutoff) bucket.delete(mac);
  }
  if (bucket.size === 0) {
    discoveredStore.delete(gatewayId);
    return null;
  }
  return bucket;
}

function handleBleDiscovered(gatewayId, payload) {
  try {
    if (!gatewayId) return false;
    let data = payload;
    if (Buffer.isBuffer(data)) data = data.toString();
    if (typeof data === 'string') data = JSON.parse(data);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const mac = normalizeMac(data.mac_address);
    if (!mac) return false;

    const num = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = typeof v === 'number' ? v : parseFloat(v);
      return Number.isFinite(n) ? n : null;
    };

    let bucket = purgeExpired(gatewayId);
    if (!bucket) {
      bucket = new Map();
      discoveredStore.set(gatewayId, bucket);
    }
    // re-insert so Map order == age order (oldest first)
    bucket.delete(mac);
    bucket.set(mac, {
      mac_address: mac,
      name: typeof data.name === 'string' ? data.name.slice(0, 32) : '',
      rssi: num(data.rssi),
      temperature: num(data.temperature),
      humidity: num(data.humidity),
      lastSeenMs: Date.now()
    });
    while (bucket.size > DISCOVERED_MAX_PER_GATEWAY) {
      bucket.delete(bucket.keys().next().value);
    }
    return true;
  } catch (_err) {
    return false;
  }
}

// Fresh (<10 min) discovered sensors of one gateway, minus MACs already registered for it.
async function getDiscoveredDevices(gatewayId) {
  const bucket = purgeExpired(gatewayId);
  if (!bucket) return [];
  const registered = new Set();
  try {
    if (prisma.device && typeof prisma.device.findMany === 'function') {
      const rows = await prisma.device.findMany({
        where: { gatewayId, protocol: 'ble' },
        select: { macAddress: true }
      });
      if (Array.isArray(rows)) {
        for (const r of rows) {
          const m = normalizeMac(r && r.macAddress);
          if (m) registered.add(m);
        }
      }
    }
  } catch (err) {
    console.error('[MQTT] Failed to load registered BLE devices:', err.message);
  }
  const out = [];
  for (const e of bucket.values()) {
    if (registered.has(e.mac_address)) continue;
    out.push({
      mac_address: e.mac_address,
      name: e.name,
      rssi: e.rssi,
      temperature: e.temperature,
      humidity: e.humidity,
      last_seen: new Date(e.lastSeenMs).toISOString()
    });
  }
  return out;
}

function isValidImei(imei) {
  if (typeof imei !== 'string' || !/^\d{15}$/.test(imei)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = imei.charCodeAt(i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d >= 10) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function parseFiniteNumber(val) {
  if (val === undefined || val === null || val === '') return undefined;
  const num = typeof val === 'number' ? val : parseFloat(val);
  return Number.isFinite(num) ? num : undefined;
}

async function runInTransaction(fn) {
  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(async (tx) => fn(tx));
  }
  return fn(prisma);
}

function repeatDaysToIndices(repeatDays) {
  if (!repeatDays) return [];
  if (Array.isArray(repeatDays)) {
    if (repeatDays.length === 7 && repeatDays.every((v) => typeof v === 'boolean')) {
      return repeatDays.reduce((acc, enabled, idx) => {
        if (enabled) acc.push(idx);
        return acc;
      }, []);
    }
    return repeatDays
      .map((d) => (typeof d === 'number' ? d : DAY_NAMES.indexOf(String(d).trim().toUpperCase())))
      .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx <= 6);
  }
  return String(repeatDays)
    .split(',')
    .map((d) => DAY_NAMES.indexOf(d.trim().toUpperCase()))
    .filter((idx) => idx >= 0);
}

function normalizeRepeatDaysString(repeatDays, fallbackIndicesOrMask) {
  const fromBoolOrMask = (arr) => {
    const names = [];
    for (let i = 0; i < 7 && i < arr.length; i++) {
      if (arr[i] === true || arr[i] === 1) names.push(DAY_NAMES[i]);
    }
    return names.length > 0 ? names.join(',') : null;
  };

  if (typeof repeatDays === 'string') {
    const tokens = repeatDays
      .split(',')
      .map((d) => d.trim().toUpperCase())
      .filter((d) => DAY_NAMES.includes(d));
    if (tokens.length > 0) return tokens.join(',');
  } else if (Array.isArray(repeatDays)) {
    if (repeatDays.length === 7 && repeatDays.every((v) => typeof v === 'boolean')) {
      return fromBoolOrMask(repeatDays);
    }
    const tokens = repeatDays
      .map((d) => (typeof d === 'number' ? DAY_NAMES[d] : String(d).trim().toUpperCase()))
      .filter((d) => DAY_NAMES.includes(d));
    if (tokens.length > 0) return tokens.join(',');
  }

  if (Array.isArray(fallbackIndicesOrMask)) {
    if (fallbackIndicesOrMask.length === 7 && fallbackIndicesOrMask.every((v) => v === 0 || v === 1 || typeof v === 'boolean')) {
      return fromBoolOrMask(fallbackIndicesOrMask);
    }
    const tokens = fallbackIndicesOrMask
      .map((d) => (typeof d === 'number' ? DAY_NAMES[d] : String(d).trim().toUpperCase()))
      .filter((d) => DAY_NAMES.includes(d));
    if (tokens.length > 0) return tokens.join(',');
  }

  return null;
}

function mapRelayToFriendlyAlias(deviceId) {
  if (!deviceId) return null;
  const trimmed = String(deviceId).trim();
  if (!trimmed) return null;
  if (trimmed === 'office_ac_relay' || trimmed === 'relay_ch4') return 'aux_01';
  return RELAY_TO_ALIAS[trimmed] || trimmed;
}

function normalizeConditionType(cond) {
  const c = String(cond || '').trim().toLowerCase();
  if (c === '>' || c === 'gt') return 'gt';
  if (c === '<' || c === 'lt') return 'lt';
  if (c === '=' || c === '==' || c === 'eq') return 'eq';
  return 'gt';
}

function parseJsonPayload(payload) {
  return typeof payload === 'string' ? JSON.parse(payload) : payload;
}

const LIVE_WINDOW_MS = 10 * 1000;

/**
 * When a gateway message happened. Messages kept by the broker while this server slept arrive hours late
 * and must keep the gateway's time. A live one keeps the receipt time, which is finer than whole seconds.
 * A missing or impossible time (old firmware sends its uptime) also falls back to the receipt time.
 */
function eventTime(ts, now) {
  const sent = parseTimestamp(ts);
  if (!sent || checkTimestamp(sent, now)) return now;
  return now - sent <= LIVE_WINDOW_MS ? now : sent; // also covers a gateway clock running ahead
}

async function upsertActuatorRecord(gatewayId, id, updateData, now, numericVal) {
  const res = await prisma.device.updateMany({
    where: { gatewayId, deviceId: id },
    data: updateData
  });
  if (res && res.count === 0) {
    try {
      await prisma.device.create({
        data: {
          gatewayId,
          deviceId: id,
          name: DEFAULT_ACTUATOR_NAMES[id] || id,
          deviceType: 'actuator',
          protocol: 'mqtt',
          status: 'online',
          lastSeen: now,
          ...(numericVal !== undefined ? { lastValue: numericVal } : {})
        }
      });
    } catch (err) {
      if (err && err.code === 'P2002') {
        await prisma.device.updateMany({
          where: { gatewayId, deviceId: id },
          data: updateData
        });
      } else {
        throw err;
      }
    }
  }
}

async function syncActuatorState(gatewayId, deviceId, arg3, arg4) {
  let now;
  let numericVal;
  if (arg3 instanceof Date) {
    now = arg3;
    numericVal = typeof arg4 === 'number'
      ? arg4
      : (String(arg4 || '').trim().toUpperCase() === 'ON'
        ? 1
        : String(arg4 || '').trim().toUpperCase() === 'OFF'
          ? 0
          : undefined);
  } else {
    now = arg4 instanceof Date ? arg4 : new Date();
    const normState = typeof arg3 === 'string' ? arg3.trim().toUpperCase() : arg3;
    numericVal = (normState === 'ON' || normState === 1 || normState === true)
      ? 1
      : (normState === 'OFF' || normState === 0 || normState === false)
        ? 0
        : undefined;
  }

  const { primary, optionalLegacy } = resolveRelayTargets(deviceId);
  const updateData = {
    status: 'online',
    lastSeen: now
  };
  if (numericVal !== undefined) {
    updateData.lastValue = numericVal;
  }

  await Promise.all([
    ...primary.map((id) => upsertActuatorRecord(gatewayId, id, updateData, now, numericVal)),
    ...optionalLegacy.map((id) =>
      prisma.device.updateMany({
        where: { gatewayId, deviceId: id },
        data: updateData
      })
    )
  ]);
}

async function startBroker() {
  if (isRunning) return;
  const brokerUri = process.env.MQTT_URI || 'mqtts://localhost:8883';
  const username = process.env.MQTT_USER || '';
  const password = process.env.MQTT_PASS || '';

  console.log(`[MQTT] Connecting to external broker: ${brokerUri}`);

  // FSD BE-10: a fixed clientId with a persistent session lets the broker keep QoS 1
  // messages while Render sleeps. Without MQTT_CLIENT_ID (local dev) use a random id and a
  // clean session, so a local backend never takes over the production session.
  const fixedClientId = (process.env.MQTT_CLIENT_ID || '').trim();
  if (!fixedClientId && process.env.NODE_ENV === 'production') {
    console.warn('[MQTT] MQTT_CLIENT_ID is not set: gateway events sent while this server sleeps are lost');
  }
  persistentSession = Boolean(fixedClientId);
  mqttClient = mqtt.connect(brokerUri, {
    username,
    password,
    clientId: fixedClientId || 'backend_' + crypto.randomBytes(4).toString('hex'),
    clean: !fixedClientId,
    ...(fixedClientId
      ? { protocolVersion: 5, properties: { sessionExpiryInterval: SESSION_EXPIRY_S } }
      : {})
  });

  mqttClient.on('connect', (connack) => {
    console.log('[MQTT] Connected to external broker');
    if (persistentSession && connack) {
      const granted = connack.properties && connack.properties.sessionExpiryInterval;
      console.log(`[MQTT] Session ${connack.sessionPresent ? 'resumed' : 'new (nothing was kept)'}, ` +
        `kept for ${granted ?? SESSION_EXPIRY_S} s while offline`);
    }
    isRunning = true;
    // A persistent session (fixed clientId) still holds the pre-wildcard filters; drop them first so
    // the new filters fit in the broker's 10-subscription quota.
    if (typeof mqttClient.unsubscribe === 'function') mqttClient.unsubscribe(LEGACY_SUBSCRIBE_TOPICS);
    for (const t of SUBSCRIBE_TOPICS) mqttClient.subscribe(t, { qos: 1 });
  });

  // A SUBACK code of 128 or more (MQTT 5 has several) means the broker refused a subscription,
  // e.g. over its per-client quota.
  mqttClient.on('packetreceive', (pkt) => {
    if (pkt && pkt.cmd === 'connack') {
      if (!pkt.sessionPresent) handledMessages.clear(); // a new session numbers its messages from the start
      if (!closing) accepting = true;
    }
    if (pkt && pkt.cmd === 'suback' && Array.isArray(pkt.granted) && pkt.granted.some((c) => c >= 128)) {
      console.error('[MQTT] Broker refused a subscription (SUBACK >= 128):', JSON.stringify(pkt.granted));
    }
  });

  closing = false;
  accepting = true;
  handledMessages = new Map();
  mqttMsgQueue = Promise.resolve();
  // The library sends the PUBACK when this callback runs, right after emitting 'message'. Waiting for the
  // queue means a message is acknowledged only once it is handled; with an error it is not acknowledged,
  // stays in the broker's session and is delivered again on the next connect (FSD BE-10).
  mqttClient.handleMessage = (packet, callback) => {
    if (!accepting) return callback(new Error('left for the next connection'));
    return mqttMsgQueue.then((stored) => {
      if (stored === false && persistentSession) {
        requestRedelivery();
        return callback(new Error('not stored'));
      }
      rememberHandled(packet);
      return callback();
    });
  };
  mqttClient.on('message', (topic, message, packet) => {
    if (!accepting) return;
    if (packet && packet.dup) {
      // A copy of a message that is still being handled when it arrives is recognised once that one is done.
      mqttMsgQueue = mqttMsgQueue.then(() => (wasHandled(packet) ? undefined : dispatch(topic, message)));
    } else {
      mqttMsgQueue = mqttMsgQueue.then(() => dispatch(topic, message));
    }
  });

  mqttClient.on('error', (err) => {
    console.error('[MQTT] Connection error:', err.message);
  });
}

/**
 * Route one message to its handler. Resolves to false only when a batch could not be stored.
 * A handler must not wait for the broker to acknowledge something it publishes: the client reads nothing
 * more from the link until this resolves, so that acknowledgement would never arrive and ingest would stop.
 */
async function dispatch(topic, message) {
  const payload = message.toString();
  try {
    const parts = topic.split('/');
    if (parts.length >= 3 && parts[0] === 'gateway') {
      const gatewayId = parts[1];
      const action = parts[2];

      if (action === 'telemetry') {
        if (parts.length > 3 && parts[3] === 'batch') return await handleTelemetryBatch(gatewayId, payload);
        await handleTelemetry(gatewayId, payload);
      } else if (action === 'events') {
        await handleEvents(gatewayId, payload);
      } else if (action === 'status') {
        await handleGatewayStatus(gatewayId, payload);
      } else if (action === 'alarm') {
        await handleAlarmEvent(gatewayId, payload);
      } else if (action === 'schedule' && parts.length > 3 && parts[3] === 'sync') {
        await handleScheduleSyncFromGateway(gatewayId, payload);
      } else if (action === 'rules' && parts.length > 3 && parts[3] === 'sync') {
        await handleRulesSyncFromGateway(gatewayId, payload);
      } else if (action === 'announce') {
        await handleGatewayAnnounce(gatewayId, payload);
      } else if (action === 'system' && parts[3] === 'factory_reset') {
        await handleGatewayFactoryReset(gatewayId, payload);
      } else if (action === 'ble' && parts.length === 4 && parts[3] === 'discovered') {
        handleBleDiscovered(gatewayId, payload);
      } else if (action === 'device' && parts.length >= 5) {
        const deviceId = parts[3];
        if (parts[4] === 'command_ack') {
          await handleCommandAck(gatewayId, deviceId, payload);
        } else if (parts[4] === 'action') {
          await handleDeviceAction(gatewayId, deviceId, payload);
        }
      }
    }
  } catch (err) {
    console.error('[MQTT] Unhandled message queue error:', err.message);
  }
  return undefined;
}

const messageKey = (packet) => `${packet.topic}\u0000${packet.payload}`;

function rememberHandled(packet) {
  if (!packet || packet.qos !== 1) return;
  handledMessages.delete(packet.messageId);
  handledMessages.set(packet.messageId, messageKey(packet));
  if (handledMessages.size > HANDLED_MESSAGES_MAX) handledMessages.delete(handledMessages.keys().next().value);
}

function wasHandled(packet) {
  return handledMessages.get(packet.messageId) === messageKey(packet);
}

/**
 * Stop taking messages now and drop the link a little later: on the next connection the broker resends all
 * that was left unacknowledged. Only the link is dropped; the library reconnects by itself and keeps its own
 * unacknowledged publishes.
 */
function requestRedelivery() {
  accepting = false;
  if (redeliveryTimer) return;
  redeliveryTimer = setTimeout(() => {
    redeliveryTimer = null;
    if (accepting || closing || !mqttClient || !mqttClient.stream) return; // already reconnected, or stopping
    console.warn('[MQTT] Reconnecting to receive the unstored messages again');
    mqttClient.stream.destroy();
  }, STORE_RETRY.reconnectMs);
}

/** Test hook: shorter waits. */
function setStoreRetry(options) {
  Object.assign(STORE_RETRY, options);
}

/** Call the alert service without ever letting it break ingest. */
async function notifyAlerts(fnName, ...args) {
  try {
    if (alerts && typeof alerts[fnName] === 'function') await alerts[fnName](...args);
  } catch (err) {
    console.error(`[MQTT] alerts.${fnName} failed:`, err && err.message);
  }
}

/** Numeric value for MQTT payloads: numbers and numeric strings; undefined when absent. */
function mqttNumber(val) {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'number') return val;
  if (typeof val === 'string' && val.trim() !== '') return Number(val);
  return NaN;
}

/**
 * Check one measurement; returns the numeric value or undefined (absent or rejected, rejection logged).
 * Second element tells whether it was rejected.
 */
function checkMeasurement(gatewayId, devId, unit, raw) {
  const val = mqttNumber(raw);
  if (val === undefined) return { value: undefined, rejected: false };
  const err = checkValue(unit, val);
  if (err) {
    console.warn(`[MQTT] Rejected ${unit} measurement from ${gatewayId}/${String(devId).slice(0, 32)}: ${err}`);
    return { value: undefined, rejected: true };
  }
  return { value: val, rejected: false };
}

async function handleTelemetry(gatewayId, payload) {
  try {
    const data = parseJsonPayload(payload);
    const now = new Date();
    const gwUpdateOp = prisma.gateway.updateMany({
      where: { id: gatewayId },
      data: {
        lastSeen: now,
        status: 'online'
      }
    });

    const devId = data && data.device_id;
    const rawTemp = data && (data.temperature !== undefined ? data.temperature : data.temp);
    const rawHum = data && (data.humidity !== undefined ? data.humidity : data.hum);

    if (!devId || (rawTemp === undefined && rawHum === undefined)) {
      await gwUpdateOp;
      return;
    }
    if (!isValidDeviceId(devId)) {
      console.warn(`[MQTT] Rejected telemetry from ${gatewayId}: invalid device_id`);
      await gwUpdateOp;
      return;
    }

    const rawTs = data.ts ?? data.timestamp;
    let recordedAt = now;
    if (rawTs !== undefined && rawTs !== null) {
      const parsed = parseTimestamp(rawTs);
      const tsErr = parsed ? checkTimestamp(parsed, now) : 'timestamp is not valid';
      if (tsErr) {
        console.warn(`[MQTT] Rejected telemetry from ${gatewayId}/${devId}: ${tsErr}`);
        await gwUpdateOp;
        return;
      }
      recordedAt = parsed;
    }

    const temp = checkMeasurement(gatewayId, devId, '°C', rawTemp).value;
    const hum = checkMeasurement(gatewayId, devId, '%', rawHum).value;

    if (temp === undefined && hum === undefined) {
      await gwUpdateOp;
      return;
    }

    const primaryVal = devId.toLowerCase().includes('hum')
      ? (hum !== undefined ? hum : temp)
      : (temp !== undefined ? temp : hum);

    const deviceOp = (async () => {
      const existing = await prisma.device.findFirst({
        where: { gatewayId, deviceId: devId }
      });
      // GOAL-011: a device_id unknown for this gateway is never auto-created.
      if (!existing) return null;
      return prisma.device.update({
        where: { id: existing.id },
        data: {
          status: 'online',
          lastSeen: now,
          lastValue: primaryVal
        }
      });
    })();

    const logs = [];
    if (temp !== undefined) {
      logs.push({ gatewayId, deviceId: devId, value: temp, unit: '°C', recordedAt });
    }
    if (hum !== undefined) {
      logs.push({ gatewayId, deviceId: devId, value: hum, unit: '%', recordedAt });
    }

    const dbOps = [gwUpdateOp, deviceOp];
    if (typeof prisma.telemetryLog.createMany === 'function') {
      dbOps.push(prisma.telemetryLog.createMany({ data: logs }));
    } else {
      dbOps.push(...logs.map((entry) => prisma.telemetryLog.create({ data: entry })));
    }

    await Promise.all(dbOps);

    // Live measurements only (not backfill): alert evaluation finishes before we resolve.
    for (const entry of logs) {
      await notifyAlerts('onTelemetry', {
        gatewayId,
        deviceId: devId,
        metric: entry.unit === '%' ? 'humidity' : 'temperature',
        value: entry.value,
        now
      });
    }
  } catch (err) {
    console.error('[MQTT] Failed to process telemetry:', err.message);
  }
}

async function handleCommandAck(gatewayId, deviceId, payload) {
  try {
    const data = parseJsonPayload(payload);
    const occurredAt = eventTime(data.executed_at, new Date());
    const msgId = data.msg_id || data.command_id || null;
    const pending = msgId ? consumePendingCommand(msgId) : null;

    let state = data.state
      ? String(data.state).trim().toUpperCase()
      : (pending && pending.state ? pending.state : null);

    if (state !== 'ON' && state !== 'OFF' && typeof data.message === 'string') {
      if (/\bturned ON\b/i.test(data.message)) state = 'ON';
      else if (/\bturned OFF\b/i.test(data.message)) state = 'OFF';
    }

    const success = Boolean(data.success);
    const errorCode = data.error_code ?? 0;
    const eventType = success
      ? 'command_ack'
      : (errorCode === 3
        ? 'safety_interlock'
        : errorCode === 4
          ? 'compressor_dwell_lock'
          : 'command_rejected');

    const parts = [`Device ${deviceId}`];
    if (state) parts.push(`state=${state}`);
    if (msgId) parts.push(`msg_id=${msgId}`);
    if (!success) {
      parts.push(`error_code=${errorCode}`);
      if (data.error || data.message) parts.push(`(${data.error || data.message})`);
    } else if (data.message) {
      parts.push(`(${data.message})`);
    }
    const messageText = `Command ${success ? 'ACK' : 'REJECTED'}: ${parts.join(' ')}`;

    const eventPayload = {
      ...data,
      device_id: deviceId,
      ...(state ? { state } : {}),
      ...(msgId ? { msg_id: msgId } : {}),
      error_code: errorCode,
      success,
      message: messageText
    };

    const eventOp = prisma.eventLog.create({
      data: {
        gatewayId,
        eventType,
        deviceId,
        payload: JSON.stringify(eventPayload),
        occurredAt
      }
    });

    if (success) {
      const numericVal = state === 'ON' ? 1 : state === 'OFF' ? 0 : undefined;
      await Promise.all([eventOp, syncActuatorState(gatewayId, deviceId, occurredAt, numericVal)]);
    } else {
      await eventOp;
    }
  } catch (err) {
    console.error('[MQTT] Failed to process command_ack:', err.message);
  }
}

async function handleDeviceAction(gatewayId, deviceId, payload) {
  try {
    const data = parseJsonPayload(payload);
    const now = new Date();
    const ruleId = data.rule_id !== undefined ? data.rule_id : data.source_rule;
    const rawAction = data.action !== undefined ? data.action : data.command;
    const action = rawAction !== undefined && rawAction !== null
      ? String(rawAction).trim().toUpperCase()
      : null;
    const status = data.status ? String(data.status).trim().toUpperCase() : 'EXECUTED';
    const occurredAt = eventTime(data.timestamp, now);

    const messageText = `Rule #${ruleId ?? '?'} ${status}: ${deviceId} -> ${action ?? 'UNKNOWN'}`;
    const eventPayload = {
      ...data,
      rule_id: ruleId ?? null,
      device_id: deviceId,
      action,
      status,
      message: messageText
    };

    const eventOp = prisma.eventLog.create({
      data: {
        gatewayId,
        eventType: 'rule_action',
        deviceId,
        payload: JSON.stringify(eventPayload),
        occurredAt
      }
    });

    if ((action === 'ON' || action === 'OFF') && status === 'EXECUTED') {
      const numericVal = action === 'ON' ? 1 : 0;
      await Promise.all([eventOp, syncActuatorState(gatewayId, deviceId, occurredAt, numericVal)]);
    } else {
      await eventOp;
    }
  } catch (err) {
    console.error('[MQTT] Failed to process device action:', err.message);
  }
}

// Load, connection and schema problems (a missing table or column after a failed deploy): the data is fine.
const TEMPORARY_DB_CODES = ['P2021', 'P2022', 'P2024', 'P2028', 'P2034', 'P2037'];

/**
 * Whose fault is a failed query?
 *  'data'      - these values can never be stored
 *  'temporary' - the database cannot do it now (down, read-only, full, missing table)
 *  'unknown'   - the error does not say
 */
function dbErrorKind(err) {
  const code = String((err && (err.code || err.errorCode)) || '');
  // InvalidArg: Prisma cannot even encode the value, so nothing was sent.
  if ((err && err.name === 'PrismaClientValidationError') || code === 'InvalidArg') return 'data';
  if (/^P2/.test(code)) return TEMPORARY_DB_CODES.includes(code) ? 'temporary' : 'data';
  if (/^P1|^E[A-Z]+$/.test(code) || (err && err.name === 'PrismaClientInitializationError')) return 'temporary';
  // Errors Prisma has no code for quote PostgreSQL's: class 22 is bad data, class 23 a broken constraint.
  const sqlState = /code: \\?"([0-9A-Z]{5})\\?"/.exec(String((err && err.message) || ''));
  if (sqlState) return /^2[23]/.test(sqlState[1]) ? 'data' : 'temporary';
  return 'unknown';
}

async function dbAnswers() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (_err) {
    return false;
  }
}

async function insertRows(data) {
  if (typeof prisma.telemetryLog.createMany === 'function') await prisma.telemetryLog.createMany({ data });
  else for (const entry of data) await prisma.telemetryLog.create({ data: entry });
}

/** The entries of `rows` that are not in the database yet. */
async function findMissing(gatewayId, rows) {
  const keyOf = (e) => `${e.deviceId}\u0000${e.unit}\u0000${new Date(e.recordedAt).getTime()}`;
  const stamped = rows.filter((r) => r.dedupe).map((r) => r.entry);
  const existing = stamped.length === 0 ? [] : await prisma.telemetryLog.findMany({
    where: {
      gatewayId,
      deviceId: { in: [...new Set(stamped.map((e) => e.deviceId))] },
      recordedAt: { in: [...new Map(stamped.map((e) => [e.recordedAt.getTime(), e.recordedAt])).values()] }
    },
    select: { deviceId: true, unit: true, recordedAt: true }
  });
  const seen = new Set(existing.map(keyOf));
  const missing = [];
  for (const { entry, dedupe } of rows) {
    if (dedupe) {
      const key = keyOf(entry);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    missing.push(entry);
  }
  return missing;
}

/**
 * Store the rows that are not stored yet, in one statement (all or nothing, so a retry cannot store a row
 * twice). If the data may be the problem, the rows go in one by one and only the refused ones are lost.
 * Throws when the batch must be sent again; with `finalTry` only if the database itself is the problem.
 * Returns { inserted, refused }.
 */
async function storeBatchRows(gatewayId, rows, finalTry) {
  if (rows.length === 0) return { inserted: 0, refused: 0 };
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await findMissing(gatewayId, rows);
      if (data.length > 0) await insertRows(data);
      return { inserted: data.length, refused: 0 };
    } catch (err) {
      const kind = dbErrorKind(err);
      const lastAttempt = closing || attempt >= STORE_RETRY.delaysMs.length;
      if (kind === 'data' || (kind === 'unknown' && lastAttempt && await dbAnswers())) {
        // P2003: the gateway row is gone, so no row of this batch can be stored.
        if (err.code === 'P2003') return { inserted: 0, refused: rows.length };
        console.error(`[MQTT] Batch from ${gatewayId} refused, storing it row by row:`, err.message);
        return storeOneByOne(gatewayId, rows, finalTry);
      }
      if (lastAttempt) throw err;
      await new Promise((resolve) => setTimeout(resolve, STORE_RETRY.delaysMs[attempt]));
    }
  }
}

async function storeOneByOne(gatewayId, rows, finalTry) {
  let inserted = 0;
  let refused = 0;
  let unexplained = null;
  for (const row of rows) {
    try {
      const data = await findMissing(gatewayId, [row]);
      if (data.length > 0) await insertRows(data);
      inserted += data.length;
    } catch (err) {
      const kind = dbErrorKind(err);
      if (kind === 'temporary' || (kind === 'unknown' && !await dbAnswers())) throw err;
      if (kind === 'unknown') unexplained = err;
      refused++;
    }
  }
  // Another row went in, so the database can write and the failed rows are at fault. Otherwise nobody knows.
  if (unexplained && inserted === 0 && !finalTry) throw unexplained;
  if (refused > 0) console.error(`[MQTT] ${refused} rows from ${gatewayId} refused by the database and dropped`);
  return { inserted, refused };
}

/** Resolves to false when the batch could not be stored (it must not be acknowledged), else undefined. */
async function handleTelemetryBatch(gatewayId, payload) {
  console.log(`[MQTT] Batch telemetry from ${gatewayId}`);
  try {
    let data = null;
    try {
      data = parseJsonPayload(payload);
    } catch (_err) {
      data = null;
    }

    const records = Array.isArray(data)
      ? data
      : (data && Array.isArray(data.records)
        ? data.records
        : (data && Array.isArray(data.batch)
          ? data.batch
          : (data && typeof data === 'object' ? [data] : [])));

    if (records.length > TELEMETRY_LIMITS.maxBatch) {
      console.error(`[MQTT] Batch from ${gatewayId} ignored: ${records.length} records exceeds ${TELEMETRY_LIMITS.maxBatch}`);
      return;
    }

    const now = new Date();
    const rows = []; // { entry, dedupe }
    const latestByDevice = new Map(); // deviceId -> newest { recordedAt, primaryVal }
    let rejectedCount = 0;
    let firstDeviceId = null;
    let firstRecordedAt = now;

    for (const rec of records) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        rejectedCount++;
        console.warn(`[MQTT] Rejected batch record from ${gatewayId}: not an object`);
        continue;
      }
      const rawDev = rec.device_id !== undefined ? rec.device_id : rec.deviceId;
      if (!isValidDeviceId(rawDev)) {
        rejectedCount++;
        console.warn(`[MQTT] Rejected batch record from ${gatewayId}: invalid device_id`);
        continue;
      }
      const devId = rawDev.trim();
      const devLower = devId.toLowerCase();
      const val = rec.val !== undefined ? rec.val : rec.value;
      const rawTemp = rec.temperature !== undefined
        ? rec.temperature
        : (rec.temp !== undefined ? rec.temp : (!devLower.includes('hum') ? val : undefined));
      const rawHum = rec.humidity !== undefined
        ? rec.humidity
        : (rec.hum !== undefined ? rec.hum : (devLower.includes('hum') ? val : undefined));

      if (mqttNumber(rawTemp) === undefined && mqttNumber(rawHum) === undefined) {
        // Nothing measurable in this record (e.g. only `uptime_s`): ignored as before, not a rejection.
        if (rawTemp !== undefined || rawHum !== undefined) rejectedCount++;
        continue;
      }

      // Timestamp: absent or uptime-stamped -> receipt time; otherwise it must be inside the window.
      const rawTs = rec.ts !== undefined
        ? rec.ts
        : (rec.timestamp !== undefined ? rec.timestamp : rec.recorded_at);
      let recordedAt = now;
      let hasExplicitTs = false;
      if (rec.uptime !== true && rawTs !== undefined && rawTs !== null) {
        const parsed = parseTimestamp(rawTs);
        const tsErr = parsed ? checkTimestamp(parsed, now) : 'timestamp is not valid';
        if (tsErr) {
          rejectedCount++;
          console.warn(`[MQTT] Rejected batch record from ${gatewayId}/${devId}: ${tsErr}`);
          continue;
        }
        recordedAt = parsed;
        hasExplicitTs = true;
      }

      const t = checkMeasurement(gatewayId, devId, '°C', rawTemp);
      const h = checkMeasurement(gatewayId, devId, '%', rawHum);
      const tempVal = t.value;
      const humVal = h.value;
      if (t.rejected) rejectedCount++;
      if (h.rejected) rejectedCount++;
      if (tempVal === undefined && humVal === undefined) continue;

      if (!firstDeviceId) {
        firstDeviceId = devId;
        firstRecordedAt = recordedAt;
      }

      // Only records with their own timestamp can be recognised as repeats; uptime/no-ts records share the
      // batch receipt time `now` and are distinct samples.
      if (tempVal !== undefined) {
        rows.push({ entry: { gatewayId, deviceId: devId, value: tempVal, unit: '°C', recordedAt }, dedupe: hasExplicitTs });
      }
      if (humVal !== undefined) {
        rows.push({ entry: { gatewayId, deviceId: devId, value: humVal, unit: '%', recordedAt }, dedupe: hasExplicitTs });
      }

      const primaryVal = devLower.includes('hum')
        ? (humVal !== undefined ? humVal : tempVal)
        : (tempVal !== undefined ? tempVal : humVal);

      const latest = latestByDevice.get(devId);
      if (!latest || recordedAt >= latest.recordedAt) latestByDevice.set(devId, { recordedAt, primaryVal });
    }

    let result;
    const failKey = crypto.createHash('sha256').update(`${gatewayId}\n${JSON.stringify(records)}`).digest('hex');
    const failures = batchFailures.get(failKey) || 0;
    try {
      result = await storeBatchRows(gatewayId, rows, failures >= MAX_UNEXPLAINED_FAILURES);
      batchFailures.delete(failKey);
    } catch (err) {
      if (dbErrorKind(err) === 'unknown' && await dbAnswers()) {
        batchFailures.set(failKey, failures + 1);
        if (batchFailures.size > HANDLED_MESSAGES_MAX) batchFailures.delete(batchFailures.keys().next().value);
      }
      console.error(`[MQTT] Batch from ${gatewayId} not stored, left for redelivery:`, err.message);
      return false;
    }
    const insertedCount = result.inserted;
    const deduplicatedCount = rows.length - result.inserted - result.refused;
    rejectedCount += result.refused;

    for (const [devId, { recordedAt, primaryVal }] of latestByDevice) {
      const existingDev = await prisma.device.findFirst({ where: { gatewayId, deviceId: devId } });
      // GOAL-011: unknown device_id -> telemetry log only, no Device row.
      if (existingDev && (!existingDev.lastSeen || recordedAt >= new Date(existingDev.lastSeen))) {
        await prisma.device.update({
          where: { id: existingDev.id },
          data: { status: 'online', lastSeen: recordedAt, lastValue: primaryVal }
        });
      }
    }

    if (prisma.eventLog && typeof prisma.eventLog.create === 'function') {
      await prisma.eventLog.create({
        data: {
          gatewayId,
          eventType: 'telemetry_batch_backfill',
          deviceId: firstDeviceId ? firstDeviceId.slice(0, 32) : null,
          payload: JSON.stringify({
            total_received: records.length,
            inserted_count: insertedCount,
            deduplicated_count: deduplicatedCount,
            rejected_count: rejectedCount
          }),
          occurredAt: firstRecordedAt
        }
      });
    }
  } catch (err) {
    console.error('[MQTT] Failed to process telemetry batch:', err.message);
  }
  return undefined;
}

async function handleEvents(gatewayId, payload) {
  try {
    const data = parseJsonPayload(payload);
    const now = new Date();
    const targetDeviceId = data.device_id || (data.relay_id !== undefined && data.relay_id !== null ? `relay_${data.relay_id}` : null);
    const occurredAt = eventTime(data.timestamp, now);
    console.log(`[MQTT] Event from ${gatewayId}:`, data);

    const eventOp = prisma.eventLog.create({
      data: {
        gatewayId,
        eventType: data.event || data.type || data.event_type || data.reason || 'relay_event',
        deviceId: targetDeviceId,
        payload: typeof payload === 'string' ? payload : JSON.stringify(data),
        occurredAt
      }
    });

    const isRelayStateChanged =
      data.type === 'relay_state_changed' ||
      data.event_type === 'relay_state_changed' ||
      data.event === 'relay_state_changed';

    if (isRelayStateChanged && targetDeviceId && data.state !== undefined) {
      await Promise.all([
        eventOp,
        syncActuatorState(gatewayId, targetDeviceId, data.state, occurredAt)
      ]);
    } else if (data.type === 'sensor_unstable') {
      await Promise.all([eventOp, notifyAlerts('onSensorUnstable', { gatewayId, event: data, now })]);
    } else {
      await eventOp;
    }
  } catch (err) {
    console.error('[MQTT] Failed to process event:', err.message);
  }
}

async function handleGatewayStatus(gatewayId, payload) {
  try {
    const text = Buffer.isBuffer(payload) ? payload.toString() : String(payload);
    const status = text.trim() === 'online' ? 'online' : 'offline';
    await prisma.gateway.updateMany({
      where: { id: gatewayId },
      data: {
        status: status,
        lastSeen: status === 'online' ? new Date() : undefined
      }
    });
    await notifyAlerts('onGatewayStatus', gatewayId, status);
  } catch (err) {
    console.error('[MQTT] Failed to process gateway status:', err && err.message);
  }
}

async function handleGatewayAnnounce(gatewayId, payload) {
  try {
    const data = parseJsonPayload(payload);
    if (!data || typeof data !== 'object') return;

    const gwId = gatewayId || data.gateway_id;
    const imei = typeof data.imei === 'string' ? data.imei.trim() : '';
    if (!isValidImei(imei)) {
      console.warn(`[MQTT] Ignoring announce from ${gwId}: invalid IMEI '${data.imei}'`);
      return;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const macAddress = data.mac_address || null;
    const firmwareVersion = data.firmware_version || '2.1.0';
    const normalizedPin = typeof data.claim_pin === 'string' && data.claim_pin.trim()
      ? data.claim_pin.trim().toUpperCase()
      : null;

    const existing = await prisma.gateway.findFirst({
      where: {
        OR: [
          { id: gwId },
          { imei }
        ]
      }
    });

    if (existing) {
      if (existing.userId != null) {
        await prisma.gateway.update({
          where: { id: existing.id },
          data: {
            imei,
            macAddress: macAddress ?? existing.macAddress,
            firmwareVersion: data.firmware_version || existing.firmwareVersion,
            status: 'online',
            lastSeen: now
          }
        });
      } else {
        await prisma.gateway.update({
          where: { id: existing.id },
          data: {
            imei,
            macAddress: macAddress ?? existing.macAddress,
            firmwareVersion: data.firmware_version || existing.firmwareVersion,
            claimCode: normalizedPin,
            claimExpiresAt: expiresAt,
            status: 'unclaimed',
            lastSeen: now
          }
        });
      }
    } else {
      await prisma.gateway.create({
        data: {
          id: gwId,
          name: `SmartClock ${imei.slice(-4)}`,
          imei,
          macAddress,
          claimCode: normalizedPin,
          claimExpiresAt: expiresAt,
          firmwareVersion,
          status: 'unclaimed',
          userId: null,
          lastSeen: now
        }
      });
    }
    await ensureGatewayRelays(existing ? existing.id : gwId);
  } catch (err) {
    console.error('[MQTT] Failed to process gateway announce:', err.message);
  }
}

/**
 * FSD §5 BE-17 — the gateway reports a factory reset (WP-07).
 * Unclaims it and deletes its rules, schedules and devices, so nothing old is pushed back down.
 * The built-in relays come back with their default names. Clears the retained config/schedule. The next announce (new PIN) makes it claimable again.
 */
async function handleGatewayFactoryReset(gatewayId, payload) {
  try {
    const gateway = await prisma.gateway.findUnique({ where: { id: gatewayId }, select: { id: true } });
    if (!gateway) {
      console.warn(`[MQTT] factory_reset from unknown gateway '${gatewayId}' ignored`);
      return;
    }
    const now = new Date();
    await runInTransaction(async (tx) => {
      const db = tx || prisma;
      await db.automationRule.deleteMany({ where: { gatewayId } });
      await db.schedule.deleteMany({ where: { gatewayId } });
      await db.device.deleteMany({ where: { gatewayId } });
      if (db.gatewayMember && typeof db.gatewayMember.deleteMany === 'function') {
        await db.gatewayMember.deleteMany({ where: { gatewayId } });
      }
      await db.gateway.update({
        where: { id: gatewayId },
        data: { userId: null, status: 'unclaimed', claimCode: null, claimExpiresAt: null, lastSeen: now }
      });
      await db.eventLog.create({
        data: {
          gatewayId,
          eventType: 'FACTORY_RESET',
          payload: typeof payload === 'string' ? payload.slice(0, 1024) : JSON.stringify(payload ?? null),
          occurredAt: now,
          syncedAt: now
        }
      });
    });
    await ensureGatewayRelays(gatewayId);
    discoveredStore.delete(gatewayId);
    clearRetainedConfig(gatewayId); // not awaited, see dispatch()
    console.log(`[MQTT] Gateway '${gatewayId}' factory reset: unclaimed, rules/schedules/devices removed`);
  } catch (err) {
    console.error('[MQTT] Failed to process factory reset:', err.message);
  }
}

function clearRetainedConfig(gatewayId) {
  return new Promise((resolve) => {
    if (!mqttClient || !mqttClient.connected) return resolve(false);
    let pending = 2;
    let ok = true;
    const done = (err) => {
      if (err) ok = false;
      if (--pending === 0) resolve(ok);
    };
    mqttClient.publish(`gateway/${gatewayId}/config/schedule`, '', { qos: 1, retain: true }, done);
    // GOAL-013: the retained BLE device list goes too.
    mqttClient.publish(`gateway/${gatewayId}/config/devices`, '', { qos: 1, retain: true }, done);
  });
}

function publishGatewayUnclaim(gatewayId) {
  const topic = `gateway/${gatewayId}/system/unclaim`;
  const payload = JSON.stringify({
    action: 'unclaim',
    timestamp: Math.floor(Date.now() / 1000)
  });

  return new Promise((resolve) => {
    if (!mqttClient || !mqttClient.connected) return resolve(false);
    mqttClient.publish(topic, payload, { qos: 1 }, (err) => {
      resolve(!err);
    });
  });
}

function publishDeviceCommand({ gatewayId, deviceId, command, commandId, ttlSeconds = 60 }) {
  const cmdId = commandId || crypto.randomUUID();
  const topic = `gateway/${gatewayId}/device/${deviceId}/command`;
  const payload = JSON.stringify({
    command_id: cmdId,
    target_device_id: deviceId,
    command: command,
    ttl_seconds: ttlSeconds,
    source: 'web_app',
    timestamp: Math.floor(Date.now() / 1000)
  });

  return new Promise((resolve) => {
    if (!mqttClient || !mqttClient.connected) return resolve(false);
    recordPendingCommand(cmdId, {
      gatewayId,
      deviceId,
      state: String(command || '').trim().toUpperCase(),
      timestamp: Date.now()
    });
    mqttClient.publish(topic, payload, { qos: 1 }, (err) => {
      if (err) consumePendingCommand(cmdId);
      resolve(!err);
    });
  });
}

async function handleAlarmEvent(gatewayId, payload) {
  try {
    const data = parseJsonPayload(payload);
    await prisma.eventLog.create({
      data: {
        gatewayId,
        eventType: 'alarm_triggered',
        deviceId: null,
        payload: JSON.stringify({
          ...data,
          message: `Alarm triggered: ${data.title || 'Alarm'} at ${data.time || ''}`.trim()
        }),
        occurredAt: eventTime(data.timestamp, new Date())
      }
    });
  } catch (err) {
    console.error('[MQTT] Failed to process alarm event:', err.message);
  }
}

async function handleScheduleSyncFromGateway(gatewayId, payload) {
  try {
    const parsed = parseJsonPayload(payload);
    const items = Array.isArray(parsed)
      ? parsed
      : (parsed && Array.isArray(parsed.schedules) ? parsed.schedules : null);
    if (!items) return;

    await runInTransaction(async (tx) => {
      const scheduleModel = (tx && tx.schedule) || prisma.schedule;
      if (scheduleModel && typeof scheduleModel.deleteMany === 'function') {
        await scheduleModel.deleteMany({ where: { gatewayId } });
      }

      if (scheduleModel && typeof scheduleModel.create === 'function') {
        for (const item of items) {
          const typeRaw = String(item.type || 'alarm').trim().toLowerCase();
          const type = ['automation', 'alarm', 'personal_event'].includes(typeRaw) ? typeRaw : 'alarm';
          const oneTimeDateRaw = item.one_time_date && String(item.one_time_date).trim()
            ? new Date(item.one_time_date)
            : null;
          const oneTimeDate = oneTimeDateRaw && !Number.isNaN(oneTimeDateRaw.getTime()) ? oneTimeDateRaw : null;
          const repeatDays = oneTimeDate
            ? null
            : normalizeRepeatDaysString(item.repeat_days, item.repeat_days_indices || item.repeat_days_mask);
          const targetDeviceId = mapRelayToFriendlyAlias(item.target_device_id);
          const actionCommand = item.action_command ? String(item.action_command).trim() : null;

          await scheduleModel.create({
            data: {
              gatewayId,
              type,
              hour: Number.isInteger(item.hour) ? item.hour : (parseInt(item.hour, 10) || 0),
              minute: Number.isInteger(item.minute) ? item.minute : (parseInt(item.minute, 10) || 0),
              repeatDays,
              oneTimeDate,
              enabled: item.enabled !== undefined ? Boolean(item.enabled) : true,
              targetDeviceId,
              actionCommand: actionCommand || null,
              title: item.title ? String(item.title).slice(0, 64) : null,
              buzzer: Boolean(item.buzzer)
            }
          });
        }
      }
    });

    await publishScheduleConfig(gatewayId, { waitForAck: false });
  } catch (err) {
    console.error('[MQTT] Failed to sync schedules from gateway:', err.message);
  }
}

async function handleRulesSyncFromGateway(gatewayId, payload) {
  try {
    const parsed = parseJsonPayload(payload);
    const items = Array.isArray(parsed)
      ? parsed
      : (parsed && Array.isArray(parsed.rules) ? parsed.rules : null);
    if (!items) return;

    await runInTransaction(async (tx) => {
      const ruleModel = (tx && tx.automationRule) || prisma.automationRule;
      if (ruleModel && typeof ruleModel.deleteMany === 'function') {
        await ruleModel.deleteMany({ where: { gatewayId } });
      }

      if (ruleModel && typeof ruleModel.create === 'function') {
        for (const item of items) {
          const sensorDeviceId = String(item.sensor_device_id || 'sensor_temp_01').trim();
          const targetDeviceId = mapRelayToFriendlyAlias(item.target_device_id) || item.target_device_id;
          const hyst = parseFiniteNumber(item.hysteresis);
          const cooldownRaw = item.cooldown_s !== undefined ? item.cooldown_s : item.cooldownS;
          const cooldownParsed = parseFiniteNumber(cooldownRaw);
          await ruleModel.create({
            data: {
              gatewayId,
              sensorDeviceId,
              conditionType: normalizeConditionType(item.condition_type || item.condition),
              threshold: Number(item.threshold ?? 0),
              hysteresis: hyst !== undefined && hyst >= 0 ? hyst : defaultHysteresisForSensor(sensorDeviceId),
              cooldownS: cooldownParsed !== undefined && cooldownParsed >= 0 ? Math.trunc(cooldownParsed) : 60,
              targetDeviceId,
              actionCommand: String(item.action_command || item.action || 'ON').trim().toUpperCase(),
              metric: resolveRuleMetric(item.metric, sensorDeviceId, item.target_device_id),
              enabled: item.enabled !== undefined ? Boolean(item.enabled) : true
            }
          });
        }
      }
    });

    await publishScheduleConfig(gatewayId, { waitForAck: false });
  } catch (err) {
    console.error('[MQTT] Failed to sync rules from gateway:', err.message);
  }
}

// FSD BE-07 (Q6): publishes exactly what the user created — nothing is added by the backend.
// waitForAck: false resolves once the messages are handed to the client (needed inside a message handler).
async function publishScheduleConfig(gatewayId, options = {}) {
  let schedules = [];
  let rules = [];
  let gateway = null;
  let bleDevices = [];
  try {
    if (prisma.schedule && typeof prisma.schedule.findMany === 'function') {
      schedules = await prisma.schedule.findMany({
        where: { gatewayId },
        orderBy: { id: 'asc' }
      });
    }
    if (prisma.automationRule && typeof prisma.automationRule.findMany === 'function') {
      rules = await prisma.automationRule.findMany({
        where: { gatewayId },
        orderBy: { id: 'asc' }
      });
    }
    if (prisma.gateway && typeof prisma.gateway.findUnique === 'function') {
      gateway = await prisma.gateway.findUnique({
        where: { id: gatewayId },
        select: { timezone: true }
      });
    }
    if (prisma.device && typeof prisma.device.findMany === 'function') {
      const foundBle = await prisma.device.findMany({
        where: { gatewayId, protocol: 'ble' },
        orderBy: { id: 'asc' }
      });
      if (Array.isArray(foundBle)) bleDevices = foundBle;
    }
  } catch (err) {
    console.error('[MQTT] Failed to query schedules/rules:', err.message);
    return false;
  }

  const formattedSchedules = (schedules || []).map((s) => ({
    id: s.id,
    type: s.type,
    hour: s.hour,
    minute: s.minute,
    repeat_days: s.repeatDays || '',
    repeat_days_indices: repeatDaysToIndices(s.repeatDays),
    one_time_date: s.oneTimeDate ? new Date(s.oneTimeDate).toISOString().split('T')[0] : '',
    enabled: Boolean(s.enabled),
    target_device_id: s.targetDeviceId ? (ALIAS_TO_RELAY[s.targetDeviceId] || s.targetDeviceId) : '',
    action_command: s.actionCommand || '',
    title: s.title || '',
    buzzer: Boolean(s.buzzer)
  }));

  const formattedRules = (rules || []).map((r) => ({
    id: r.id,
    sensor_device_id: r.sensorDeviceId,
    condition_type: r.conditionType,
    threshold: r.threshold,
    hysteresis: r.hysteresis ?? defaultHysteresisForSensor(r.sensorDeviceId),
    cooldown_s: r.cooldownS ?? r.cooldown_s ?? 60,
    metric: resolveRuleMetric(r.metric, r.sensorDeviceId, r.targetDeviceId),
    target_device_id: ALIAS_TO_RELAY[r.targetDeviceId] || r.targetDeviceId,
    action_command: r.actionCommand,
    enabled: Boolean(r.enabled)
  }));

  const formattedBleSensors = bleDevices.map((d) => ({
    device_id: d.deviceId,
    mac_address: d.macAddress || ''
  }));

  if (!mqttClient || !mqttClient.connected) return false;

  const topic = `gateway/${gatewayId}/config/schedule`;
  const payload = JSON.stringify({
    schedules: formattedSchedules,
    rules: formattedRules,
    timezone: (gateway && gateway.timezone) || 'ICT-7',
    ble_sensors: formattedBleSensors,
    updated_at: Math.floor(Date.now() / 1000)
  });

  const waitForAck = options.waitForAck !== false;
  const schedulePublished = new Promise((resolve) => {
    mqttClient.publish(topic, payload, { qos: 1, retain: true }, (err) => {
      if (err) {
        console.error('[MQTT] Failed to publish schedule config:', err.message);
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
  const scheduleOk = waitForAck ? await schedulePublished : true;
  // GOAL-013: the full config also carries the retained BLE device list.
  if (!options.skipDevices) await publishDevicesConfig(gatewayId, { waitForAck });
  return scheduleOk;
}

/**
 * GOAL-013 — retained gateway/<id>/config/devices, QoS 1:
 * {devices:[{device_id, mac_address|""}], updated_at}. Source of truth is the BLE Device table.
 */
async function publishDevicesConfig(gatewayId, { waitForAck = true } = {}) {
  let bleDevices = [];
  try {
    if (prisma.device && typeof prisma.device.findMany === 'function') {
      const found = await prisma.device.findMany({
        where: { gatewayId, protocol: 'ble' },
        orderBy: { id: 'asc' }
      });
      if (Array.isArray(found)) bleDevices = found;
    }
  } catch (err) {
    console.error('[MQTT] Failed to query BLE devices:', err.message);
    return false;
  }
  if (!mqttClient || !mqttClient.connected) return false;

  const payload = JSON.stringify({
    devices: bleDevices.map((d) => ({ device_id: d.deviceId, mac_address: d.macAddress || '' })),
    updated_at: Math.floor(Date.now() / 1000)
  });
  const published = new Promise((resolve) => {
    mqttClient.publish(`gateway/${gatewayId}/config/devices`, payload, { qos: 1, retain: true }, (err) => {
      if (err) {
        console.error('[MQTT] Failed to publish devices config:', err.message);
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
  return waitForAck ? published : true;
}

async function isGatewayOnline(gatewayId) {
  const gw = await prisma.gateway.findUnique({
    where: { id: gatewayId },
    select: { status: true }
  });
  return gw ? gw.status === 'online' : false;
}

/**
 * Before sleeping, stop periodic messages (readings, discovered sensors) from filling the 1000-message
 * offline queue, which would push out relay events. SD backfill batches (QoS 1) stay subscribed. The next
 * connect restores the filters.
 */
async function prepareSessionForSleep(client) {
  const call = (fn, ...args) => new Promise((resolve, reject) => {
    client[fn](...args, (err) => (err ? reject(err) : resolve()));
  });
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out, some messages may be lost')), STOP_TIMEOUT_MS);
  });
  const swapFilters = async () => {
    // Batches are subscribed before the live wildcard goes, so none falls in between; dropping the
    // discovered topic first keeps the session under the 10-subscription quota.
    await call('unsubscribe', DISCOVERED_TOPIC);
    try {
      await call('subscribe', BATCH_TELEMETRY_TOPIC, { qos: 1 });
    } finally {
      await call('unsubscribe', LIVE_TELEMETRY_TOPIC);
    }
  };
  const work = async () => {
    try {
      await swapFilters();
    } catch (err) {
      console.error('[MQTT] Could not switch to the sleep subscriptions:', err.message);
    }
    await mqttMsgQueue; // the message being handled gets stored; the others were left unacknowledged
  };
  try {
    await Promise.race([work(), timeout]);
  } catch (err) {
    console.error('[MQTT] Shutdown wait:', err.message);
  } finally {
    clearTimeout(timer);
  }
}

async function closeClient() {
  const client = mqttClient;
  closing = true;
  accepting = false;
  clearTimeout(redeliveryTimer);
  redeliveryTimer = null;
  if (persistentSession && client.connected) await prepareSessionForSleep(client);
  if (typeof client.removeAllListeners === 'function') {
    client.removeAllListeners('connect');
    client.removeAllListeners('message');
    client.removeAllListeners('error');
  }
  // A message arriving while the client closes can still raise an error; unhandled it would end the process.
  if (typeof client.on === 'function') client.on('error', () => {});
  client.end();
  mqttClient = null;
  isRunning = false;
}

/** Safe to call twice (SIGINT and SIGTERM): both calls wait for the same shutdown. */
async function stopBroker() {
  if (stopping) return stopping;
  if (!mqttClient) return undefined;
  stopping = closeClient().finally(() => { stopping = null; });
  return stopping;
}

module.exports = {
  startBroker,
  stopBroker,
  publishDeviceCommand,
  publishScheduleConfig,
  publishDevicesConfig,
  handleBleDiscovered,
  SUBSCRIBE_TOPICS,
  getDiscoveredDevices,
  inferMetricFromSensorId,
  handleGatewayFactoryReset,
  isGatewayOnline,
  handleTelemetry,
  handleTelemetryBatch,
  setStoreRetry,
  handleGatewayStatus,
  handleCommandAck,
  handleDeviceAction,
  handleEvents,
  handleAlarmEvent,
  handleScheduleSyncFromGateway,
  handleRulesSyncFromGateway,
  handleGatewayAnnounce,
  publishGatewayUnclaim,
  clearRetainedConfig,
  isValidImei
};
