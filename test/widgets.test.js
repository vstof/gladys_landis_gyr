// -----------------------------------------------------------------------------
// Dashboard widgets: the six-tile summary, the per-phase chart and the
// hour/day/month stacked energy chart. Content is checked against the core
// validator (what Gladys would silently drop/truncate).
// -----------------------------------------------------------------------------

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { setStatsDir, resetStats, recordReading, localDate, addDays, addMonths } from '../src/stats.js';
import { WIDGET_KEYS, registerWidgets, resetNavStateForTests, summaryWidget, phasesWidget, energyWidget } from '../src/widgets/index.js';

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

async function seed() {
  await recordReading({
    date: today(),
    hour: new Date().getHours(),
    now: 100000,
    powerImport: 1200,
    voltage: { 1: 230, 2: 231, 3: 229 },
    current: { 1: 5, 2: 4, 3: 3 },
    tariff: '1',
    indices: { import_t1: 100, import_t2: 50, export_t1: 10, export_t2: 5 },
    solar: { total: 1000 },
  });
  await recordReading({
    date: today(),
    hour: new Date().getHours(),
    now: 160000,
    powerImport: 3400,
    voltage: { 1: 230, 2: 231, 3: 229 },
    current: { 1: 5, 2: 4, 3: 3 },
    tariff: '2',
    indices: { import_t1: 102, import_t2: 51.5, export_t1: 11, export_t2: 5.5 },
    solar: { total: 1004 },
  });
}

const tiles = (content) => content.components.filter((c) => c.type === 'value');

test('the summary shows six tiles and renders exactly as sent', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await summaryWidget(gladys, { language: 'fr' });
  assert.equal(tiles(content).length, 6);
  assert.equal(content.components.filter((c) => c.type === 'chart').length, 0);
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the summary exposes consumption, peak, tariffs, autoconsumption and voltages', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await summaryWidget(gladys, { language: 'en' });
  const found = tiles(content);

  assert.equal(found[0].device_feature, ids(gladys).feature('power_import'), 'live consumption');
  assert.match(found[0].label.en, /T1|T2/);
  assert.equal(found[1].value, '3.5/1.5', 'today import / injection');
  assert.equal(found[2].value, 3400, 'peak power today');
  assert.equal(found[3].value, '2/1.5', 'consumption counted per tariff since the plugin started');
  assert.equal(found[4].value, 62.5, '2.5 kWh self-consumed out of 4 kWh produced');
  assert.equal(found[5].value, '230/231/229', 'three phase voltages');
});

test('the summary degrades without a solar input', async () => {
  const gladys = createFakeGladys();
  await recordReading({ date: today(), indices: { import_t1: 10 } });
  await recordReading({ date: today(), now: 160000, indices: { import_t1: 11 } });
  const content = await summaryWidget(gladys, { language: 'fr' });
  assert.ok(!tiles(content).some((tile) => tile.unit === '%'), 'no invented autoconsumption');
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the phases widget shows three live tiles, one chart and four buttons', async () => {
  const gladys = createFakeGladys();
  await seed();
  const content = await phasesWidget(gladys, { language: 'fr' });
  assert.equal(tiles(content).length, 3);
  assert.deepEqual(tiles(content).map((tile) => tile.label.fr), ['Phase A', 'Phase B', 'Phase C']);
  const chart = content.components.find((c) => c.type === 'chart');
  assert.equal(chart.series.length, 3, 'one series per phase');
  assert.equal(chart.series[0].points.length, 24, 'hourly by default');
  assert.equal(content.components.filter((c) => c.type === 'button').length, 4);
  assert.deepEqual(validateWidgetContent(content), []);
});

test('the phases widget switches to the 7-day view', async () => {
  const gladys = createFakeGladys();
  registerWidgets(gladys);
  await seed();
  await gladys.handlers['widgetAction:p1_phases']('view_week');
  const content = await phasesWidget(gladys, { language: 'en' });
  const chart = content.components.find((c) => c.type === 'chart');
  assert.equal(chart.series[0].points.length, 7);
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

test('registerWidgets hooks all widget and action keys', () => {
  const gladys = createFakeGladys();
  registerWidgets(gladys);
  for (const key of Object.values(WIDGET_KEYS)) {
    assert.equal(typeof gladys.handlers[`widget:${key}`], 'function');
  }
  assert.equal(typeof gladys.handlers['widgetAction:p1_phases'], 'function');
  assert.equal(typeof gladys.handlers['widgetAction:p1_energy'], 'function');
});

test('every text of the widgets is a multi-language object or a plain string', async () => {
  const gladys = createFakeGladys();
  await seed();
  for (const widget of [summaryWidget, phasesWidget, energyWidget]) {
    const content = await widget(gladys, { language: 'en' });
    for (const component of content.components) {
      for (const field of ['label', 'title', 'unit', 'text', 'name']) {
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
