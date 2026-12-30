// -----------------------------------------------------------------------------
// Device type: ELECTRICITY METER read through its P1 / DSMR port
// (Landis+Gyr E360-3P, Linky, Fluvius...).
//
// One meter = one Gladys device, read-only: the values arrive from the source
// chosen in the configuration (TCP / MQTT / HTTP), pushed as telegrams come in
// and re-asserted at the poll cadence.
//
// Energy history: Gladys DERIVES the 30-minute consumption curve itself from a
// published index (it creates `<index>_consumption` when the device is created,
// then computes its deltas every 30 minutes). Nothing derives a production
// curve, so this integration closes those windows itself (src/production.js)
// and publishes them as `thirty-minutes-production` states.
//
// Tier indices (HP / HC) and the total index are never published together:
// publishing both would make the derived consumptions overlap and double-count
// in the dashboards. Tiers win when the meter reports them.
// -----------------------------------------------------------------------------

import {
  createLogger,
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
  DEVICE_POLL_FREQUENCIES,
} from '@gladysassistant/integration-sdk';
import { toReadings, hasReadings } from '../dsmr.js';
import { createProductionTracker, createFileStorage } from '../production.js';
import { localDate, recordReading } from '../stats.js';
import { getSolarSnapshot, probeSolarInput } from '../solar.js';
import { probe, describeReadings } from '../probe.js';

const DEVICE_TYPE = 'meter';

// Stable identifier: one integration instance drives one meter (an external_id
// is forever: it keys the device, its history, its scenes and dashboards).
const PLATFORM_DEVICE_ID = 'p1-meter';

const logger = createLogger({ name: DEVICE_TYPE });

// A P1 port speaks every second: without a throttle a house load would write
// thousands of states a day. Values are published at most every 30 s, and the
// SDK re-asserts them every 30 minutes (heartbeat) in case Gladys missed some.
const PUBLISH_THROTTLE_MS = 30 * 1000;
const HEARTBEAT_MS = 30 * 60 * 1000;

const FEATURE = {
  POWER_IMPORT: 'power_import',
  POWER_EXPORT: 'power_export',
  POWER_FACTOR: 'power_factor',
  ENERGY_IMPORT_T1: 'energy_import_t1',
  ENERGY_IMPORT_T2: 'energy_import_t2',
  ENERGY_IMPORT_TOTAL: 'energy_import_total',
  ENERGY_EXPORT_T1: 'energy_export_t1',
  ENERGY_EXPORT_T2: 'energy_export_t2',
  ENERGY_EXPORT_TOTAL: 'energy_export_total',
  PRODUCTION_T1: 'production_t1',
  PRODUCTION_T2: 'production_t2',
  PRODUCTION_TOTAL: 'production_total',
  VOLTAGE_1: 'voltage_1',
  VOLTAGE_2: 'voltage_2',
  VOLTAGE_3: 'voltage_3',
  CURRENT_1: 'current_1',
  CURRENT_2: 'current_2',
  CURRENT_3: 'current_3',
  TARIFF: 'tariff',
  METER_ID: 'meter_id',
  COUNTER_IMPORT_T1: 'counter_import_t1',
  COUNTER_IMPORT_T2: 'counter_import_t2',
  COUNTER_EXPORT_T1: 'counter_export_t1',
  COUNTER_EXPORT_T2: 'counter_export_t2',
};

const TARIFF_OPTIONS = [
  { value: '1', label: 'Tarif 1 (HP)' },
  { value: '2', label: 'Tarif 2 (HC)' },
  { value: 'other', label: 'Autre' },
];

// Module-level state: the source pushes outside of any Gladys call.
let productionTracker = null;
let lastPayloadAt = null;
let lastConnectionState = null;
const lastPublishedAt = new Map();

const storageFile = () => `${process.env.DATA_DIR || '/data'}/linky-p1-production.json`;

async function getTracker() {
  if (!productionTracker) {
    productionTracker = await createProductionTracker({ storage: createFileStorage(storageFile()) }).load();
  }
  return productionTracker;
}

/**
 * @description Forget the throttles, the liveness and the windows (config
 * change, tests).
 * @param {object} [tracker] - Replacement tracker (tests).
 */
