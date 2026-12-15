// -----------------------------------------------------------------------------
// P1 / DSMR parser tests. Pure functions: no network, no fixture file.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractTelegrams, parseTelegram, toReadings, hasReadings } from '../src/dsmr.js';

const TELEGRAM = [
  '/ISk5M2EE5030512345',
  '0-0:96.1.1(454732303031)',
  '0-0:1.0.0(261105123000W)',
  '1-0:1.8.1(000123.456*kWh)',
  '1-0:1.8.2(000456.789*kWh)',
  '1-0:2.8.1(000000.111*kWh)',
  '1-0:1.7.0(00.312*kW)',
  '1-0:2.7.0(00.050*kW)',
  '0-0:96.14.0(0002)',
  '1-0:32.7.0(230.1*V)',
  '1-0:52.7.0(001.190*A)',
  '1-0:32.7.1(229.8*V)',
  '1-0:52.7.1(000.900*A)',
  '1-0:32.7.2(231.0*V)',
  '1-0:52.7.2(001.300*A)',
  '',
  '!1A2B\r\n',
].join('\r\n');

test('extractTelegrams keeps the whole telegram and the remainder apart', () => {
  const end = '!1A2B\r\n';
  const partial = TELEGRAM.slice(0, TELEGRAM.length - end.length);
  const first = extractTelegrams(partial);
  assert.deepEqual(first.telegrams, [], 'an incomplete telegram is not emitted');
  assert.ok(first.rest.length > 0);

  const complete = extractTelegrams(partial + end);
  assert.equal(complete.telegrams.length, 1);
  assert.ok(complete.telegrams[0].startsWith('/ISk5'));
  assert.ok(complete.telegrams[0].endsWith(end));
  assert.equal(complete.rest, '');
});

test('extractTelegrams cuts several telegrams of a stream', () => {
  const { telegrams, rest } = extractTelegrams(`${TELEGRAM}${TELEGRAM}part`);
  assert.equal(telegrams.length, 2, 'both complete telegrams are emitted');
  assert.equal(rest, 'part', 'the incomplete tail stays in the buffer');
});

test('extractTelegrams handles a reader that strips the checksum line', () => {
  const stripped = TELEGRAM.replace('!1A2B\r\n', '');
  const first = extractTelegrams(`${stripped}${stripped}`);
  assert.equal(first.telegrams.length, 1, 'the header of the next telegram closes the pending one');
  assert.equal(first.rest, stripped, 'the last one always waits for its own delimiter');

  const second = extractTelegrams(first.rest + stripped);
  assert.equal(second.telegrams.length, 1, 'one telegram of lag is the price of no delimiter');
});

test('extractTelegrams never lets the buffer grow forever', () => {
  const junk = '/never-ending'.repeat(2000);
  const { telegrams, rest } = extractTelegrams(junk);
  assert.equal(telegrams.length, 1);
  assert.equal(rest, '');
});

test('parseTelegram keeps the value, the unit and decodes the identifiers', () => {
  const fields = parseTelegram('1-0:1.7.0(00.312*kW)\r\n1-0:32.7.0(230.1*V)\r\n0-0:96.14.0(0002)');
  assert.equal(fields['1-0:1.7.0'].value, 0.312);
  assert.equal(fields['1-0:1.7.0'].unit, 'kW');
  assert.equal(fields['1-0:32.7.0'].value, 230.1);
  assert.equal(fields['0-0:96.14.0'].value, 2);
  assert.equal(fields['0-0:96.14.0'].unit, null, 'a tariff has no unit');

  const id = parseTelegram('0-0:96.1.1(454732303031)');
  assert.equal(id['0-0:96.1.1'].value, 'EG2001');
});

test('parseTelegram ignores lines that are not OBIS fields', () => {
  const fields = parseTelegram('/ISk5M2EE5030512345\nnot a field\n!1A2B');
  assert.deepEqual(fields, {});
});

