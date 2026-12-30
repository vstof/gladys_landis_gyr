// -----------------------------------------------------------------------------
// P1 statistics: per-tariff counters, deltas, day rollover, hourly profiles,
// per-phase estimate and solar/autoconsumption. All in a temp /data.
// -----------------------------------------------------------------------------

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  setStatsDir,
  resetStats,
  recordReading,
  snapshot,
  dayTotals,
  hourlyFor,
  localDate,
  addDays,
} from '../src/stats.js';

const dirs = [];
beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'p1-stats-'));
  dirs.push(dir);
  setStatsDir(dir);
  resetStats();
});
after(async () => {
  resetStats();
  for (const dir of dirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

const today = () => localDate();
const base = (overrides = {}) => ({
  date: today(),
  hour: 12,
  now: Date.now(),
  indices: {},
  ...overrides,
});

test('the first reading adopts the indices as a baseline, no counter yet', async () => {
  const result = await recordReading(
    base({ indices: { import_t1: 1000, import_t2: 500, export_t1: 40 } }),
  );
  assert.equal(result.counters.import_t1, 0);
  assert.equal(result.counters.import_t2, 0);
  const stats = await snapshot();
  assert.equal(stats.today.import, 0, 'nothing observed yet');
  assert.equal(stats.today.export, 0);
});

test('index deltas feed the per-tariff counters and today consumption', async () => {
  await recordReading(base({ now: 100000, indices: { import_t1: 1000, import_t2: 500, export_t1: 40, export_t2: 10 } }));
  await recordReading(
    base({
      now: 160000,
      indices: { import_t1: 1001.5, import_t2: 500.5, export_t1: 40.8, export_t2: 10.2 },
    }),
  );
  const stats = await snapshot();
  assert.ok(Math.abs(stats.counters.import_t1 - 1.5) < 1e-9);
  assert.ok(Math.abs(stats.counters.import_t2 - 0.5) < 1e-9);
  assert.ok(Math.abs(stats.counters.export_t1 - 0.8) < 1e-9);
  assert.ok(Math.abs(stats.counters.export_t2 - 0.2) < 1e-9);
  assert.ok(Math.abs(stats.today.import - 2) < 1e-9, 'HP + HC, no double count');
  assert.ok(Math.abs(stats.today.export - 1) < 1e-9);
});

test('today consumption is split between HP and HC', async () => {
  await recordReading(base({ indices: { import_t1: 100, import_t2: 50 } }));
  await recordReading(base({ now: 160000, indices: { import_t1: 102.5, import_t2: 51.5 } }));
  const stats = await snapshot();
  assert.ok(Math.abs(stats.today.hp - 2.5) < 1e-9);
  assert.ok(Math.abs(stats.today.hc - 1.5) < 1e-9);
  assert.ok(Math.abs(stats.today.hp + stats.today.hc - stats.today.import) < 1e-9);
  const hourly = await hourlyFor(today());
  assert.ok(Math.abs(hourly.hp[12] - 2.5) < 1e-9);
  assert.ok(Math.abs(hourly.hc[12] - 1.5) < 1e-9);
});

test('injection is split between HP and HC too', async () => {
  await recordReading(base({ indices: { export_t1: 10, export_t2: 5 } }));
  await recordReading(base({ now: 160000, indices: { export_t1: 11, export_t2: 6.5 } }));
  const stats = await snapshot();
  assert.ok(Math.abs(stats.today.export_hp - 1) < 1e-9);
  assert.ok(Math.abs(stats.today.export_hc - 1.5) < 1e-9);
  assert.ok(Math.abs(stats.today.export_hp + stats.today.export_hc - stats.today.export) < 1e-9);
});

test('a total index is used when the meter has no tiers', async () => {
  await recordReading(base({ indices: { import_total: 100, export_total: 20 } }));
  await recordReading(base({ indices: { import_total: 101.2, export_total: 20.3 } }));
  const stats = await snapshot();
  assert.ok(Math.abs(stats.counters.import_t1 - 1.2) < 1e-9, 'the total is reported as T1');
  assert.equal(stats.counters.import_t2, 0);
  assert.ok(Math.abs(stats.today.import - 1.2) < 1e-9);
});

test('the hourly profile keeps the observed hour only', async () => {
  await recordReading(base({ hour: 10, now: 100000, indices: { import_t1: 10 } }));
  await recordReading(base({ hour: 11, now: 160000, indices: { import_t1: 10.5 } }));
  const hourly = await hourlyFor(today());
  assert.equal(hourly.import.length, 24);
  assert.ok(Math.abs(hourly.import[11] - 0.5) < 1e-9);
  assert.equal(hourly.import.filter((v) => v > 0).length, 1, 'no fabricated history');
});

test('a new day closes the previous one into the days series', async () => {
  await recordReading(base({ date: addDays(today(), -1), indices: { import_t1: 10 } }));
  await recordReading(base({ date: addDays(today(), -1), now: 160000, indices: { import_t1: 13 } }));
  await recordReading(base({ indices: { import_t1: 14 } }));
  const stats = await snapshot();
  assert.equal(stats.days.length, 1);
  assert.equal(stats.days[0].date, addDays(today(), -1));
  assert.equal(stats.days[0].import, 3);
  assert.ok(Math.abs(stats.month.import - (3 + 0)) < 1e-9);
});

test('peak power is the maximum import power of the day', async () => {
  await recordReading(base({ powerImport: 1200, powerExport: 100 }));
  await recordReading(base({ powerImport: 3400 }));
  await recordReading(base({ powerImport: 2100 }));
  assert.equal((await snapshot()).peak_w, 3400);
});

test('the power factor stays live and survives a restart', async () => {
  await recordReading(base({ powerFactor: 0.91 }));
  assert.equal((await snapshot()).live.power_factor, 0.91);
  resetStats();
  assert.equal((await snapshot()).live.power_factor, 0.91);
});

test('per-phase energy integrates V x I between two readings', async () => {
  await recordReading(base({ now: 100000, voltage: { 1: 230, 2: 231, 3: 229 }, current: { 1: 10, 2: 5, 3: 0 } }));
  await recordReading(
    base({ now: 100000 + 600000, voltage: { 1: 230, 2: 231, 3: 229 }, current: { 1: 10, 2: 5, 3: 0 } }),
  );
  const stats = await snapshot();
  assert.ok(Math.abs(stats.today.phases[1] - (230 * 10 * 600000) / 3600000000) < 1e-9);
  assert.ok(Math.abs(stats.today.phases[2] - (231 * 5 * 600000) / 3600000000) < 1e-9);
  assert.equal(stats.today.phases[3], 0);
});

test('solar cumulative index gives self-consumption and autoconsumption', async () => {
  await recordReading(
    base({ now: 100000, indices: { import_t1: 100, export_t1: 10 }, solar: { total: 500 } }),
  );
  await recordReading(
    base({ now: 160000, indices: { import_t1: 100.5, export_t1: 11 }, solar: { total: 503 } }),
  );
  const stats = await snapshot();
  assert.ok(Math.abs(stats.today.solar - 3) < 1e-9);
  assert.ok(Math.abs(stats.today.export - 1) < 1e-9);
  assert.ok(Math.abs(stats.autoconsumption - (2 / 3) * 100) < 1e-6, '2 kWh self-consumed out of 3');
});

test('a solar power reading is integrated when no index is available', async () => {
  await recordReading(base({ now: 100000, solar: { power: 2000 } }));
  await recordReading(base({ now: 100000 + 600000, solar: { power: 3000 } }));
  // The latest power sample is held for the elapsed interval: 3 kW x 10 min.
  assert.ok(Math.abs((await snapshot()).today.solar - 0.5) < 1e-9);
});

test('stats survive a restart through the /data file', async () => {
  await recordReading(base({ indices: { import_t1: 10 } }));
  await recordReading(base({ now: 160000, indices: { import_t1: 12.5 } }));
  resetStats();
  const stats = await snapshot();
  assert.equal(stats.counters.import_t1, 2.5);
  assert.ok(Math.abs(stats.today.import - 2.5) < 1e-9);
});

test('dayTotals resolves today, a closed day and an unobserved day', async () => {
  await recordReading(base({ date: addDays(today(), -1), indices: { import_t1: 5 } }));
  await recordReading(base({ date: addDays(today(), -1), now: 160000, indices: { import_t1: 7 } }));
  await recordReading(base({ indices: { import_t1: 8 } }));
  assert.ok(Math.abs((await dayTotals(addDays(today(), -1))).import - 2) < 1e-9);
  assert.equal((await dayTotals(today())).import, 0);
  assert.equal(await dayTotals(addDays(today(), -10)), null);
});