export function resetMeterCache(tracker = null) {
  productionTracker = tracker;
  lastPayloadAt = null;
  lastConnectionState = null;
  lastPublishedAt.clear();
}

/**
 * @description Report the unit status to Gladys, on change only.
 * @param {object} gladys
 * @param {boolean} reachable
 * @param {string} [message]
 */
export function reportConnection(gladys, reachable, message) {
  if (lastConnectionState === reachable) {
    return Promise.resolve();
  }
  lastConnectionState = reachable;
  if (reachable) {
    return gladys.setConnectionStatus(true).catch((error) => logger.debug('status not published', error));
  }
  const reason = String(message ?? 'no data').slice(0, 160);
  return gladys
    .setConnectionStatus(false, { en: `Meter unreachable: ${reason}`, fr: `Compteur injoignable : ${reason}` })
    .catch((error) => logger.debug('status not published', error));
}

/**
 * @description Status reported by the source itself (socket closed, broker
 * lost, HTTP error). Data still wins: a payload received afterwards reports
 * the meter reachable again.
 * @param {object} gladys
 * @param {{ connected: boolean, message?: string }} status
 */
export function setSourceStatus(gladys, status) {
  if (!status.connected) {
    return reportConnection(gladys, false, status.message);
  }
  // Connected but silent is not reachable: wait for the first payload.
  return Promise.resolve();
}

function isTierUsed(readings, direction) {
  return Number.isFinite(readings.energy[direction].t1) || Number.isFinite(readings.energy[direction].t2);
}

function normalizeTariff(value) {
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    return String(Number(raw));
  }
  return raw;
}

/**
 * @description Turn one reading into the Gladys states.
 * @param {object} ids - `gladys.externalIds(...)` of the device.
 * @param {object} readings - Result of toReadings().
 * @returns {Array<object>} batch for publishChangedStates / publishStates
 */
export function buildStates(ids, readings) {
  const states = [];
  const addNumber = (key, value) => {
    if (Number.isFinite(value)) {
      states.push({ device_feature_external_id: ids.feature(key), state: value });
    }
  };
  const addText = (key, value) => {
    if (value !== null && value !== undefined && value !== '') {
      states.push({ device_feature_external_id: ids.feature(key), text: String(value) });
    }
  };

  addNumber(FEATURE.POWER_IMPORT, readings.power.import);
  addNumber(FEATURE.POWER_EXPORT, readings.power.export);
  // cos φ is a ratio (0..1); the feature is displayed in percent like the
  // autoconsumption of the summary widget.
  addNumber(FEATURE.POWER_FACTOR, Number.isFinite(readings.power_factor) ? readings.power_factor * 100 : null);

  // Tiers first: a total published next to them would overlap.
  if (isTierUsed(readings, 'import')) {
    addNumber(FEATURE.ENERGY_IMPORT_T1, readings.energy.import.t1);
    addNumber(FEATURE.ENERGY_IMPORT_T2, readings.energy.import.t2);
  } else {
    addNumber(FEATURE.ENERGY_IMPORT_TOTAL, readings.energy.import.total);
  }
  if (isTierUsed(readings, 'export')) {
    addNumber(FEATURE.ENERGY_EXPORT_T1, readings.energy.export.t1);
    addNumber(FEATURE.ENERGY_EXPORT_T2, readings.energy.export.t2);
  } else {
    addNumber(FEATURE.ENERGY_EXPORT_TOTAL, readings.energy.export.total);
  }

  for (const phase of [1, 2, 3]) {
    addNumber(FEATURE[`VOLTAGE_${phase}`], readings.voltage[phase]);
    addNumber(FEATURE[`CURRENT_${phase}`], readings.current[phase]);
  }

  addText(FEATURE.TARIFF, readings.tariff === null ? null : normalizeTariff(readings.tariff));
  addText(FEATURE.METER_ID, readings.meter_id);

  return states;
}

/**
 * @description The four per-tariff counters (kWh counted since the plugin
 * started). A single-tariff meter's total is reported as T1.
 * @param {object} ids
 * @param {object} counters - `stats.counters`
 */
