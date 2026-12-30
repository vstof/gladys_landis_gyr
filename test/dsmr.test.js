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
  '1-0:52.7.0(229.8*V)',
  '1-0:72.7.0(231.0*V)',
  '1-0:31.7.0(001.190*A)',
  '1-0:51.7.0(000.900*A)',
  '1-0:71.7.0(001.300*A)',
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

test('toReadings computes cos φ from the active and apparent power (kW / kVA)', () => {
  const readings = toReadings('1-0:1.7.0(00.800*kW)\r\n1-0:9.7.0(01.000*kVA)');
  assert.equal(readings.apparent.import, 1000, 'kVA -> VA');
  assert.equal(readings.power_factor, 0.8);
});

test('cos φ follows the direction the meter is in', () => {
  const exporting = toReadings('1-0:2.7.0(00.500*kW)\r\n1-0:10.7.0(01.000*kVA)');
  assert.equal(exporting.power_factor, 0.5, 'the exported pair is used when exporting');
});

test('toReadings computes cos φ from V and A when the ORES P1 has no kVA OBIS', () => {
  const readings = toReadings([
    '1-0:1.7.0(00.184*kW)',
    '1-0:32.7.0(230*V)',
    '1-0:52.7.0(230*V)',
    '1-0:72.7.0(230*V)',
    '1-0:31.7.0(001*A)',
    '1-0:51.7.0(000*A)',
    '1-0:71.7.0(000*A)',
  ].join('\r\n'));
  assert.equal(readings.voltage[2], 230, '52.7.0 is L2 voltage, not L1 current');
  assert.equal(readings.current[1], 1, '31.7.0 is L1 current');
  assert.equal(readings.current[3], 0);
  assert.equal(readings.power_factor, 0.8, '184 W / (230*1 VA)');
});

test('toReadings has no power factor without power or apparent power, nor at idle', () => {
  assert.equal(toReadings('1-0:1.7.0(00.312*kW)').power_factor, null, 'no kVA and no V/A');
  assert.equal(toReadings('1-0:9.7.0(01.000*kVA)').power_factor, null, 'no active power');
  assert.equal(toReadings('1-0:1.7.0(00.000*kW)\r\n1-0:9.7.0(00.100*kVA)').power_factor, null, 'undefined at idle');
});

test('toReadings accepts the apparent power from a JSON payload', () => {
  assert.equal(toReadings({ power_consumption: 800, apparent_power: 1000 }).power_factor, 0.8);
});

test('hasReadings tells a usable payload from noise', () => {
  assert.equal(hasReadings(toReadings(TELEGRAM)), true);
  assert.equal(hasReadings(toReadings('hello world')), false);
  assert.equal(hasReadings(toReadings({ temperature: 21 })), false);
  assert.equal(hasReadings(toReadings('')), false);
});
