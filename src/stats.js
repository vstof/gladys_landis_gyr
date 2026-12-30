// -----------------------------------------------------------------------------
// Energy statistics of the P1 meter: per-tariff counters, daily / hourly /
// monthly consumption, injection and solar production, peak power and the
// per-phase energy estimate.
//
// The meter publishes cumulative indices. This module keeps the DELTAS between
// two readings (the energy really observed) in small buckets under /data — the
// only writable path of the Gladys sandbox. Gaps are honest: a day when the
// integration was offline is absent from the series, never invented as zero.
//
// Solar production cannot be seen by a P1 meter (it measures the grid exchange,
// not the roof). The caller feeds it from an optional MQTT/HTTP input fed by the
// huawei-sun2000 integration. With it:
//   solar self-consumption = solar production - injection
//   autoconsumption %     = solar self-consumption / solar production
// Without it, the solar fields stay at 0 and the widgets degrade gracefully.
// -----------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import path from 'node:path';

const FILE_NAME = 'linky-p1-stats.json';
const STORE_VERSION = 1;
const KEEP_DAYS = 400;
const KEEP_HOURS_DAYS = 40;
const KEEP_MONTHS = 25;

const INDEX_KEYS = [
  'import_t1',
  'import_t2',
  'import_total',
  'export_t1',
  'export_t2',
  'export_total',
];

let store = null;
let dataDir = process.env.DATA_DIR || '/data';

/** Local date of a timestamp, YYYY-MM-DD. */
export function localDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(dateKey, n) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

export function addMonths(monthKey, n) {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + n, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function dayDiff(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

const emptyBucket = () => ({
  import: 0,
  export: 0,
  solar: 0,
  hp: 0,
  hc: 0,
  export_hp: 0,
  export_hc: 0,
  phases: { 1: 0, 2: 0, 3: 0 },
});

function copyBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') {
    return emptyBucket();
  }
  return {
    import: Number(bucket.import) || 0,
    export: Number(bucket.export) || 0,
    solar: Number(bucket.solar) || 0,
    hp: Number(bucket.hp) || 0,
    hc: Number(bucket.hc) || 0,
    export_hp: Number(bucket.export_hp) || 0,
    export_hc: Number(bucket.export_hc) || 0,
    phases: {
      1: Number(bucket.phases?.[1]) || 0,
      2: Number(bucket.phases?.[2]) || 0,
      3: Number(bucket.phases?.[3]) || 0,
    },
  };
}

function emptyStore() {
  return {
    version: STORE_VERSION,
    last_date: null,
    peak_w: 0,
    today: emptyBucket(),
    counters: Object.fromEntries(INDEX_KEYS.map((key) => [key, 0])),
    baseline: Object.fromEntries(INDEX_KEYS.map((key) => [key, null])),
    last_index: Object.fromEntries(INDEX_KEYS.map((key) => [key, null])),
    solar_baseline: null,
    solar_last: null,
    last_read_at: null,
    live: {
      power_import: null,
      power_export: null,
      power_factor: null,
      tariff: null,
      voltage: { 1: null, 2: null, 3: null },
      current: { 1: null, 2: null, 3: null },
    },
    days: [],
    months: {},
    years: {},
    hours: {},
  };
}

/** Point the stats at a directory (tests only). Resets the cache. */
export function setStatsDir(dir) {
  dataDir = dir;
  store = null;
}

async function ensureLoaded() {
  if (store !== null) {
    return store;
  }
  const file = path.join(dataDir, FILE_NAME);
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    const base = emptyStore();
    store = { ...base, ...parsed };
    store.today = copyBucket(parsed.today);
    store.counters = { ...base.counters, ...(parsed.counters ?? {}) };
    store.baseline = { ...base.baseline, ...(parsed.baseline ?? {}) };
    store.last_index = { ...base.last_index, ...(parsed.last_index ?? {}) };
    store.live = {
      ...base.live,
      ...(parsed.live ?? {}),
      voltage: { ...base.live.voltage, ...(parsed.live?.voltage ?? {}) },
      current: { ...base.live.current, ...(parsed.live?.current ?? {}) },
    };
    if (!Array.isArray(store.days)) {
      store.days = [];
    }
    store.days = store.days.filter((entry) => entry && typeof entry.date === 'string');
    for (const field of ['months', 'years', 'hours']) {
      if (store[field] === null || typeof store[field] !== 'object' || Array.isArray(store[field])) {
        store[field] = {};
      }
    }
    store.version = STORE_VERSION;
  } catch {
    store = emptyStore();
  }
  return store;
}

async function persist() {
  const file = path.join(dataDir, FILE_NAME);
  const tmp = `${file}.tmp`;
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(store));
  await fs.rename(tmp, file);
}

