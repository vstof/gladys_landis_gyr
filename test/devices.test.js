// -----------------------------------------------------------------------------
// Meter tests: discovery payload, state mapping, throttling, production
// windows and liveness. No network: the sources are not involved here (they
// hand their payload to meter.ingest()).
// -----------------------------------------------------------------------------

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_POLL_FREQUENCIES } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEVICE_BLUEPRINTS, buildDiscoveredDevices, findBlueprintByDevice } from '../src/devices/index.js';
import { meter, resetMeterCache, buildStates, setSourceStatus } from '../src/devices/meter.js';
import { createProductionTracker, createMemoryStorage } from '../src/production.js';
import { describeReadings } from '../src/probe.js';
import { toReadings } from '../src/dsmr.js';
import { normalizeConfig } from '../src/config.js';

const H = 30 * 60 * 1000;
const config = normalizeConfig({ source_type: 'tcp', host: '192.168.1.60' });
const ids = (gladys) => gladys.externalIds('meter', 'p1-meter');

const TELEGRAM = [
  '/ISk5M2EE5030512345',
  '0-0:96.1.1(454732303031)',
  '1-0:1.8.1(000100.000*kWh)',
  '1-0:1.8.2(000200.000*kWh)',
  '1-0:1.7.0(00.312*kW)',
  '1-0:2.7.0(00.050*kW)',
  '0-0:96.14.0(0001)',
  '1-0:32.7.0(230.1*V)',
  '1-0:52.7.0(001.190*A)',
  '',
  '!1A2B\r\n',
].join('\r\n');

const exportTelegram = (kwh) =>
  ['/ISk5M2EE5030512345', `1-0:2.8.1(${kwh.toFixed(3).padStart(11, '0')}*kWh)`, '', '!1A2B\r\n'].join('\r\n');

const powerTelegram = (watts) =>
  ['/ISk5M2EE5030512345', `1-0:1.7.0(${(watts / 1000).toFixed(3).padStart(6, '0')}*kW)`, '', '!1A2B\r\n'].join(
    '\r\n',
  );

beforeEach(() => {
  // Throttles, liveness and production windows are module-level state.
  resetMeterCache(createProductionTracker({ storage: createMemoryStorage() }));
});

test('every blueprint exposes the required shape', () => {
  for (const blueprint of DEVICE_BLUEPRINTS) {
    assert.equal(typeof blueprint.key, 'string');
    assert.equal(typeof blueprint.deviceExternalId, 'function');
    assert.equal(typeof blueprint.buildDevice, 'function');
    assert.equal(typeof blueprint.ingest, 'function', 'a pushed device ingests payloads');
    assert.equal(typeof blueprint.onPoll, 'function');
  }
});

test('Gladys accepts the discovery payload', async () => {
  const gladys = createFakeGladys();
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
  assert.equal(gladys.fake.discoveredDevices.length, 1);
});

test('the device carries the meter features, all read-only', () => {
  const gladys = createFakeGladys();
  const [device] = buildDiscoveredDevices(gladys, config);
  assert.equal(device.name, 'Compteur P1 (Linky)');
  assert.equal(device.external_id, ids(gladys).device);
  assert.equal(device.should_poll, true);
  assert.equal(device.poll_frequency, DEVICE_POLL_FREQUENCIES.EVERY_MINUTES);

  const featureIds = device.features.map((feature) => feature.external_id);
  assert.equal(new Set(featureIds).size, featureIds.length, 'no duplicate external_id');
  for (const feature of device.features) {
    assert.equal(feature.read_only, true, `${feature.name}: the meter has no command`);
    assert.equal(typeof feature.min, 'number', `${feature.name}: min`);
    assert.equal(typeof feature.max, 'number', `${feature.name}: max`);
    assert.ok(
      feature.category && feature.type && feature.type.length > 0,
      `${feature.name}: category and type`,
    );
  }
  // The four things the user asked for are all there.
  for (const key of [
    'power_import',
    'power_export',
    'power_factor',
    'energy_import_t1',
    'energy_export_t1',
    'voltage_1',
    'current_1',
  ]) {
    assert.ok(featureIds.includes(ids(gladys).feature(key)), `missing feature ${key}`);
  }
});

test('buildStates prefers the tier indices over the total (no double counting)', () => {
  const gladys = createFakeGladys();
  const readings = toReadings({
    '1-0:1.8.1': 100,
    '1-0:1.8.2': 200,
    '1-0:1.8.0': 300,
    '1-0:1.7.0': 312,
  });
  const published = buildStates(ids(gladys), readings).map((state) => state.device_feature_external_id);

  assert.ok(published.includes(ids(gladys).feature('energy_import_t1')));
  assert.ok(published.includes(ids(gladys).feature('energy_import_t2')));
  assert.ok(!published.includes(ids(gladys).feature('energy_import_total')), 'the total would overlap');
});

test('buildStates falls back on the total when the meter has no tier', () => {
  const gladys = createFakeGladys();
  const readings = toReadings({ '1-0:1.8.0': 1234.5 });
  const published = buildStates(ids(gladys), readings).map((state) => state.device_feature_external_id);
  assert.deepEqual(published, [ids(gladys).feature('energy_import_total')]);
});

