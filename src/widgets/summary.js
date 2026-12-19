// -----------------------------------------------------------------------------
// Widget 1 — the summary card.
//   - live consumption + active tariff (device-bound tile)
//   - today's consumption / injection
//   - peak power today
//   - autoconsumption %
//   - L1 voltage only
//   - the four absolute meter indices (consumption and production, HP / HC)
//
// Gladys caps a tile's value at 12 characters; four indices cannot fit there.
// They are shown as a labelled status block instead — four readable rows with
// their exact names, never a truncated number.
// -----------------------------------------------------------------------------

import { W, formatNumber, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

const tariffLabel = (tariff) => (tariff === '2' ? 'HC / T2' : tariff === '1' ? 'HP / T1' : 'T1');

const pair = (a, b, language, digits = 1) =>
  `${formatNumber(a, language, digits)}/${formatNumber(b, language, digits)}`;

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
      value: pair(stats.today.import, stats.today.export, language),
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
      value: formatNumber(stats.autoconsumption, language, 1),
      unit: '%',
      label: { en: 'Autoconsumption', fr: 'Autoconsommation' },
      icon: 'sun',
      color: W.SUCCESS,
    });
  }

  if (Number.isFinite(live.voltage?.[1])) {
    components.push({
      type: 'value',
      value: formatNumber(live.voltage[1], language, 1),
      unit: 'V',
      label: { en: 'Voltage L1', fr: 'Tension L1' },
      icon: 'activity',
      color: W.PRIMARY,
    });
  }

  // cos φ is stored as a 0..1 ratio; only show it when the meter published
  // both the active and the apparent power it is computed from.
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
  const indexRow = (label, value, color) => ({
    label,
    value: formatNumber(value, language, 1) + ' kWh',
    color,
  });
  components.push({
    type: 'status',
    items: [
      indexRow(
        { en: 'Index consumption (HP / T1)', fr: 'Index consommation (HP / T1)' },
        indices.import_t1,
        W.PRIMARY,
      ),
      indexRow(
        { en: 'Index consumption (HC / T2)', fr: 'Index consommation (HC / T2)' },
        indices.import_t2,
        W.INFO,
      ),
      indexRow(
        { en: 'Index production (HP / T1)', fr: 'Index production (HP / T1)' },
        indices.export_t1,
        W.SUCCESS,
      ),
      indexRow(
        { en: 'Index production (HC / T2)', fr: 'Index production (HC / T2)' },
        indices.export_t2,
        W.WARNING,
      ),
    ],
  });

  return { ttl_seconds: 60, components };
}