export function buildCounterStates(ids, counters) {
  if (!counters) {
    return [];
  }
  const value = (primary, secondary) => {
    const kwh = counters[primary];
    if (Number.isFinite(kwh) && kwh > 0) {
      return kwh;
    }
    if (secondary && Number.isFinite(counters[secondary])) {
      return counters[secondary];
    }
    return kwh;
  };
  const pairs = [
    [FEATURE.COUNTER_IMPORT_T1, 'import_t1', 'import_total'],
    [FEATURE.COUNTER_IMPORT_T2, 'import_t2', null],
    [FEATURE.COUNTER_EXPORT_T1, 'export_t1', 'export_total'],
    [FEATURE.COUNTER_EXPORT_T2, 'export_t2', null],
  ];
  const states = [];
  for (const [key, primary, secondary] of pairs) {
    const kwh = value(primary, secondary);
    if (Number.isFinite(kwh)) {
      states.push({ device_feature_external_id: ids.feature(key), state: kwh });
    }
  }
  return states;
}

/**
 * @description Keep at most one state per feature every PUBLISH_THROTTLE_MS.
 * @param {Array<object>} states
 * @param {number} now
 */
function applyThrottle(states, now) {
  return states.filter((state) => {
    const key = state.device_feature_external_id;
    if (state.text !== undefined) {
      return true; // a text value only changes rarely: never worth delaying
    }
    const last = lastPublishedAt.get(key);
    if (last !== undefined && now - last < PUBLISH_THROTTLE_MS) {
      return false;
    }
    lastPublishedAt.set(key, now);
    return true;
  });
}

async function updateProductionWindows(gladys, ids, readings, now) {
  const tracker = await getTracker();
  const windows = [
    [FEATURE.ENERGY_EXPORT_T1, FEATURE.PRODUCTION_T1, readings.energy.export.t1],
    [FEATURE.ENERGY_EXPORT_T2, FEATURE.PRODUCTION_T2, readings.energy.export.t2],
    [FEATURE.ENERGY_EXPORT_TOTAL, FEATURE.PRODUCTION_TOTAL, readings.energy.export.total],
  ];
  for (const [indexKey, productionKey, value] of windows) {
    if (!Number.isFinite(value)) {
      continue;
    }
    const closed = await tracker.record(ids.feature(indexKey), value, now);
    if (closed !== null) {
      await gladys.publishState(ids.feature(productionKey), closed);
    }
  }
}

