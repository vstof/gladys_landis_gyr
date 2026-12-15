// -----------------------------------------------------------------------------
// P1 / DSMR telegram parser.
//
// A P1 port speaks DSMR (Dutch Smart Meter Requirements), the same framing in
// France (Linky, "port P1/P2") and in Belgium (Fluvius, CREG profile):
//
//   /ISk5M2EE5030512345\n            <- header line
//   0-0:96.1.1(4547453...)            <- OBIS identifier (hex-encoded text)
//   1-0:1.8.1(000123.456*kWh)         <- value * unit
//   1-0:1.7.0(00.312*kW)              <- instantaneous power (kW!)
//   0-0:96.14.0(0001)                 <- active tariff
//   \r\n!<hex-crc>\r\n                <- end of telegram
//
// This module turns that into a "readings" object, and accepts JSON payloads
// keyed by OBIS code (or by the usual friendly aliases) for the readers that
// already decode the telegram (MQTT / HTTP sources).
// -----------------------------------------------------------------------------

// A value keeps its unit aside: "00.312*kW" -> { value: 0.0312... } later
// converted per kind. Fields without a unit (tariff, identifiers) stay raw.
const OBIS_LINE = /^([0-9]{1,2}-[0-9]{1,2}:[0-9]+\.[0-9]+\.[0-9]+)\((.*)\)/;

// End of telegram: "!" followed by the 4 hex digits of the CRC, then a newline.
const TELEGRAM_END = /![0-9a-fA-F]{0,4}\r?\n/;

/**
 * @description Cut the complete telegrams out of a stream buffer.
 * The remainder stays in the buffer for the next chunk.
 * @param {string} buffer - Bytes received so far, as utf8.
 * @returns {{ telegrams: string[], rest: string }} Complete telegrams and the rest.
 * @example
 * extractTelegrams('/ISk5...\r\n!1234\r\n/ISk5...');
 */
export function extractTelegrams(buffer) {
  const telegrams = [];
  let rest = buffer;

  for (;;) {
    const end = TELEGRAM_END.exec(rest);
    if (end) {
      const cut = end.index + end[0].length;
      telegrams.push(rest.slice(0, cut));
      rest = rest.slice(cut);
      continue;
    }
    // No checksum line (some bridges strip it): two headers in a row means the
    // first telegram is complete.
    const nextHeader = rest.indexOf('\n/', 1);
    if (nextHeader !== -1) {
      telegrams.push(rest.slice(0, nextHeader + 1));
      rest = rest.slice(nextHeader + 1);
      continue;
    }
    break;
  }

  // A stuck stream must not grow the buffer forever: flush what we have.
  if (rest.length > 16384) {
    telegrams.push(rest);
    rest = '';
  }

  return { telegrams, rest };
}

function hexToText(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return hex;
  }
  let out = '';
  for (let i = 0; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  // The identifier is padded with spaces or NULs.
  return out.replace(/\0/g, '').trim();
}

/**
 * @description Parse one telegram into `{ code: { raw, value, unit } }`.
 * @param {string} raw - The complete telegram (or just its OBIS lines).
 * @returns {Record<string, { raw: string, value: number|string|null, unit: string|null }>}
 * @example
 * parseTelegram('1-0:1.7.0(00.312*kW)')['1-0:1.7.0'].value; // 0.0312
 */
export function parseTelegram(raw) {
  const fields = {};
  for (const line of String(raw).split(/\r?\n/)) {
    const match = OBIS_LINE.exec(line.trim());
    if (!match) {
      continue;
    }
    const [, code, body] = match;
    // Split "00.312*kW" into the value and its unit; a text field may contain
    // a '*' (the event log), so only the trailing unit-looking token counts.
    const star = body.lastIndexOf('*');
    let numeric = body;
    let unit = null;
    if (star !== -1) {
      const candidate = body.slice(star + 1).trim();
      if (/^[A-Za-zµ°/%]{1,6}$/.test(candidate)) {
        numeric = body.slice(0, star);
        unit = candidate;
      }
    }
    const trimmed = numeric.trim();
    // Identifiers are text even when they happen to contain digits only:
    // they must never be read as a number (4547... would become 4.5e+33).
    const looksHexId = code.endsWith('96.1.1') || code.endsWith('96.1.0');
    const isNumber = /^[+-]?\d+(\.\d+)?$/.test(trimmed);
    fields[code] = {
      raw: body,
      value: looksHexId ? hexToText(trimmed) : isNumber ? Number(trimmed) : trimmed,
      unit,
    };
  }
  return fields;
}