function addBucket(target, source) {
  target.import += source.import;
  target.export += source.export;
  target.solar += source.solar;
  target.hp += source.hp;
  target.hc += source.hc;
  target.export_hp += source.export_hp;
  target.export_hc += source.export_hc;
  for (const phase of [1, 2, 3]) {
    target.phases[phase] += source.phases[phase];
  }
  return target;
}

function monthKeyOfOffset(offset) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function closeDay() {
  const date = store.last_date;
  if (date === null) {
    return;
  }
  const closed = { date, ...copyBucket(store.today), peak_w: store.peak_w };
  store.days.push(closed);
  const month = date.slice(0, 7);
  const year = date.slice(0, 4);
  store.months[month] = copyBucket(addBucket(copyBucket(store.months[month]), closed));
  store.years[year] = copyBucket(addBucket(copyBucket(store.years[year]), closed));
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - KEEP_DAYS);
  const cutoffDate = localDate(cutoff);
  while (store.days.length > 0 && store.days[0].date < cutoffDate) {
    store.days.shift();
  }
  const oldestMonth = monthKeyOfOffset(-KEEP_MONTHS);
  for (const key of Object.keys(store.months)) {
    if (key < oldestMonth) {
      delete store.months[key];
    }
  }
}

function pruneHours() {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - KEEP_HOURS_DAYS);
  const cutoffDate = localDate(cutoff);
  for (const key of Object.keys(store.hours)) {
    if (key < cutoffDate) {
      delete store.hours[key];
    }
  }
}

function book(date, hour, field, kwh, phase = null) {
  if (!(kwh > 0) || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    return;
  }
  if (phase === null) {
    store.today[field] += kwh;
  } else {
    store.today.phases[phase] += kwh;
  }
  let profile = store.hours[date];
  if (!profile || typeof profile !== 'object') {
    profile = {
      import: [],
      export: [],
      solar: [],
      hp: [],
      hc: [],
      export_hp: [],
      export_hc: [],
      phases: { 1: [], 2: [], 3: [] },
    };
    store.hours[date] = profile;
  }
  const target = phase === null ? profile[field] : profile.phases[phase];
  if (!Array.isArray(target) || target.length !== 24) {
    const fresh = new Array(24).fill(0);
    if (phase === null) {
      profile[field] = fresh;
    } else {
      profile.phases[phase] = fresh;
    }
  }
  const array = phase === null ? profile[field] : profile.phases[phase];
  array[hour] += kwh;
  pruneHours();
}

/**
 * Record one reading. Call on every pushed telegram (no throttle: the index
 * deltas must not miss energy).
 * @param {object} reading
 * @param {string} [reading.date] local date
 * @param {number} [reading.hour] local hour (0-23)
 * @param {number} [reading.now] timestamp in ms
 * @param {number|null} [reading.powerImport] W
 * @param {number|null} [reading.powerExport] W
 * @param {number|null} [reading.powerFactor] cos φ, 0..1
 * @param {object} [reading.voltage] { 1: V, 2: V, 3: V }
 * @param {object} [reading.current] { 1: A, 2: A, 3: A }
 * @param {string|null} [reading.tariff]
 * @param {object} [reading.indices] cumulative kWh by index key
 * @param {object} [reading.solar] { power: W, total: kWh, daily: kWh }
 * @returns {Promise<object>} `{ counters, tariff }` for the published features.
 */
