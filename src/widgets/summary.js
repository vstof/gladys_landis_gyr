// -----------------------------------------------------------------------------
// Widget 1 — the summary card: six combined tiles and the four meter indices.
//   1. live consumption + active tariff (device-bound tile)
//   2. total consumption / solar share of consumption %
//   3. solar production / autoconsumption %
//   4. grid consumption HP / HC (today's index deltas, kWh)
//   5. grid injection HP / HC (today's index deltas, kWh)
//   6. cos φ % / L1 voltage / peak power (kW)
//   + the four absolute meter indices as labelled rows
//
// Each figure carries its own unit right after the number (e.g. "6 kWh/41,7 %").
// Gladys caps a tile's value at 12 characters, so the helper tries compact
// spellings and lower precision before falling back.
// -----------------------------------------------------------------------------

import { W, formatNumber, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

const tariffLabel = (tariff) => (tariff === '2' ? 'HC / T2' : tariff === '1' ? 'HP / T1' : 'T1');

/**
 * Join `[{ value, unit, decimals? }]` into a compact string with the unit after
 * each number, within Gladys' 12-character limit.
 */
function tileValue(parts, language) {
  const render = (digits, space) =>
    parts
      .map(({ value, unit, decimals = 1 }) =>
        `${formatNumber(value, language, Math.min(digits, decimals))}${space ? ' ' : ''}${unit}`,
      )
      .join('/');
  for (const [digits, space] of [
    [1, true],
    [1, false],
    [0, false],
  ]) {
    const text = render(digits, space);
    if (text.length <= 12) {
      return text;
    }
  }
  return render(0, false).slice(0, 12);
}

export async function summaryWidget(gladys, { language = 'en' } = {}) {
  const stats = await snapshot();
  const live = stats.live ?? { voltage: {} };
  const today = stats.today ?? {};
  const tariff = tariffLabel(stats.live?.tariff);
  const selfConsumed = Math.max(0, today.solar - today.export);
  const totalConsumption = today.import + selfConsumed;
  const solarShare =
    stats.autoconsumption !== null && totalConsumption > 0 ? (selfConsumed / totalConsumption) * 100 : null;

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
  ];

  if (solarShare !== null) {
    components.push({
      type: 'value',
      value: tileValue(
        [
          { value: totalConsumption, unit: 'kWh' },
          { value: solarShare, unit: '%' },
        ],
        language,
      ),
      label: { en: 'Total / solar share', fr: 'Total / part solaire' },
      icon: 'activity',
      color: W.PRIMARY,
    });
  } else {
    components.push({
      type: 'value',
      value: `${formatNumber(totalConsumption, language, 1)} kWh`,
      label: { en: 'Total consumption', fr: 'Consommation totale' },
      icon: 'activity',
      color: W.PRIMARY,
    });
  }

  if (stats.autoconsumption !== null) {
    components.push({
      type: 'value',
      value: tileValue(
        [
          { value: today.solar, unit: 'kWh' },
          { value: stats.autoconsumption, unit: '%' },
        ],
        language,
      ),
      label: { en: 'Solar / autoconsump.', fr: 'Solaire / autocons.' },
      icon: 'sun',
      color: W.SUCCESS,
    });
  }

  // Daily tariff deltas from the meter's cumulative indices (kWh), not live power.
  components.push(
    {
      type: 'value',
      value: tileValue(
        [
          { value: today.hp, unit: 'kWh' },
          { value: today.hc, unit: 'kWh' },
        ],
        language,
      ),
      label: { en: 'Grid HP / HC today', fr: 'Réseau HP/HC du jour' },
      icon: 'zap',
      color: W.WARNING,
    },
    {
      type: 'value',
      value: tileValue(
        [
          { value: today.export_hp, unit: 'kWh' },
          { value: today.export_hc, unit: 'kWh' },
        ],
        language,
      ),
      label: { en: 'Inject. HP / HC today', fr: 'Injection HP/HC du jour' },
      icon: 'refresh-cw',
      color: W.SUCCESS,
    },
  );

  // cos φ in %, L1 voltage in V and peak power in kW.
  const liveParts = [];
  if (Number.isFinite(live.power_factor)) {
    liveParts.push({ value: live.power_factor * 100, unit: '%', decimals: 0 });
  }
  if (Number.isFinite(live.voltage?.[1])) {
    liveParts.push({ value: live.voltage[1], unit: 'V', decimals: 0 });
  }
  liveParts.push({ value: stats.peak_w / 1000, unit: 'kW' });
  components.push({
    type: 'value',
    value: tileValue(liveParts, language),
    label: { en: 'cosφ % / V / peak kW', fr: 'cosφ % / V / pic kW' },
    icon: 'activity',
    color: W.INFO,
  });

  const indices = stats.indices ?? {};
  const indexRow = (label, value, color) => ({
    label,
    value: `${formatNumber(value, language, 1)} kWh`,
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