// OBIS -> what the reading means. Regexes handle the per-phase notation
// (1-0:32.7.0 / .1 / .2 = V on phase 1 / 2 / 3).
const OBIS_RULES = [
  { re: /^1-0:1\.7\.0$/, kind: 'power_import' },
  { re: /^1-0:2\.7\.0$/, kind: 'power_export' },
  { re: /^1-0:1\.8\.0$/, kind: 'energy_import_total' },
  { re: /^1-0:1\.8\.1$/, kind: 'energy_import_t1' },
  { re: /^1-0:1\.8\.2$/, kind: 'energy_import_t2' },
  { re: /^1-0:2\.8\.0$/, kind: 'energy_export_total' },
  { re: /^1-0:2\.8\.1$/, kind: 'energy_export_t1' },
  { re: /^1-0:2\.8\.2$/, kind: 'energy_export_t2' },
  { re: /^0-0:96\.14\.0$/, kind: 'tariff' },
  { re: /^0-0:96\.1\.[01]$/, kind: 'meter_id' },
  { re: /^0-0:1\.0\.0$/, kind: 'timestamp' },
  { re: /^1-0:32\.7\.([0-9])$/, kind: 'voltage', phase: 1 },
  { re: /^1-0:52\.7\.([0-9])$/, kind: 'current', phase: 1 },
  { re: /^0-0:96\.7\.21$/, kind: 'power_failures' },
  { re: /^0-0:96\.7\.19$/, kind: 'voltage_dips' },
  // cos φ: the direct OBIS exists on some meters (Austria, Lithuania, EON),
  // others only publish the reactive/apparent power it is derived from.
  { re: /^1-0:13\.7\.0$/, kind: 'power_factor' },
  { re: /^1-0:33\.7\.0$/, kind: 'power_factor_phase', phase: 1 },
  { re: /^1-0:53\.7\.0$/, kind: 'power_factor_phase', phase: 2 },
  { re: /^1-0:73\.7\.0$/, kind: 'power_factor_phase', phase: 3 },
  { re: /^1-0:3\.7\.0$/, kind: 'reactive_import' },
  { re: /^1-0:4\.7\.0$/, kind: 'reactive_export' },
  { re: /^1-0:9\.7\.0$/, kind: 'apparent_import' },
  { re: /^1-0:10\.7\.0$/, kind: 'apparent_export' },
];

// Friendly names used by the JSON publishers (ESP-DSMR, dsmr-reader, ESPHome
// templates...), normalized: lowercase, letters and digits only.
const JSON_ALIASES = {
  powerconsumption: 'power_import',
  powerconsumed: 'power_import',
  powerimport: 'power_import',
  importpower: 'power_import',
  instantaneousactivepowerimport: 'power_import',
  activepowerimport: 'power_import',
  powerproduction: 'power_export',
  powerproduced: 'power_export',
  powerexport: 'power_export',
  exportpower: 'power_export',
  instantaneousactivepowerexport: 'power_export',
  energyconsumption: 'energy_import_total',
  energyconsumed: 'energy_import_total',
  energyimport: 'energy_import_total',
  importenergy: 'energy_import_total',
  energyimport1: 'energy_import_t1',
  energyimportt1: 'energy_import_t1',
  energyimport2: 'energy_import_t2',
  energyimportt2: 'energy_import_t2',
  energyproduction: 'energy_export_total',
  energyproduced: 'energy_export_total',
  energyexport: 'energy_export_total',
  exportenergy: 'energy_export_total',
  energyexport1: 'energy_export_t1',
  energyexportt1: 'energy_export_t1',
  energyexport2: 'energy_export_t2',
  energyexportt2: 'energy_export_t2',
  tariff: 'tariff',
  activetariff: 'tariff',
  meterid: 'meter_id',
  meteridentifier: 'meter_id',
  voltage: 'voltage_1',
  voltagel1: 'voltage_1',
  voltagephase1: 'voltage_1',
  voltagel2: 'voltage_2',
  voltagephase2: 'voltage_2',
  voltagel3: 'voltage_3',
  voltagephase3: 'voltage_3',
  current: 'current_1',
  currentl1: 'current_1',
  currentphase1: 'current_1',
  currentl2: 'current_2',
  currentphase2: 'current_2',
  currentl3: 'current_3',
  currentphase3: 'current_3',
  powerfactor: 'power_factor',
  powerfactortotal: 'power_factor',
  cosphi: 'power_factor',
  powerfactorl1: 'power_factor_phase_1',
  powerfactorl2: 'power_factor_phase_2',
  powerfactorl3: 'power_factor_phase_3',
  reactivepower: 'reactive_import',
  reactivepowerimport: 'reactive_import',
  reactivepowerconsumption: 'reactive_import',
  reactivepowerexport: 'reactive_export',
  reactivepowerproduction: 'reactive_export',
  apparentpower: 'apparent_import',
  apparentpowerimport: 'apparent_import',
  apparentpowerexport: 'apparent_export',
};

