// -----------------------------------------------------------------------------
// Optional solar input: MQTT topic and HTTP URL, JSON or plain number.
// The MQTT broker is faked; HTTP is read from a local test server.
// -----------------------------------------------------------------------------

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  startSolarInput,
  stopSolarInput,
  resetSolarForTests,
  getSolarSnapshot,
  setSolarConnectFactoryForTests,
  probeSolarInput,
} from '../src/solar.js';
import { normalizeConfig } from '../src/config.js';

beforeEach(() => {
  setSolarConnectFactoryForTests(null);
  resetSolarForTests();
});
after(() => resetSolarForTests());

function fakeClient() {
  const handlers = new Map();
  const client = {
    on: (event, fn) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return client;
    },
    once: (event, fn) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return client;
    },
    emit: (event, ...args) => {
      for (const fn of handlers.get(event) ?? []) {
        fn(...args);
      }
    },
    subscribe: (topic, options, cb) => cb(null),
    publish: () => {},
    end: () => {},
  };
  setImmediate(() => client.emit('connect'));
  return client;
}

const config = (overrides = {}) =>
  normalizeConfig({
    solar_input: 'mqtt',
    solar_mqtt_host: '192.168.1.10',
    solar_mqtt_topic: 'gladys/solar/huawei',
    ...overrides,
  });

test('an MQTT JSON payload feeds the solar reading callback', async () => {
  const client = fakeClient();
  setSolarConnectFactoryForTests(() => client);
  let received = null;
  await startSolarInput(config(), { onReading: (reading) => (received = reading) });
  client.emit('connect');
  client.emit('message', 'gladys/solar/huawei', Buffer.from('{"power":1234,"total":5678.9,"daily":4.2}'));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(received, { power: 1234, total: 5678.9, daily: 4.2 });
  assert.equal(getSolarSnapshot().total, 5678.9);
});

test('a plain MQTT number is a power in watts', async () => {
  const client = fakeClient();
  setSolarConnectFactoryForTests(() => client);
  let received = null;
  await startSolarInput(config(), { onReading: (reading) => (received = reading) });
  client.emit('connect');
  client.emit('message', 'gladys/solar/huawei', Buffer.from('2500'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(received.power, 2500);
});

test('a noise payload is ignored', async () => {
  const client = fakeClient();
  setSolarConnectFactoryForTests(() => client);
  let calls = 0;
  await startSolarInput(config(), { onReading: () => (calls += 1) });
  client.emit('connect');
  client.emit('message', 'gladys/solar/huawei', Buffer.from('not a number'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 0);
});

test('solar_input none never opens a client', async () => {
  let created = 0;
  setSolarConnectFactoryForTests(() => {
    created += 1;
    return fakeClient();
  });
  await startSolarInput(normalizeConfig({ solar_input: 'none', host: '' }));
  assert.equal(created, 0);
  stopSolarInput();
});

test('an HTTP URL returning JSON feeds the solar reading', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"power":980,"total":123.4}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  let received = null;
  await startSolarInput(normalizeConfig({ solar_input: 'http', solar_http_url: `http://127.0.0.1:${server.address().port}/solar` }), {
    onReading: (reading) => (received = reading),
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(received.power, 980);
  assert.equal(received.total, 123.4);
});

test('dedicated solar credentials are sent to the broker, with fallback to the meter ones', async () => {
  let seen = null;
  setSolarConnectFactoryForTests((url, options) => {
    seen = { url, options };
    return fakeClient();
  });
  await startSolarInput(config({ mqtt_username: 'meter', mqtt_password: 'meter-pw' }));
  assert.equal(seen.options.username, 'meter', 'falls back to the meter credentials');
  assert.equal(seen.options.password, 'meter-pw');
  stopSolarInput();

  await startSolarInput(
    config({
      mqtt_username: 'meter',
      mqtt_password: 'meter-pw',
      solar_mqtt_username: 'solar',
      solar_mqtt_password: 'solar-pw',
    }),
  );
  assert.equal(seen.options.username, 'solar', 'dedicated solar credentials win');
  assert.equal(seen.options.password, 'solar-pw');
  assert.equal(seen.url, 'mqtt://192.168.1.10:1883');
  stopSolarInput();
});

test('probeSolarInput reports the first MQTT reading in both languages', async () => {
  const client = fakeClient();
  let seen = null;
  setSolarConnectFactoryForTests((url, options) => {
    seen = options;
    return client;
  });
  const pending = probeSolarInput(
    config({ solar_mqtt_username: 'solar', solar_mqtt_password: 'solar-pw' }),
    2000,
  );
  await new Promise((resolve) => setImmediate(resolve));
  client.emit('message', 'gladys/solar/huawei', Buffer.from('{"power":1234,"total":5678.9,"daily":4.2}'));
  const message = await pending;

  assert.equal(seen.username, 'solar', 'the probe uses the solar credentials');
  assert.match(message.en, /power 1234 W/);
  assert.match(message.fr, /puissance 1234 W/);
  assert.match(message.fr, /index 5678,9 kWh/);
});

test('probeSolarInput explains a broker auth failure and a disabled input', async () => {
  setSolarConnectFactoryForTests(() => {
    throw new Error('Connection refused: not authorized');
  });
  const failed = await probeSolarInput(config(), 2000);
  assert.match(failed.en, /Solar MQTT connection failed: Connection refused/);
  assert.match(failed.fr, /Connexion MQTT solaire échouée/);

  const disabled = await probeSolarInput(normalizeConfig({ solar_input: 'none' }));
  assert.match(disabled.en, /Solar input is disabled/);
  assert.match(disabled.fr, /entrée solaire est désactivée/);
});

test('probeSolarInput checks the solar HTTP URL too', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"power":980,"total":123.4}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const message = await probeSolarInput(
    normalizeConfig({ solar_input: 'http', solar_http_url: `http://127.0.0.1:${server.address().port}/solar` }),
    2000,
  );
  assert.match(message.en, /Solar OK \(HTTP\): power 980 W, total 123.4 kWh/);
  assert.match(message.fr, /Entrée solaire OK \(HTTP\)/);
});