test('ingest publishes the readings of a telegram', async () => {
  const gladys = createFakeGladys();
  const published = await meter.ingest(gladys, TELEGRAM);

  assert.equal(published, true);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('power_import')), 312);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('power_export')), 50);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('energy_import_t1')), 100);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('voltage_1')), 230.1);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('current_1')), 1.19);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('tariff')), '1');
  assert.equal(gladys.fake.lastState(ids(gladys).feature('meter_id')), 'EG2001');
  assert.equal(gladys.fake.connectionStatus.connected, true, 'data means reachable');
});

test('buildStates publishes cos φ in percent', () => {
  const gladys = createFakeGladys();
  const readings = toReadings('1-0:1.7.0(00.920*kW)\r\n1-0:9.7.0(01.000*kVA)');
  const state = buildStates(ids(gladys), readings).find(
    (item) => item.device_feature_external_id === ids(gladys).feature('power_factor'),
  );
  assert.equal(state.state, 92);
});

test('ingest keeps the power factor for the widget and publishes it', async () => {
  const gladys = createFakeGladys();
  const telegram = [
    '/ISk5M2EE5030512345',
    '1-0:1.7.0(00.500*kW)',
    '1-0:9.7.0(01.000*kVA)',
    '',
    '!1A2B\r\n',
  ].join('\r\n');
  assert.equal(await meter.ingest(gladys, telegram), true);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('power_factor')), 50);
});

test('ingest ignores a payload carrying no known reading', async () => {
  const gladys = createFakeGladys();
  assert.equal(await meter.ingest(gladys, 'some other topic payload'), false);
  assert.equal(gladys.fake.states.length, 0);
  assert.equal(gladys.fake.connectionStatus, null, 'noise is not a connection status');
});

test('the 30-second throttle keeps a fast meter from flooding the history', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const gladys = createFakeGladys();
  const powerOf = () =>
    gladys.fake.states.filter(
      (state) => state.device_feature_external_id === ids(gladys).feature('power_import'),
    ).length;

  await meter.ingest(gladys, powerTelegram(312));
  assert.equal(powerOf(), 1);

  t.mock.timers.tick(10 * 1000);
  await meter.ingest(gladys, powerTelegram(400));
  assert.equal(powerOf(), 1, '10 s later: still throttled');

  t.mock.timers.tick(21 * 1000);
  await meter.ingest(gladys, powerTelegram(500));
  assert.equal(powerOf(), 2, '31 s later: published');
});

test('the production of a closed 30-minute window is published', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const gladys = createFakeGladys();

  await meter.ingest(gladys, exportTelegram(1000));
  assert.equal(
    gladys.fake.lastState(ids(gladys).feature('production_t1')),
    undefined,
    'the window is still open',
  );

  t.mock.timers.tick(H);
  await meter.ingest(gladys, exportTelegram(1345.5));

  assert.equal(gladys.fake.lastState(ids(gladys).feature('production_t1')), 345.5);
  assert.equal(gladys.fake.lastState(ids(gladys).feature('energy_export_t1')), 1345.5);
});

test('a meter silent for too long is flagged unreachable at the next poll', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const gladys = createFakeGladys();

  await meter.ingest(gladys, TELEGRAM);
  assert.equal(gladys.fake.connectionStatus.connected, true);

  t.mock.timers.tick(6 * 60 * 1000); // the threshold is 5 x poll_frequency
  await meter.onPoll(gladys, config);

  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.fr, /injoignable/);
  assert.match(gladys.fake.connectionStatus.message.en, /unreachable/);
});

test('a poll within the threshold keeps the meter reachable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const gladys = createFakeGladys();

  await meter.ingest(gladys, TELEGRAM);
  t.mock.timers.tick(60 * 1000);
  await meter.onPoll(gladys, config);

  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.equal(gladys.fake.connectionStatuses.length, 1, 'only a change is reported');
});

test('a source error is reported without waiting for the poll', async () => {
  const gladys = createFakeGladys();
  await setSourceStatus(gladys, { connected: false, message: 'ECONNREFUSED 192.168.1.60:23' });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.en, /ECONNREFUSED/);
});

test('the test_connection action reports what it read, in both languages', async () => {
  const gladys = createFakeGladys();
  const message = await meter.actions.test_connection(gladys, {
    fields: {},
    config,
    runProbe: async () => toReadings(TELEGRAM),
  });
  assert.match(message.fr, /Compteur/);
  assert.match(message.fr, /312 W/);
  assert.match(message.fr, /300\.000 kWh/, 'the two tiers are summed for the message');
  assert.match(message.en, /Meter/);
  assert.match(message.en, /230\.1 V/);
});

test('the test_connection action explains an unreadable payload', () => {
  const message = describeReadings(toReadings('hello'));
  assert.match(message.fr, /aucune valeur connue/);
  assert.match(message.en, /no known value/);
});

test('the test_solar_input action reports the solar probe message', async () => {
  const gladys = createFakeGladys();
  const message = await meter.actions.test_solar_input(gladys, {
    fields: {},
    config,
    runSolarProbe: async () => ({
      en: 'Solar OK (MQTT gladys/solar/huawei): power 1234 W.',
      fr: 'Entrée solaire OK (MQTT gladys/solar/huawei) : puissance 1234 W.',
    }),
  });
  assert.match(message.en, /Solar OK/);
  assert.match(message.fr, /Entrée solaire OK/);
});

test('findBlueprintByDevice routes the device back to its blueprint', () => {
  const gladys = createFakeGladys();
  assert.equal(findBlueprintByDevice(gladys, { external_id: meter.deviceExternalId(gladys) }), meter);
  assert.equal(findBlueprintByDevice(gladys, { external_id: 'does-not-exist' }), undefined);
});