const normalizeKey = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');

// A reading is a number once its unit is converted to the unit Gladys wants:
// power in W (P1 speaks kW), energy in kWh, voltage in V, current in A.
function toNumber(kind, value, unit) {
  if (typeof value !== 'number') {
    const parsed = Number(String(value).trim());
    if (!Number.isFinite(parsed)) {
      return null;
    }
    value = parsed;
  }
  const normalizedUnit = String(unit ?? '').toLowerCase();
  if (kind.startsWith('power_') && normalizedUnit === 'kw') {
    return value * 1000;
  }
  if (kind.startsWith('reactive_') && normalizedUnit === 'kvar') {
    return value * 1000;
  }
  if (kind.startsWith('apparent_') && normalizedUnit === 'kva') {
    return value * 1000;
  }
  if (kind.startsWith('energy_') && unit === 'Wh' && !unit.startsWith('kWh')) {
    return value / 1000;
  }
  return value;
}

// OBIS 13.7.0 is a ratio (0..1); a few firmwares publish 0..100 instead.
function normalizePowerFactor(value) {
  const number = Number(String(value).trim());
  if (!Number.isFinite(number) || number < 0) {
    return null;
  }
  return Math.min(1, number > 1 ? number / 100 : number);
}

function emptyReadings() {
  return {
    meter_id: null,
    timestamp: null,
    tariff: null,
    power: { import: null, export: null },
    energy: { import: { t1: null, t2: null, total: null }, export: { t1: null, t2: null, total: null } },
    voltage: { 1: null, 2: null, 3: null },
    current: { 1: null, 2: null, 3: null },
    power_factor: null,
    power_factor_phases: { 1: null, 2: null, 3: null },
    reactive: { import: null, export: null },
    apparent: { import: null, export: null },
  };
}

function assign(readings, kind, value, unit, phase) {
  if (value === null || value === undefined || value === '') {
    return;
  }
  switch (kind) {
    case 'power_import':
      readings.power.import = toNumber('power_import', value, unit);
      break;
    case 'power_export':
      readings.power.export = toNumber('power_export', value, unit);
      break;
    case 'energy_import_t1':
    case 'energy_import_t2':
    case 'energy_import_total':
    case 'energy_export_t1':
    case 'energy_export_t2':
    case 'energy_export_total': {
      const [, direction, tier] = kind.match(/^energy_(import|export)_(t1|t2|total)$/);
      readings.energy[direction][tier] = toNumber(`energy_${direction}`, value, unit);
      break;
    }
    case 'tariff':
      readings.tariff = String(value).trim();
      break;
    case 'meter_id':
      readings.meter_id = String(value).trim();
      break;
    case 'timestamp':
      readings.timestamp = String(value).trim();
      break;
    case 'voltage':
      readings.voltage[phase] = toNumber('voltage', value, unit);
      break;
    case 'current':
      readings.current[phase] = toNumber('current', value, unit);
      break;
    case 'power_factor': {
      const factor = normalizePowerFactor(value);
      if (factor !== null) {
        readings.power_factor = factor;
      }
      break;
    }
    case 'power_factor_phase': {
      const factor = normalizePowerFactor(value);
      if (factor !== null) {
        readings.power_factor_phases[phase] = factor;
      }
      break;
    }
    case 'reactive_import':
    case 'reactive_export':
      readings.reactive[kind === 'reactive_import' ? 'import' : 'export'] = toNumber(kind, value, unit);
      break;
    case 'apparent_import':
    case 'apparent_export':
      readings.apparent[kind === 'apparent_import' ? 'import' : 'export'] = toNumber(kind, value, unit);
      break;
    default:
      break;
  }
}

