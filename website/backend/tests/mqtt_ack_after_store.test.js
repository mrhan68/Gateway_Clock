/**
 * BE-10 — a QoS 1 message is acknowledged only after it is stored.
 * The real `mqtt` client talks to a small scripted broker (mqtt-packet over TCP), so these tests
 * check the packets on the wire, not a mock of the library.
 */
const net = require('net');
const mqttPacket = require('mqtt-packet');

const mockDb = { telemetryLog: [], eventLog: [], devices: [] };
let mockGate = null; // while set, telemetry inserts wait for it
let mockInsertError = null;
let mockRefuseRow = null; // (row) => Error | null
let mockFindError = null; // (where) => Error | null
let mockEventGate = null;
let mockDbUp = true;
let mockSessionPresent = true;
let mockRefuseSubscriptions = false;
let mockAckPublishes = false; // whether the first connection acknowledges what the backend publishes
let mockGateway = null;
const mockIn = (cond, v) => !cond || cond.in.some((x) => (x instanceof Date ? x.getTime() === v.getTime() : x === v));
const mockPrisma = {
  telemetryLog: {
    findMany: jest.fn(async ({ where }) => {
      const e = mockFindError && mockFindError(where);
      if (e) throw e;
      return mockDb.telemetryLog.filter((r) =>
        r.gatewayId === where.gatewayId && mockIn(where.deviceId, r.deviceId) && mockIn(where.recordedAt, r.recordedAt));
    }),
    createMany: jest.fn(async ({ data }) => {
      if (mockGate) await mockGate;
      if (mockInsertError) throw mockInsertError;
      for (const row of data) { const e = mockRefuseRow && mockRefuseRow(row); if (e) throw e; }
      mockDb.telemetryLog.push(...data);
      return { count: data.length };
    })
  },
  eventLog: { create: jest.fn(async ({ data }) => { if (mockEventGate) await mockEventGate; mockDb.eventLog.push(data); return data; }) },
  device: {
    findFirst: jest.fn(async ({ where }) => mockDb.devices.find((d) => d.deviceId === where.deviceId) || null),
    update: jest.fn(async ({ where, data }) => Object.assign(mockDb.devices.find((d) => d.id === where.id), data)),
    findMany: jest.fn(async () => []),
    deleteMany: jest.fn(async () => ({ count: 0 })),
    createMany: jest.fn(async () => ({ count: 4 }))
  },
  gateway: {
    updateMany: jest.fn(async () => ({ count: 1 })),
    findUnique: jest.fn(async () => mockGateway),
    findFirst: jest.fn(async () => mockGateway),
    update: jest.fn(async ({ data }) => Object.assign(mockGateway, data))
  },
  automationRule: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
  schedule: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
  $queryRaw: jest.fn(async () => { if (!mockDbUp) throw new Error('unreachable'); return [1]; })
};
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(() => mockPrisma) }));

const broker = require('../src/mqtt/broker');

const GW = 'gw_ack';
const T0 = Math.floor(Date.now() / 1000) - 3600;
const TOPIC = `gateway/${GW}/telemetry/batch`;
const batch = (from, n) => JSON.stringify(Array.from({ length: n }, (_, i) => (
  { device_id: 'sim-a', temperature: 25, humidity: 60, ts: T0 + from + i })));

let server;
let conns;
let pubacks;
let received;