export async function recordReading({
  date = localDate(),
  hour = new Date().getHours(),
  now = Date.now(),
  powerImport = null,
  powerExport = null,
  powerFactor = null,
  voltage = {},
  current = {},
  tariff = null,
  indices = {},
  solar = {},
} = {}) {
  const data = await ensureLoaded();

  if (data.last_date === null) {
    data.last_date = date;
  } else if (data.last_date !== date) {
    closeDay();
    data.last_date = date;
    data.today = emptyBucket();
    data.peak_w = 0;
    // The delta between the last reading of yesterday and the first one of
    // today happened overnight: it must be attributed to neither day.
    for (const key of INDEX_KEYS) {
      data.last_index[key] = null;
    }
    data.solar_last = null;
  }

  data.live.power_import = Number.isFinite(powerImport) ? powerImport : data.live.power_import;
  data.live.power_export = Number.isFinite(powerExport) ? powerExport : data.live.power_export;
  data.live.power_factor = Number.isFinite(powerFactor) ? powerFactor : data.live.power_factor;
  if (tariff !== null && tariff !== undefined) {
    data.live.tariff = String(tariff);
  }
  for (const phase of [1, 2, 3]) {
    if (Number.isFinite(voltage[phase])) {
      data.live.voltage[phase] = voltage[phase];
    }
    if (Number.isFinite(current[phase])) {
      data.live.current[phase] = current[phase];
    }
  }
  if (Number.isFinite(powerImport) && powerImport > data.peak_w) {
    data.peak_w = powerImport;
  }

  const elapsed = data.last_read_at === null ? 0 : now - data.last_read_at;
  const validElapsed = elapsed > 0 && elapsed <= 600000;

  // Per-tariff counters: kWh counted since the first reading of this plugin.
  for (const key of INDEX_KEYS) {
    const value = indices[key];
    if (!Number.isFinite(value) || value < 0) {
      continue;
    }
    if (data.baseline[key] === null || !Number.isFinite(data.baseline[key])) {
      data.baseline[key] = value;
    }
    data.counters[key] = Math.max(0, value - data.baseline[key]);
  }

  // Energy deltas: tiers win over the total, exactly like buildStates(), so a
  // meter publishing both is never counted twice.
  for (const direction of ['import', 'export']) {
    const t1 = indices[`${direction}_t1`];
    const t2 = indices[`${direction}_t2`];
    const total = indices[`${direction}_total`];
    const useTier = Number.isFinite(t1) || Number.isFinite(t2);
    const keys = useTier ? [`${direction}_t1`, `${direction}_t2`] : [`${direction}_total`];
    for (const key of keys) {
      const value = indices[key];
      const previous = data.last_index[key];
      if (Number.isFinite(value) && Number.isFinite(previous)) {
        const delta = value - previous;
        if (delta > 0 && delta < 100000) {
          book(date, hour, direction, delta);
          // HP/T1 and HC/T2 for import and export; a single-tariff meter goes to HP.
          book(date, hour, `${direction === 'export' ? 'export_' : ''}${key.endsWith('t2') ? 'hc' : 'hp'}`, delta);
        }
      }
      if (Number.isFinite(value)) {
        data.last_index[key] = value;
      }
    }
  }

  // Per-phase energy is an ESTIMATE: V x I integrated between two readings.
  if (validElapsed) {
    for (const phase of [1, 2, 3]) {
      const v = voltage[phase];
      const a = current[phase];
      if (Number.isFinite(v) && Number.isFinite(a) && v > 0 && a >= 0) {
        book(date, hour, 'phases', (v * a * elapsed) / 3600000000, phase);
      }
    }
  }

  // Solar: a cumulative production index is preferred (exact), otherwise
  // integrate the instantaneous power.
  const solarTotal = solar.total;
  if (Number.isFinite(solarTotal) && solarTotal >= 0) {
    if (data.solar_baseline === null || !Number.isFinite(data.solar_baseline)) {
      data.solar_baseline = solarTotal;
    }
    if (Number.isFinite(data.solar_last)) {
      const delta = solarTotal - data.solar_last;
      if (delta > 0 && delta < 100000) {
        book(date, hour, 'solar', delta);
      }
    }
    data.solar_last = solarTotal;
  } else if (Number.isFinite(solar.power) && solar.power > 0 && validElapsed) {
    book(date, hour, 'solar', (solar.power * elapsed) / 3600000000);
  }
  data.last_read_at = now;

  try {
    await persist();
  } catch {
    // A read-only /data must never break the meter's real-time path.
  }
  return { counters: { ...data.counters }, tariff: data.live.tariff };
}

/**
 * Consistent snapshot of the statistics, including the live values needed by
 * the overview widget (it is async on the first call of a process).
 */
export async function snapshot() {
  const data = await ensureLoaded();
  const today = copyBucket(data.today);
  const counters = { ...data.counters };
  // Single-tariff meters: the total is the only tariff — show it as T1.
  if (!counters.import_t1 && !counters.import_t2 && counters.import_total > 0) {
    counters.import_t1 = counters.import_total;
  }
  if (!counters.export_t1 && !counters.export_t2 && counters.export_total > 0) {
    counters.export_t1 = counters.export_total;
  }
  // The absolute meter indices (not the counters since the plugin started),
  // for the four-index row of the summary widget.
  const indices = { ...data.last_index };
  if (!Number.isFinite(indices.import_t1) && !Number.isFinite(indices.import_t2) && Number.isFinite(indices.import_total)) {
    indices.import_t1 = indices.import_total;
  }
  if (!Number.isFinite(indices.export_t1) && !Number.isFinite(indices.export_t2) && Number.isFinite(indices.export_total)) {
    indices.export_t1 = indices.export_total;
  }
  const monthKey = data.last_date ? data.last_date.slice(0, 7) : localDate().slice(0, 7);
  const yearKey = monthKey.slice(0, 4);
  const month = copyBucket(addBucket(copyBucket(data.months[monthKey]), today));
  const year = copyBucket(addBucket(copyBucket(data.years[yearKey]), today));
  const selfConsumed = Math.max(0, today.solar - today.export);
  return {
    date: data.last_date,
    today,
    peak_w: data.peak_w,
    counters,
    indices,
    autoconsumption: today.solar > 0 ? (selfConsumed / today.solar) * 100 : null,
    month,
    year,
    live: { ...data.live, voltage: { ...data.live.voltage }, current: { ...data.live.current } },
    days: data.days.slice(-30).map((entry) => ({ ...entry })),
    months: Object.entries(data.months)
      .filter(([key]) => key.startsWith(yearKey))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, bucket]) => ({ month: key, ...copyBucket(bucket) })),
  };
}