function kindForObis(code) {
  for (const rule of OBIS_RULES) {
    if (rule.re.test(code)) {
      return { kind: rule.kind, phase: rule.phase ? Number(code.slice(-1)) + rule.phase : undefined };
    }
  }
  return null;
}

/**
 * cos φ when the meter does not publish it directly. Priority: the OBIS value,
 * the mean of the per-phase values, P/sqrt(P²+Q²), P/S, then P/Σ(V·I) — the
 * last resort for the Linky frames that only carry active power, voltage and
 * current. No value at idle: cos φ is undefined when P = 0.
 */
function derivePowerFactor(readings) {
  if (Number.isFinite(readings.power_factor)) {
    return readings.power_factor;
  }
  const phases = [1, 2, 3].map((phase) => readings.power_factor_phases[phase]).filter(Number.isFinite);
  if (phases.length > 0) {
    return phases.reduce((sum, value) => sum + value, 0) / phases.length;
  }

  const importing = Math.abs(readings.power.import ?? 0) >= Math.abs(readings.power.export ?? 0);
  const direction = importing ? 'import' : 'export';
  const active = Math.abs(readings.power[direction] ?? 0);
  if (!(active > 0)) {
    return null;
  }
  const reactive = readings.reactive[direction];
  if (Number.isFinite(reactive) && reactive !== 0) {
    return Math.min(1, active / Math.hypot(active, reactive));
  }
  const apparent = readings.apparent[direction];
  if (Number.isFinite(apparent) && apparent > 0) {
    return Math.min(1, active / apparent);
  }

  let estimated = 0;
  for (const phase of [1, 2, 3]) {
    const volts = readings.voltage[phase];
    const amps = readings.current[phase];
    if (Number.isFinite(volts) && Number.isFinite(amps) && volts > 0 && amps > 0) {
      estimated += volts * amps;
    }
  }
  return estimated > 0 ? Math.min(1, active / estimated) : null;
}

function finalize(readings) {
  const factor = derivePowerFactor(readings);
  readings.power_factor = factor === null ? null : Math.max(0, Math.min(1, factor));
  return readings;
}

/**
 * @description Turn any payload (raw telegram, OBIS JSON, alias JSON) into one
 * readings object. Unknown payloads give an empty object of nulls rather than
 * an error: a partial update must not break the stream.
 * @param {string|object} payload - The raw text of the payload.
 * @returns {object} readings
 * @example
 * toReadings('/ISk5...\r\n1-0:1.7.0(00.500*kW)\r\n!12AB\r\n').power.import; // 500
 */
export function toReadings(payload) {
  const readings = emptyReadings();

  if (payload !== null && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload)) {
      const direct = kindForObis(key);
      if (direct) {
        assign(readings, direct.kind, value?.value ?? value, value?.unit, direct.phase);
        continue;
      }
      const alias = JSON_ALIASES[normalizeKey(key)];
      if (alias) {
        const phaseMatch = alias.match(/_([123])$/);
        assign(readings, phaseMatch ? alias.replace(/_[123]$/, '') : alias, value?.value ?? value, value?.unit, phaseMatch ? Number(phaseMatch[1]) : undefined);
      }
    }
    return finalize(readings);
  }

  const text = String(payload ?? '');
  const fields = parseTelegram(text);
  for (const [code, field] of Object.entries(fields)) {
    const match = kindForObis(code);
    if (match) {
      assign(readings, match.kind, field.value, field.unit, match.phase);
    }
  }
  return finalize(readings);
}

/**
 * @description Tell whether a payload carries anything this integration can use.
 * @param {object} readings - Result of toReadings.
 * @returns {boolean} True when at least one known reading is present.
 */
export function hasReadings(readings) {
  const values = [
    readings.power.import,
    readings.power.export,
    readings.energy.import.t1,
    readings.energy.import.t2,
    readings.energy.import.total,
    readings.energy.export.t1,
    readings.energy.export.t2,
    readings.energy.export.total,
    readings.voltage[1],
    readings.current[1],
    readings.power_factor,
    readings.tariff,
  ];
  return values.some((value) => value !== null && value !== undefined);
}
