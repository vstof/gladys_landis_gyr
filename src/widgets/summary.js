// -----------------------------------------------------------------------------
// Widget 1 — the summary card.
//   - live consumption + active tariff (device-bound tile)
//   - today's total consumption (grid + self-consumed solar)
//   - peak power today
//   - solar production and autoconsumption % (when a solar input is configured)
//   - power factor cos φ (when the meter provides the values it needs)
//   - four absolute meter indices + today's injection / L1 voltage as rows
//
// Gladys caps a widget at 6 value tiles and a tile's value at 12 characters.
// The secondary figures and the four indices therefore live in a labelled
// status block, readable and never truncated.
// -----------------------------------------------------------------------------

import { W, formatNumber, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

const tariffLabel = (tariff) => (tariff === '2' ? 'HC / T2' : tariff === '1' ? 'HP / T1' : 'T1');

export async function summaryWidget(gladys, { language = 'en' } = {}) {
  const stats = await snapshot();
  const live = stats.live ?? { voltage: {} };
  const today = stats.today ?? {};
  const tariff = tariffLabel(stats.live?.tariff);
  const selfConsumed = Math.max(0, today.solar - today.export);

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
      // Everything that was consumed: what came from the grid plus the solar
      // production that did not go back to the grid (same rule as the chart).
      value: formatNumber(today.import + selfConsumed, language, 1),
      unit: 'kWh',
      label: { en: 'Total consumption', fr: 'Consommation totale' },
      icon: 'activity',
      color: W.PRIMARY,
    },
    {
      type: 'value',
      value: formatNumber(stats.peak_w, language),
      unit: 'W',
      label: { en: 'Peak power today', fr: 'Pic aujourd’hui' },
      icon: 'trending-up',
      color: W.INFO,
    },
  ];

  if (stats.autoconsumption !== null) {
    components.push({
      type: 'value',
      value: formatNumber(today.solar, language, 1),
      unit: 'kWh',
      label: { en: 'Solar production', fr: 'Production solaire' },
      icon: 'sun',
      color: W.WARNING,
    });
    components.push({
      type: 'value',
      value: formatNumber(stats.autoconsumption, language, 1),
      unit: '%',
      label: { en: 'Autoconsumption', fr: 'Autoconsommation' },
      icon: 'sun',
      color: W.SUCCESS,
    });
  }

  // cos φ is stored as a 0..1 ratio; only show it when P and S were available
  // (kVA OBIS, or the meter's per-phase voltages and currents).
  if (Number.isFinite(live.power_factor)) {
    components.push({
      type: 'value',
      value: formatNumber(live.power_factor * 100, language, 1),
      unit: '%',
      label: { en: 'Power factor (cos φ)', fr: 'Facteur de puissance' },
      icon: 'activity',
      color: W.INFO,
    });
  }

  const indices = stats.indices ?? {};
  const row = (label, value, color) => ({
    label,
    value: `${formatNumber(value, language, 1)} kWh`,
    color,
  });
  const items = [
    row(
      { en: 'Index consumption (HP / T1)', fr: 'Index consommation (HP / T1)' },
      indices.import_t1,
      W.PRIMARY,
    ),
    row(
      { en: 'Index consumption (HC / T2)', fr: 'Index consommation (HC / T2)' },
      indices.import_t2,
      W.INFO,
    ),
    row(
      { en: 'Index production (HP / T1)', fr: 'Index production (HP / T1)' },
      indices.export_t1,
      W.SUCCESS,
    ),
    row(
      { en: 'Index production (HC / T2)', fr: 'Index production (HC / T2)' },
      indices.export_t2,
      W.WARNING,
    ),
    row(
      { en: 'Injection today', fr: 'Injection aujourd’hui' },
      today.export,
      W.SUCCESS,
    ),
  ];
  if (Number.isFinite(live.voltage?.[1])) {
    items.push({
      label: { en: 'Voltage L1', fr: 'Tension L1' },
      value: `${formatNumber(live.voltage[1], language, 1)} V`,
      color: W.PRIMARY,
    });
  }
  components.push({ type: 'status', items });

  return { ttl_seconds: 60, components };
}
