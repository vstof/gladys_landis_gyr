// -----------------------------------------------------------------------------
// Widget 1 — the six-tile live summary.
//   1. current consumption + active tariff (device-bound tile: live)
//   2. today's consumption / injection
//   3. peak power today
//   4. total consumption per tariff (HP / HC)
//   5. autoconsumption %
//   6. the three phase voltages
// -----------------------------------------------------------------------------

import { W, round, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

const tariffLabel = (tariff) => (tariff === '2' ? 'HC / T2' : tariff === '1' ? 'HP / T1' : 'T1');

const pair = (a, b, digits = 1) => `${round(a, digits)}${b === null ? '' : `/${round(b, digits)}`}`;

export async function summaryWidget(gladys, { language = 'en' } = {}) {
  const stats = await snapshot();
  const live = stats.live ?? { voltage: {} };
  const tariff = tariffLabel(stats.live?.tariff);

  const components = [
    {
      type: 'value',
      device_feature: featureExternalId(gladys, 'power_import'),
      label: {
        en: `Consumption · ${tariff}`,
        fr: `Consommation · ${tariff}`,
      },
      icon: 'zap',
      color: W.WARNING,
    },
    {
      type: 'value',
      value: pair(stats.today.import, stats.today.export),
      unit: 'kWh',
      label: {
        en: 'Use / inject. today',
        fr: 'Conso / inject. jour',
      },
      icon: 'refresh-cw',
      color: W.PRIMARY,
    },
    {
      type: 'value',
      value: Math.round(stats.peak_w),
      unit: 'W',
      label: { en: 'Peak power today', fr: 'Pic aujourd’hui' },
      icon: 'trending-up',
      color: W.INFO,
    },
    {
      type: 'value',
      value: pair(stats.counters.import_t1, stats.counters.import_t2, 1),
      unit: 'kWh',
      label: { en: 'Total HP / HC', fr: 'Total HP / HC' },
      icon: 'bar-chart-2',
      color: W.SUCCESS,
    },
  ];

  if (stats.autoconsumption !== null) {
    components.push({
      type: 'value',
      value: round(stats.autoconsumption, 1),
      unit: '%',
      label: { en: 'Autoconsumption', fr: 'Autoconsommation' },
      icon: 'sun',
      color: W.SUCCESS,
    });
  }

  const voltages = [1, 2, 3].map((phase) => (Number.isFinite(live.voltage?.[phase]) ? Math.round(live.voltage[phase]) : null));
  if (voltages.some((value) => value !== null)) {
    components.push({
      type: 'value',
      value: voltages.map((value) => (value === null ? '\u2014' : String(value))).join('/'),
      unit: 'V',
      label: { en: 'Voltage L1 / L2 / L3', fr: 'Tension L1 / L2 / L3' },
      icon: 'activity',
      color: W.PRIMARY,
    });
  }

  return { ttl_seconds: 60, components };
}
