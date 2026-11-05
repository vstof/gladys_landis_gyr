// -----------------------------------------------------------------------------
// 30-minute production window tests: the tracker closes a window when the
// half-hour rolls over and survives a restart (shared storage).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProductionTracker, createMemoryStorage } from '../src/production.js';

const H = 30 * 60 * 1000;
const T0 = 10 * H; // an aligned half-hour slot

test('the first reading opens a window and produces nothing', async () => {
  const tracker = await createProductionTracker().load();
  assert.equal(await tracker.record('index', 1000, T0), null);
  assert.deepEqual(tracker.snapshot()['index'], { slotStart: T0, base: 1000 });
});

test('a reading inside the same window produces nothing', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('index', 1000, T0);
  assert.equal(await tracker.record('index', 1050, T0 + 5 * 60 * 1000), null);
  assert.equal(await tracker.record('index', 1200, T0 + H - 1), null, 'the base never moves inside a window');
});

test('the window closes on the next half-hour with the delta of the window', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('index', 1000, T0);
  await tracker.record('index', 1120, T0 + H - 1);
  const produced = await tracker.record('index', 1345.5, T0 + H);
  assert.equal(produced, 345.5, '1345.5 - 1000 of the window that just ended');
  assert.deepEqual(tracker.snapshot()['index'], { slotStart: T0 + H, base: 1345.5 });
});

test('a meter reset never produces a negative window', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('index', 5000, T0);
  const produced = await tracker.record('index', 10, T0 + H);
  assert.equal(produced, null);
  assert.equal(tracker.snapshot()['index'].base, 10, 'the new base follows the reset');
});

test('two skipped windows only report the last closed one', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('index', 0, T0);
  const produced = await tracker.record('index', 900, T0 + 2 * H);
  assert.equal(produced, 900, 'the whole gap lands in one publication');
  assert.equal(tracker.snapshot()['index'].slotStart, T0 + 2 * H);
});

test('the windows survive a restart through their storage', async () => {
  const storage = createMemoryStorage();
  const first = await createProductionTracker({ storage }).load();
  await first.record('index', 2000, T0);

  const second = await createProductionTracker({ storage }).load();
  assert.deepEqual(second.snapshot()['index'], { slotStart: T0, base: 2000 });
  assert.equal(await second.record('index', 2400, T0 + H), 400, 'the window continued across the restart');
});

test('each feature keeps its own window', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('t1', 100, T0);
  await tracker.record('t2', 900, T0);
  const t1 = await tracker.record('t1', 150, T0 + H);
  const t2 = await tracker.record('t2', 990, T0 + H);
  assert.equal(t1, 50);
  assert.equal(t2, 90);
});

test('reset forgets every window', async () => {
  const tracker = await createProductionTracker().load();
  await tracker.record('index', 100, T0);
  await tracker.reset();
  assert.deepEqual(tracker.snapshot(), {});
});