export const meter = {
  key: DEVICE_TYPE,

  deviceExternalId(gladys) {
    return gladys.externalIds(DEVICE_TYPE, PLATFORM_DEVICE_ID).device;
  },

  buildDevice(gladys, config) {
    const ids = gladys.externalIds(DEVICE_TYPE, PLATFORM_DEVICE_ID);
    const index = (key, name) => ({
      name,
      external_id: ids.feature(key),
      category: DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR,
      type: DEVICE_FEATURE_TYPES.ENERGY_SENSOR.INDEX,
      unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
      min: 0,
      max: 100000000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    const productionIndex = (key, name) => ({
      name,
      external_id: ids.feature(key),
      category: DEVICE_FEATURE_CATEGORIES.ENERGY_PRODUCTION_SENSOR,
      type: DEVICE_FEATURE_TYPES.ENERGY_PRODUCTION_SENSOR.INDEX,
      unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
      min: 0,
      max: 100000000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    const productionWindow = (key, name) => ({
      name,
      external_id: ids.feature(key),
      category: DEVICE_FEATURE_CATEGORIES.ENERGY_PRODUCTION_SENSOR,
      type: DEVICE_FEATURE_TYPES.ENERGY_PRODUCTION_SENSOR.THIRTY_MINUTES_PRODUCTION,
      unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
      min: 0,
      max: 100000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    // A plain kWh value (NOT an index): the core would otherwise derive a
    // second consumption curve from it and double-count the meter's history.
    const counter = (key, name) => ({
      name,
      external_id: ids.feature(key),
      category: DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR,
      type: DEVICE_FEATURE_TYPES.ENERGY_SENSOR.ENERGY,
      unit: DEVICE_FEATURE_UNITS.KILOWATT_HOUR,
      min: 0,
      max: 100000000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    const power = (key, name, category, type) => ({
      name,
      external_id: ids.feature(key),
      category,
      type,
      unit: DEVICE_FEATURE_UNITS.WATT,
      min: 0,
      max: 100000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    const phase = (key, name, type, unit, max) => ({
      name,
      external_id: ids.feature(key),
      category: DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR,
      type,
      unit,
      min: 0,
      max,
      read_only: true,
      has_feedback: false,
      // Read live only: the voltage jitters every second and would flood the
      // history for no usable curve.
      keep_history: false,
    });

    return {
      name: 'Compteur P1 (Linky)',
      external_id: ids.device,
      // The sources push; the poll is the liveness check (see onPoll).
      should_poll: true,
      poll_frequency: DEVICE_POLL_FREQUENCIES.EVERY_MINUTES,
      features: [
        power(FEATURE.POWER_IMPORT, 'Puissance consommée', DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR, DEVICE_FEATURE_TYPES.ENERGY_SENSOR.POWER),
        power(
          FEATURE.POWER_EXPORT,
          'Puissance produite',
          DEVICE_FEATURE_CATEGORIES.ENERGY_PRODUCTION_SENSOR,
          DEVICE_FEATURE_TYPES.ENERGY_PRODUCTION_SENSOR.POWER,
        ),
        // No power-factor type in Gladys: a generic decimal in % is the only
        // representation the host validates and charts out of the box.
        {
          name: 'Facteur de puissance (cos phi)',
          external_id: ids.feature(FEATURE.POWER_FACTOR),
          category: DEVICE_FEATURE_CATEGORIES.ENERGY_SENSOR,
          type: DEVICE_FEATURE_TYPES.SENSOR.DECIMAL,
          unit: DEVICE_FEATURE_UNITS.PERCENT,
          min: 0,
          max: 100,
          read_only: true,
          has_feedback: false,
          keep_history: true,
        },
        index(FEATURE.ENERGY_IMPORT_T1, 'Index consommation (HP / T1)'),
        index(FEATURE.ENERGY_IMPORT_T2, 'Index consommation (HC / T2)'),
        index(FEATURE.ENERGY_IMPORT_TOTAL, 'Index consommation (total)'),
        productionIndex(FEATURE.ENERGY_EXPORT_T1, 'Index production (HP / T1)'),
        productionIndex(FEATURE.ENERGY_EXPORT_T2, 'Index production (HC / T2)'),
        productionIndex(FEATURE.ENERGY_EXPORT_TOTAL, 'Index production (total)'),
        productionWindow(FEATURE.PRODUCTION_T1, 'Production 30 min (HP / T1)'),
        productionWindow(FEATURE.PRODUCTION_T2, 'Production 30 min (HC / T2)'),
        productionWindow(FEATURE.PRODUCTION_TOTAL, 'Production 30 min (total)'),
        counter(FEATURE.COUNTER_IMPORT_T1, 'Compteur consommation HP / T1'),
        counter(FEATURE.COUNTER_IMPORT_T2, 'Compteur consommation HC / T2'),
        counter(FEATURE.COUNTER_EXPORT_T1, 'Compteur injection HP / T1'),
        counter(FEATURE.COUNTER_EXPORT_T2, 'Compteur injection HC / T2'),
        phase(FEATURE.VOLTAGE_1, 'Tension L1', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.VOLTAGE, DEVICE_FEATURE_UNITS.VOLT, 500),
        phase(FEATURE.VOLTAGE_2, 'Tension L2', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.VOLTAGE, DEVICE_FEATURE_UNITS.VOLT, 500),
        phase(FEATURE.VOLTAGE_3, 'Tension L3', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.VOLTAGE, DEVICE_FEATURE_UNITS.VOLT, 500),
        phase(FEATURE.CURRENT_1, 'Courant L1', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.CURRENT, DEVICE_FEATURE_UNITS.AMPERE, 999),
        phase(FEATURE.CURRENT_2, 'Courant L2', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.CURRENT, DEVICE_FEATURE_UNITS.AMPERE, 999),
        phase(FEATURE.CURRENT_3, 'Courant L3', DEVICE_FEATURE_TYPES.ENERGY_SENSOR.CURRENT, DEVICE_FEATURE_UNITS.AMPERE, 999),
        {
          name: 'Tarif actif',
          external_id: ids.feature(FEATURE.TARIFF),
          category: DEVICE_FEATURE_CATEGORIES.TEXT,
          type: DEVICE_FEATURE_TYPES.TEXT.SELECT,
          supported_options: TARIFF_OPTIONS,
          min: 0,
          max: 100,
          read_only: true,
          has_feedback: false,
          keep_history: false,
        },
        {
          name: 'Identifiant compteur',
          external_id: ids.feature(FEATURE.METER_ID),
          category: DEVICE_FEATURE_CATEGORIES.TEXT,
          type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
          min: 0,
          max: 100,
          read_only: true,
          has_feedback: false,
          keep_history: false,
        },
      ],
    };
  },

  /**
   * @description Hand a payload received from a source to Gladys.
   * @param {object} gladys
   * @param {string|object} payload - Raw telegram or JSON.
   * @returns {Promise<boolean>} True when the payload carried usable values.
   */
  async ingest(gladys, payload) {
    // Debug (LOG_LEVEL=debug): what the source actually sent, so an unknown
    // OBIS code or an unexpected JSON shape can be diagnosed from the logs.
    if (typeof payload === 'string') {
      logger.debug(`payload received (${payload.length} chars): ${payload.replace(/\s+/g, ' ').slice(0, 500)}`);
    } else {
      logger.debug(`payload received (json): ${JSON.stringify(payload).slice(0, 500)}`);
    }
    const readings = toReadings(payload);
    // The readings, nulls dropped: one line carrying only what the payload had.
    logger.debug(`readings: ${JSON.stringify(readings, (key, value) => (value === null ? undefined : value))}`);
    if (!hasReadings(readings)) {
      logger.debug('payload ignored: no known reading in it');
      return false;
    }
    const now = Date.now();
    lastPayloadAt = now;
    await reportConnection(gladys, true);

    const ids = gladys.externalIds(DEVICE_TYPE, PLATFORM_DEVICE_ID);
    // Record the energy before building the states: the per-tariff counters
    // are published in the same batch as the live readings.
    const solar = getSolarSnapshot();
    let counters = null;
    try {
      const recorded = await recordReading({
        date: localDate(),
        hour: new Date().getHours(),
        now,
        powerImport: readings.power.import,
        powerExport: readings.power.export,
        powerFactor: readings.power_factor,
        voltage: readings.voltage,
        current: readings.current,
        tariff: readings.tariff,
        indices: {
          import_t1: readings.energy.import.t1,
          import_t2: readings.energy.import.t2,
          import_total: readings.energy.import.total,
          export_t1: readings.energy.export.t1,
          export_t2: readings.energy.export.t2,
          export_total: readings.energy.export.total,
        },
        solar: { power: solar.power, total: solar.total, daily: solar.daily },
      });
      counters = recorded.counters;
    } catch (error) {
      logger.debug(`Statistics update failed: ${error.message}`);
    }
    const states = applyThrottle([...buildStates(ids, readings), ...buildCounterStates(ids, counters)], now);
    if (states.length > 0) {
      await gladys.publishChangedStates(states, { heartbeat: HEARTBEAT_MS });
    }
    await updateProductionWindows(gladys, ids, readings, now);
    return true;
  },

  // Manifest action: "Test the connection" (Configuration screen): opens the
  // configured source for a few seconds and reports what it read. `runProbe`
  // is injectable so the tests never open a socket (index.js uses the default).
  actions: {
    async test_connection(gladys, { config, runProbe = probe }) {
      const readings = await runProbe(config);
      await reportConnection(gladys, true);
      return describeReadings(readings);
    },

    // Manifest action: "Test the solar input" — diagnoses the MQTT/HTTP solar
    // link independently of the meter source.
    async test_solar_input(gladys, { config, runSolarProbe = probeSolarInput }) {
      return runSolarProbe(config);
    },
  },

  /**
   * @description Gladys polls once a minute: the sources push the data, so the
   * poll only checks that data still flows (a silent reader is a dead reader).
   */
  async onPoll(gladys, config) {    const threshold = Math.max(60_000, config.poll_frequency * 5 * 1000);
    if (lastPayloadAt !== null && Date.now() - lastPayloadAt > threshold) {
      await reportConnection(
        gladys,
        false,
        `no data received for ${Math.round((Date.now() - lastPayloadAt) / 1000)} s`,
      );
    }
  },
};
