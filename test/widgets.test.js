// -----------------------------------------------------------------------------
// Dashboard widgets: the summary card (live tiles + four meter indices) and
// the hour/day/month stacked energy chart. Content is checked against the
// core validator (what Gladys would silently drop/truncate).
// -----------------------------------------------------------------------------

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { setStatsDir, resetStats, recordReading, localDate } from '../src/stats.js';
import {
  WIDGET_KEYS,
  registerWidgets,
  resetNavStateForTests,
  summaryWidget,
  energyWidget,
  tariffsWidget,
} from '../src/widgets/index.js';

const dirs = [];
beforeEach(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'p1-widgets-'));
  dirs.push(dir);
  setStatsDir(dir);
  resetStats();
  resetNavStateForTests();
});
after(async () => {
  resetStats();
  for (const dir of dirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

const ids = (gladys) => gladys.externalIds('meter', 'p1-meter');
const today = () => localDate();
const GROUP = '\u202f';

async function seed(indices = { import_t1: 100, import_t2: 50, export_t1: 10, export_t2: 5 }) {
  await recordReading({
    date: today(),
    hour: new Date().getHours(),
    now: 100000,
    powerImport: 1200,
    voltage: { 1: 230, 2: 231, 3: 229 },
    current: { 1: 5, 2: 4, 3: 3 },
    tariff: '1',
    indices,
    solar: { total: 1000 },
  });
  const deltas = { import_t1: 2, import_t2: 1.5, export_t1: 1, export_t2: 0.5 };
  const next = Object.fromEntries(Object.entries(indices).map(([key, value]) => [key, value + (deltas[key] ?? 0)]));
  await recordReading({
    date: today(),
    hour: new Date().getHours(),
    now: 160000,
    powerImport: 3400,
    voltage: { 1: 230, 2: 231, 3: 229 },
    current: { 1: 5, 2: 4, 3: 3 },
    tariff: '2',
    indices: next,
    solar: { total: 1004 },
  });
}

const tiles = (content) => content.components.filter((c) => c.type === 'value');
const status = (content) => content.components.find((c) => c.type === 'status');

test('the summary renders exactly as sent: five tiles and one six-row status', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await summaryWidget(gladys, { language: 'fr' });
  assert.equal(tiles(content).length, 5);
  assert.equal(status(content).items.length, 6);
  assert.equal(content.components.filter((c) => c.type === 'chart').length, 0);
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the summary exposes total consumption, peak, solar production and autoconsumption', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await summaryWidget(gladys, { language: 'en' });
  const found = tiles(content);

  assert.equal(found[0].device_feature, ids(gladys).feature('power_import'), 'live consumption');
  assert.match(found[0].label.en, /T1|T2/);
  assert.equal(found[1].value, '6', '3.5 from the grid + 2.5 self-consumed solar');
  assert.equal(found[2].value, '3\u202f400', 'peak power, thousands grouped');
  assert.equal(found[3].value, '4', 'solar production');
  assert.equal(found[4].value, '62.5', '2.5 kWh self-consumed out of 4 kWh produced');
  const rows = status(content).items;
  assert.equal(rows[4].value, '1.5 kWh', 'injection today explains 100% autoconsumption');
  assert.equal(rows[5].value, '230 V', 'L1 voltage');
});

test('the summary shows cos φ only when the meter provides it', async () => {
  const gladys = createFakeGladys();
  await seed();
  const without = await summaryWidget(gladys, { language: 'fr' });
  assert.ok(!tiles(without).some((tile) => tile.label.fr?.includes('Facteur de puissance')));

  await recordReading({ date: today(), now: 220000, indices: { import_t1: 100 }, powerFactor: 0.92 });
  const content = await summaryWidget(gladys, { language: 'fr' });
  const tile = tiles(content).find((item) => item.label.fr?.includes('Facteur de puissance'));
  assert.equal(tile.value, '92');
  assert.equal(tile.unit, '%');
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the four meter indices replace the old HP/HC total tile', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await summaryWidget(gladys, { language: 'fr' });
  const rows = status(content).items;
  assert.deepEqual(rows.slice(0, 4).map((row) => row.label.fr), [
    'Index consommation (HP / T1)',
    'Index consommation (HC / T2)',
    'Index production (HP / T1)',
    'Index production (HC / T2)',
  ]);
  assert.deepEqual(rows.slice(0, 4).map((row) => row.value), ['102 kWh', '51,5 kWh', '11 kWh', '5,5 kWh']);
  assert.ok(!tiles(content).some((tile) => tile.label.fr === 'Total HP / HC'));
});

test('thousands use the narrow no-break space and decimals a comma in French', async () => {
  const gladys = createFakeGladys();
  await seed({ import_t1: 123456.7, import_t2: 5000, export_t1: 98765.4, export_t2: 250 });
  const content = await summaryWidget(gladys, { language: 'fr' });
  const rows = status(content).items;
  assert.equal(rows[0].value, `123${GROUP}458,7 kWh`);
  assert.equal(rows[2].value, `98${GROUP}766,4 kWh`);
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the summary degrades without a solar input', async () => {
  const gladys = createFakeGladys();
  await recordReading({ date: today(), indices: { import_t1: 10 } });
  await recordReading({ date: today(), now: 160000, indices: { import_t1: 11 } });
  const content = await summaryWidget(gladys, { language: 'fr' });
  assert.ok(!tiles(content).some((tile) => tile.unit === '%'), 'no invented autoconsumption');
  assert.equal(status(content).items.length, 5, 'the indices and injection are still shown');
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the energy chart stacks injection, grid and solar series', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await energyWidget(gladys, { language: 'en' });
  const chart = content.components.find((c) => c.type === 'chart');
  assert.equal(chart.chart_type, 'bar');
  assert.deepEqual(chart.series.map((series) => series.name.en), ['Injection', 'From the grid', 'From solar']);
  const hour = new Date().getHours();
  assert.equal(chart.series[0].points[hour].v, -1.5, 'injection is negative');
  assert.equal(chart.series[1].points[hour].v, 3.5, 'grid consumption');
  assert.equal(chart.series[2].points[hour].v, 2.5, 'solar self-consumption');
  assert.match(content.components[0].text.en, /6 kWh/, 'total consumption = grid + solar');
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the energy widget cycles Hour → Day → Month and clamps navigation', async () => {
  const gladys = createFakeGladys();
  registerWidgets(gladys);
  await seed();
  const action = gladys.handlers['widgetAction:p1_energy'];
  for (const label of ['View: Day', 'View: Month', 'View: Hour']) {
    await action('view_next');
    const content = await energyWidget(gladys, { language: 'en' });
    assert.equal(content.components.find((c) => c.type === 'button').label.en, label);
    assert.deepEqual(validateWidgetContent(content), []);
  }
  const toast = await action('nav');
  assert.match(toast.en, /previous|recorded/i);
});

test('the day view charts the days of the current month', async () => {
  const gladys = createFakeGladys();
  registerWidgets(gladys);
  await seed();
  await gladys.handlers['widgetAction:p1_energy']('view_day');
  const content = await energyWidget(gladys, { language: 'fr' });
  const chart = content.components.find((c) => c.type === 'chart');
  assert.ok(chart.series[0].points.length >= 1);
  assert.ok(chart.series[0].points.every((point) => point.t.startsWith(today().slice(0, 7))));
  assert.deepEqual(validateWidgetContent(content), []);
});

test('registerWidgets hooks only the declared widgets and their action', () => {
  const gladys = createFakeGladys();
  registerWidgets(gladys);
  assert.deepEqual(Object.values(WIDGET_KEYS), ['p1_summary', 'p1_energy', 'p1_tariffs']);
  for (const key of Object.values(WIDGET_KEYS)) {
    assert.equal(typeof gladys.handlers[`widget:${key}`], 'function');
  }
  assert.equal(typeof gladys.handlers['widgetAction:p1_energy'], 'function');
  assert.equal(gladys.handlers['widgetAction:p1_phases'], undefined, 'the phases widget is gone');
});

test('the tariffs widget shows the grid HP/HC of the day and the cumulated counters', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await tariffsWidget(gladys, { language: 'fr' });
  const found = tiles(content);

  assert.equal(found.length, 4);
  assert.equal(found[0].value, '2', 'HP / T1 of today');
  assert.equal(found[1].value, '1,5', 'HC / T2 of today');
  assert.equal(found[2].value, '3,5', 'total grid of today');
  assert.equal(found[3].device_feature, ids(gladys).feature('tariff'), 'active tariff');
  assert.deepEqual(status(content).items.map((item) => item.value), ['2 kWh', '1,5 kWh']);
  assert.deepEqual(validateWidgetContent(content), []);
});

test('every text of the widgets is a multi-language object or a plain string', async () => {
  const gladys = createFakeGladys();
  await seed();
  for (const widget of [summaryWidget, energyWidget, tariffsWidget]) {
    const content = await widget(gladys, { language: 'en' });
    for (const component of content.components) {
      const fields = ['label', 'title', 'unit', 'text', 'name'];
      if (component.type === 'status') {
        for (const item of component.items) {
          for (const field of ['label', 'value']) {
            const value = item[field];
            if (value === undefined) continue;
            assert.ok(
              typeof value === 'string' || (value.en !== undefined && value.fr !== undefined),
              `status.${field} is localizable`,
            );
          }
        }
      }
      for (const field of fields) {
        const value = component[field];
        if (value === undefined) continue;
        assert.ok(
          typeof value === 'string' || (value.en !== undefined && value.fr !== undefined),
          `${component.type}.${field} is localizable`,
        );
      }
    }
  }
});