/** Forget everything (tests only). */
export function resetStats() {
  store = null;
}

/** Oldest recorded period, for the navigation buttons. */
export async function dataBounds() {
  const data = await ensureLoaded();
  let firstDay = null;
  for (const key of Object.keys(data.hours)) {
    if (firstDay === null || key < firstDay) {
      firstDay = key;
    }
  }
  if (data.days.length > 0 && (firstDay === null || data.days[0].date < firstDay)) {
    firstDay = data.days[0].date;
  }
  let firstMonth = null;
  for (const key of [
    ...Object.keys(data.months),
    ...Object.keys(data.hours),
    ...data.days.map((entry) => entry.date.slice(0, 7)),
  ]) {
    if (firstMonth === null || key < firstMonth) {
      firstMonth = key;
    }
  }
  return { firstDay, firstMonth };
}

/** Buckets of ONE day: the open today, a closed day, or null when unobserved. */
export async function dayTotals(dateKey) {
  const data = await ensureLoaded();
  if (dateKey === data.last_date) {
    return copyBucket(data.today);
  }
  const closed = data.days.find((entry) => entry.date === dateKey);
  return closed ? copyBucket(closed) : null;
}

/** Hourly profile of ONE day (24 kWh per series), or null. */
export async function hourlyFor(dateKey) {
  const data = await ensureLoaded();
  const profile = data.hours[dateKey];
  if (!profile) {
    return null;
  }
  return {
    import: [...(profile.import?.length === 24 ? profile.import : new Array(24).fill(0))],
    export: [...(profile.export?.length === 24 ? profile.export : new Array(24).fill(0))],
    solar: [...(profile.solar?.length === 24 ? profile.solar : new Array(24).fill(0))],
    hp: [...(profile.hp?.length === 24 ? profile.hp : new Array(24).fill(0))],
    hc: [...(profile.hc?.length === 24 ? profile.hc : new Array(24).fill(0))],
    export_hp: [...(profile.export_hp?.length === 24 ? profile.export_hp : new Array(24).fill(0))],
    export_hc: [...(profile.export_hc?.length === 24 ? profile.export_hc : new Array(24).fill(0))],
    phases: {
      1: [...(profile.phases?.[1]?.length === 24 ? profile.phases[1] : new Array(24).fill(0))],
      2: [...(profile.phases?.[2]?.length === 24 ? profile.phases[2] : new Array(24).fill(0))],
      3: [...(profile.phases?.[3]?.length === 24 ? profile.phases[3] : new Array(24).fill(0))],
    },
  };
}

/** Observed days of ONE month, oldest first, including today's partial. */
export async function daysOfMonth(monthKey) {
  const data = await ensureLoaded();
  const result = data.days.filter((entry) => entry.date.startsWith(monthKey)).map((entry) => ({
    date: entry.date,
    ...copyBucket(entry),
  }));
  if (data.last_date !== null && data.last_date.startsWith(monthKey)) {
    result.push({ date: data.last_date, ...copyBucket(data.today) });
  }
  return result.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Total of ONE month: closed bucket + today's partial, or null. */
export async function monthTotals(monthKey) {
  const data = await ensureLoaded();
  if (data.last_date === null) {
    return null;
  }
  const bucket = data.months[monthKey];
  if (bucket === undefined && !monthKey.startsWith(data.last_date.slice(0, 7))) {
    return null;
  }
  return copyBucket(addBucket(copyBucket(bucket), monthKey === data.last_date.slice(0, 7) ? data.today : emptyBucket()));
}

/** The last n closed days plus today, oldest first. */
export async function lastDays(n = 7) {
  const data = await ensureLoaded();
  const result = data.days.slice(-(n - 1)).map((entry) => ({ date: entry.date, ...copyBucket(entry) }));
  if (data.last_date !== null) {
    result.push({ date: data.last_date, ...copyBucket(data.today) });
  }
  return result;
}