async function until(cond, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const send = (messageId, payload, dup = false, topic = TOPIC) => conns[conns.length - 1].write(
  mqttPacket.generate({ cmd: 'publish', qos: 1, messageId, topic, payload, dup }, { protocolVersion: 5 }));

beforeEach(async () => {
  Object.assign(mockDb, { telemetryLog: [], eventLog: [], devices: [{ id: 1, deviceId: 'sim-a', lastSeen: null }] });
  mockGate = null;
  mockInsertError = null;
  mockRefuseRow = null;
  mockFindError = null;
  mockSessionPresent = true;
  mockRefuseSubscriptions = false;
  mockAckPublishes = false;
  mockGateway = { id: GW, userId: 'u1', claimCode: null, status: 'online' };
  mockEventGate = null;
  mockDbUp = true;
  broker.setStoreRetry({ delaysMs: [5, 5], reconnectMs: 40 });
  jest.clearAllMocks();
  conns = []; pubacks = []; received = [];
  for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {});
  server = net.createServer((sock) => {
    const parser = mqttPacket.parser({ protocolVersion: 5 });
    const reply = (p) => sock.write(mqttPacket.generate(p, { protocolVersion: 5 }));
    parser.on('packet', (p) => {
      received.push(p);
      if (p.cmd === 'connect') { conns.push(sock); reply({ cmd: 'connack', reasonCode: 0, sessionPresent: mockSessionPresent && conns.length > 1 }); }
      if (p.cmd === 'subscribe') reply({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(() => (mockRefuseSubscriptions ? 0x97 : 1)) });
      if (p.cmd === 'unsubscribe') reply({ cmd: 'unsuback', messageId: p.messageId, granted: p.unsubscriptions.map(() => 0) });
      if (p.cmd === 'publish' && (mockAckPublishes || conns.length > 1)) reply({ cmd: 'puback', messageId: p.messageId, reasonCode: 0 });
      if (p.cmd === 'puback') pubacks.push(p.messageId);
    });
    sock.on('data', (d) => parser.parse(d));
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.MQTT_URI = `mqtt://127.0.0.1:${server.address().port}`;
  process.env.MQTT_CLIENT_ID = 'ack-test';
  await broker.startBroker();
  await until(() => received.filter((p) => p.cmd === 'subscribe').length === broker.SUBSCRIBE_TOPICS.length);
});

afterEach(async () => {
  mockGate = null;
  mockEventGate = null;
  await broker.stopBroker();
  conns.forEach((c) => c.destroy());
  await new Promise((r) => server.close(r));
  delete process.env.MQTT_URI;
  delete process.env.MQTT_CLIENT_ID;
  jest.restoreAllMocks();
});

test('a batch is not acknowledged while it is still being written', async () => {
  let open;
  mockGate = new Promise((r) => { open = r; });
  send(11, batch(0, 20));
  await until(() => mockPrisma.telemetryLog.createMany.mock.calls.length === 1);
  await tick();
  expect(pubacks).toEqual([]);
  open();
  await until(() => pubacks.includes(11));
  expect(mockDb.telemetryLog).toHaveLength(40);
});

test('stopping with a backlog: only stored batches are acknowledged, the rest stay with the broker', async () => {
  let open;
  mockGate = new Promise((r) => { open = r; });
  for (let i = 0; i < 6; i++) send(21 + i, batch(i * 20, 20));
  await until(() => mockPrisma.telemetryLog.createMany.mock.calls.length === 1);
  const stopped = broker.stopBroker();
  await tick();
  open();
  await stopped;
  await until(() => received.some((p) => p.cmd === 'disconnect'));
  expect(pubacks).toEqual([21]);
  expect(mockDb.telemetryLog).toHaveLength(40);
  // the sleep subscriptions were still switched, although messages were waiting
  expect(received.some((p) => p.cmd === 'unsubscribe' && p.unsubscriptions.includes('gateway/+/telemetry/#'))).toBe(true);
});

test('messages are handled and acknowledged in order', async () => {
  for (let i = 0; i < 6; i++) send(31 + i, batch(i * 20, 20));
  await until(() => pubacks.length === 6);
  expect(pubacks).toEqual([31, 32, 33, 34, 35, 36]);
  expect(mockDb.telemetryLog).toHaveLength(240);
});

test('a batch is stored with a fixed number of queries and updates the device once, to the newest reading', async () => {
  send(41, batch(0, 20));
  await until(() => pubacks.includes(41));
  expect(mockPrisma.telemetryLog.findMany).toHaveBeenCalledTimes(1);
  expect(mockPrisma.telemetryLog.createMany).toHaveBeenCalledTimes(1);
  expect(mockPrisma.device.update).toHaveBeenCalledTimes(1);
  expect(mockDb.devices[0].lastSeen).toEqual(new Date((T0 + 19) * 1000));
});

test('a redelivered batch adds no rows and is acknowledged', async () => {
  send(51, batch(0, 20));
  await until(() => pubacks.length === 1);
  send(51, batch(0, 20), true);
  await until(() => pubacks.length === 2);
  expect(mockDb.telemetryLog).toHaveLength(40);
});

test('a malformed batch is acknowledged, so it cannot block the queue', async () => {
  send(61, 'not json');
  send(62, batch(0, 1));
  await until(() => pubacks.length === 2);
  expect(mockDb.telemetryLog).toHaveLength(2);
});

test('a batch the database refuses for good (gateway deleted) is acknowledged, not resent for ever', async () => {
  mockInsertError = Object.assign(new Error('foreign key'), { code: 'P2003' });
  send(66, batch(0, 20));
  await until(() => pubacks.includes(66));
  expect(mockPrisma.telemetryLog.createMany).toHaveBeenCalledTimes(1);
  expect(conns).toHaveLength(1);
});

test('database down: the batch is not acknowledged, and is stored when redelivered after a reconnect', async () => {
  mockInsertError = new Error('database down');
  mockDbUp = false;
  send(71, batch(0, 20));
  await until(() => mockPrisma.telemetryLog.createMany.mock.calls.length === 3);
  await until(() => conns.length === 2); // the backend reconnects so that the broker resends
  expect(pubacks).toEqual([]);
  mockInsertError = null;
  mockDbUp = true;
  send(71, batch(0, 20), true);
  await until(() => pubacks.includes(71));
  expect(mockDb.telemetryLog).toHaveLength(40);
});

const EVENTS = `gateway/${GW}/events`;
const event = (n) => JSON.stringify({ event: 'relay_state_changed', n });

test('database down: messages behind the failed batch are left with the broker and do not block the link', async () => {
  broker.setStoreRetry({ reconnectMs: 400 });
  mockInsertError = new Error('database down');
  mockDbUp = false;
  send(81, batch(0, 20));
  send(82, event(1), false, EVENTS);
  await until(() => mockPrisma.telemetryLog.createMany.mock.calls.length === 3);
  await tick();
  expect(pubacks).toEqual([]);
  expect(mockDb.eventLog).toHaveLength(0);
  mockInsertError = null;
  mockDbUp = true;
  await until(() => conns.length === 2);
  send(81, batch(0, 20), true);
  send(82, event(1), true, EVENTS);
  await until(() => pubacks.length === 2);
  expect(mockDb.eventLog.filter((e) => e.eventType === 'relay_state_changed')).toHaveLength(1);
});

test('the link comes back when a command is still unacknowledged and the connection drops', async () => {
  mockInsertError = new Error('database down');
  mockDbUp = false;
  broker.publishDeviceCommand({ gatewayId: GW, deviceId: 'relay_1', command: 'ON' }); // not acknowledged on the first connection
  send(91, batch(0, 20));
  await until(() => mockPrisma.telemetryLog.createMany.mock.calls.length === 3);
  await tick(45);
  conns[conns.length - 1].destroy();
  await until(() => conns.length >= 2, 6000);
  mockInsertError = null;
  mockDbUp = true;
  await tick(100);
  send(92, batch(100, 1));
  await until(() => pubacks.includes(92));
  expect(received.filter((p) => p.cmd === 'publish')).toHaveLength(2); // the command was sent again
});

test('an event redelivered because the link dropped while it was being stored is stored once', async () => {
  let open;
  mockEventGate = new Promise((r) => { open = r; });
  send(95, event(5), false, EVENTS);
  await until(() => mockPrisma.eventLog.create.mock.calls.length === 1);
  conns[0].destroy();
  await until(() => conns.length === 2);
  send(95, event(5), true, EVENTS);
  await tick();
  open();
  await until(() => pubacks.includes(95));
  await tick();
  expect(mockDb.eventLog).toHaveLength(1);
});

test('a new message that reuses a packet id is stored', async () => {
  send(96, event(6), false, EVENTS);
  await until(() => pubacks.length === 1);
  send(96, event(7), false, EVENTS);
  await until(() => pubacks.length === 2);
  expect(mockDb.eventLog).toHaveLength(2);
});

test.each([['a control character', 'sim\u0000a'], ['a lone high surrogate', 'sim\ud800'], ['a lone low surrogate', '\udc00sim']])(
  'a device_id with %s is rejected; the other records are stored', async (_name, badId) => {
  const recs = JSON.parse(batch(0, 3));
  recs[1].device_id = badId;
  send(101, JSON.stringify(recs));
  await until(() => pubacks.includes(101));
  expect(mockDb.telemetryLog).toHaveLength(4);
  expect(JSON.parse(mockDb.eventLog[0].payload).rejected_count).toBe(1);
});

test.each([['a known code', { code: 'P2000' }], ['an unknown error while the database answers', {}]])(
  'a row the database refuses with %s costs only that row', async (_name, props) => {
    mockRefuseRow = (row) => (row.recordedAt.getTime() === (T0 + 1) * 1000 && row.unit === '%'
      ? Object.assign(new Error('refused'), props) : null);
    send(111, batch(0, 3));
    await until(() => pubacks.includes(111));
    expect(mockDb.telemetryLog).toHaveLength(5);
    expect(JSON.parse(mockDb.eventLog[0].payload)).toMatchObject({ inserted_count: 5, rejected_count: 1, deduplicated_count: 0 });
    expect(conns).toHaveLength(1);
  });

test('a missing table is not a reason to drop data', async () => {
  mockInsertError = Object.assign(new Error('table does not exist'), { code: 'P2021' });
  send(121, batch(0, 2));
  await until(() => conns.length === 2);
  expect(pubacks).toEqual([]);
});

test('a value that breaks the lookup itself costs only its own rows', async () => {
  const recs = JSON.parse(batch(0, 3));
  recs[1].device_id = 'sim-bad';
  mockFindError = (where) => (where.deviceId.in.includes('sim-bad')
    ? Object.assign(new Error('cannot convert'), { code: 'InvalidArg' }) : null);
  send(131, JSON.stringify(recs));
  send(132, event(8), false, EVENTS);
  await until(() => pubacks.length === 2);
  expect(mockDb.telemetryLog).toHaveLength(4);
  expect(conns).toHaveLength(1);
});

test('a batch that always fails for no known reason is dropped after a few redeliveries, not resent for ever', async () => {
  mockInsertError = new Error('something odd');
  send(141, batch(0, 1));
  for (let n = 2; n <= 4; n++) {
    await until(() => conns.length === n);
    expect(pubacks).toEqual([]);
    send(141, batch(0, 1), true);
  }
  await until(() => pubacks.includes(141));
  mockInsertError = null;
  send(142, batch(5, 1));
  await until(() => pubacks.includes(142));
  expect(mockDb.telemetryLog).toHaveLength(2);
}, 15000);

test('the database answers but cannot write (read-only, disk full, timeout, shutdown): nothing is dropped', async () => {
  const states = ['25006', '53100', '57014', '57P01'];
  for (let n = 0; n < states.length; n++) {
    mockInsertError = new Error(`ConnectorError(QueryError(PostgresError { code: "${states[n]}", message: "x" }))`);
    send(151, batch(0, 2), n > 0);
    await until(() => conns.length === n + 2);
    expect(pubacks).toEqual([]);
  }
  mockInsertError = null;
  send(151, batch(0, 2), true);
  await until(() => pubacks.includes(151));
  expect(mockDb.telemetryLog).toHaveLength(4);
}, 15000);

test('SQLSTATE class 22 costs only the bad row', async () => {
  mockRefuseRow = (row) => (row.value === 60 ? new Error('PostgresError { code: "22P05", message: "x" }') : null);
  send(161, batch(0, 1));
  await until(() => pubacks.includes(161));
  expect(mockDb.telemetryLog).toHaveLength(1);
});

test('after the broker lost the session, the same packet id and payload is a new message', async () => {
  send(171, event(9), false, EVENTS);
  await until(() => pubacks.length === 1);
  mockSessionPresent = false;
  conns[0].destroy();
  await until(() => conns.length === 2);
  await tick();
  send(171, event(9), true, EVENTS);
  await until(() => pubacks.length === 2);
  expect(mockDb.eventLog).toHaveLength(2);
});

test('a subscription refused by the broker is reported in the log', async () => {
  await broker.stopBroker();
  mockRefuseSubscriptions = true;
  const reports = () => ['warn', 'error'].flatMap((m) => console[m].mock.calls)
    .filter((c) => /refus|reject|denied/i.test(c.join(' '))).length;
  await broker.startBroker();
  await until(() => reports() >= broker.SUBSCRIBE_TOPICS.length);
});

// The client reads nothing more from the link until the current message is handled, so a handler that waits for
// the broker to acknowledge its own publish would wait for ever and stop all ingest.
test.each([
  ['a factory reset', 'system/factory_reset', '{"reason":"factory_reset"}'],
  ['a schedule sync', 'schedule/sync', '{"schedules":[]}'],
  ['a rule sync', 'rules/sync', '{"rules":[]}']
])('%s, which publishes the config back, does not block the messages behind it', async (_name, path, payload) => {
  mockAckPublishes = true;
  send(201, payload, false, `gateway/${GW}/${path}`);
  send(202, batch(0, 1));
  await until(() => pubacks.length === 2);
  expect(pubacks).toEqual([201, 202]);
  for (const part of ['schedule', 'devices']) {
    await until(() => received.some((p) => p.cmd === 'publish' && p.retain && p.topic === `gateway/${GW}/config/${part}`));
  }
});

test('the announce after a factory reset stores the new pairing PIN', async () => {
  mockAckPublishes = true;
  send(211, '{"reason":"factory_reset"}', false, `gateway/${GW}/system/factory_reset`);
  send(212, JSON.stringify({ imei: '490154203237518', claim_pin: 'abc234' }), false, `gateway/${GW}/announce`);
  await until(() => pubacks.includes(212));
  expect(mockGateway).toMatchObject({ userId: null, status: 'unclaimed', claimCode: 'ABC234' });
});