test('toReadings converts the units to the ones Gladys wants', () => {
  const readings = toReadings(TELEGRAM);
  assert.equal(readings.power.import, 312, 'kW -> W');
  assert.equal(readings.power.export, 50, 'kW -> W');
  assert.equal(readings.energy.import.t1, 123.456, 'kWh kept');
  assert.equal(readings.energy.import.t2, 456.789);
  assert.equal(readings.energy.export.t1, 0.111);
  assert.equal(readings.voltage[1], 230.1);
  assert.equal(readings.voltage[2], 229.8);
  assert.equal(readings.voltage[3], 231.0);
  assert.equal(readings.current[1], 1.19);
  assert.equal(readings.current[3], 1.3);
  assert.equal(readings.tariff, '2');
  assert.equal(readings.meter_id, 'EG2001');
  assert.equal(readings.energy.import.total, null, 'no total in this telegram');
});

test('toReadings converts Wh into kWh', () => {
  const readings = toReadings('1-0:1.8.1(123456*Wh)\n1-0:1.7.0(500*W)');
  assert.equal(readings.energy.import.t1, 123.456);
  assert.equal(readings.power.import, 500, 'a value already in W is kept');
});

test('toReadings accepts a JSON payload keyed by OBIS code', () => {
  const readings = toReadings({ '1-0:1.7.0': 312, '1-0:1.8.1': 123.4, '1-0:32.7.0': 230.5, '0-0:96.14.0': 1 });
  assert.equal(readings.power.import, 312);
  assert.equal(readings.energy.import.t1, 123.4);
  assert.equal(readings.voltage[1], 230.5);
  assert.equal(readings.tariff, '1');
});

test('toReadings accepts a JSON payload using friendly names', () => {
  const readings = toReadings({
    power_consumption: 420,
    power_production: 150,
    energy_consumption: 1234.5,
    energy_production: 89.9,
    voltage_l2: 228.9,
    current_l3: 2.5,
    tariff: '0002',
    meter_id: 'P1-TEST',
  });
  assert.equal(readings.power.import, 420);
  assert.equal(readings.power.export, 150);
  assert.equal(readings.energy.import.total, 1234.5);
  assert.equal(readings.energy.export.total, 89.9);
  assert.equal(readings.voltage[2], 228.9);
  assert.equal(readings.current[3], 2.5);
  assert.equal(readings.tariff, '0002', 'a non numeric tariff is kept raw');
  assert.equal(readings.meter_id, 'P1-TEST');
});

test('toReadings reads the direct power-factor OBIS, ratio or percent', () => {
  assert.equal(toReadings('1-0:13.7.0(0.93)').power_factor, 0.93);
  assert.equal(toReadings('1-0:13.7.0(93)').power_factor, 0.93);
});

test('toReadings derives cos φ from the reactive power published by an E360', () => {
  const readings = toReadings('1-0:1.7.0(00.312*kW)\r\n1-0:3.7.0(00.100*kVAr)');
  assert.equal(readings.reactive.import, 100, 'kVAr -> VAr');
  assert.ok(Math.abs(readings.power_factor - 312 / Math.hypot(312, 100)) < 1e-9);
});

test('toReadings estimates cos φ from P, V and I when the frame has no reactive power', () => {
  const unity = toReadings('1-0:1.7.0(00.230*kW)\r\n1-0:32.7.0(230*V)\r\n1-0:52.7.0(1*A)');
  assert.equal(unity.power_factor, 1);
  const lagging = toReadings('1-0:1.7.0(00.161*kW)\r\n1-0:32.7.0(230*V)\r\n1-0:52.7.0(1*A)');
  assert.ok(Math.abs(lagging.power_factor - 0.7) < 1e-9);
});

test('toReadings has no power factor at idle and accepts JSON aliases', () => {
  assert.equal(toReadings('1-0:13.7.0(0.93)').power_factor, 0.93);
  assert.equal(toReadings('1-0:1.7.0(00.000*kW)').power_factor, null, 'cos φ is undefined at idle');
  assert.equal(toReadings({ cosphi: 0.9 }).power_factor, 0.9);
  assert.equal(toReadings({ power_factor: 0.95 }).power_factor, 0.95);
  assert.ok(
    Math.abs(toReadings({ power_factor_l1: 0.9, power_factor_l2: 0.8 }).power_factor - 0.85) < 1e-9,
    'per-phase values average into the total',
  );
});

test('hasReadings tells a usable payload from noise', () => {
  assert.equal(hasReadings(toReadings(TELEGRAM)), true);
  assert.equal(hasReadings(toReadings('hello world')), false);
  assert.equal(hasReadings(toReadings({ temperature: 21 })), false);
  assert.equal(hasReadings(toReadings('')), false);
});
