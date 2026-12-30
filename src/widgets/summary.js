// -----------------------------------------------------------------------------
// Widget 1 — the summary card: six combined tiles and the four meter indices.
//   1. live consumption + active tariff (device-bound tile)
//   2. total consumption / solar share of consumption %
//   3. solar production / autoconsumption %
//   4. grid consumption HP / HC
//   5. grid injection HP / HC
//   6. cos φ % / L1 voltage / peak power (kW)
//   + the four absolute meter indices as labelled rows
//
// Gladys caps a widget at 6 value tiles and a tile's value at 12 characters, so
// related figures share one tile with a "/" and the first number is rounded
// down if the combined string would not fit.
// -----------------------------------------------------------------------------

import { W, formatNumber, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

const tariffLabel = (tariff) => (tariff === '2' ? 'HC / T2' : tariff === '1' ? 'HP / T1' : 'T1');

const combined = (a, b, language, digitsA = 1, digitsB = 1) => {
  let text = `${formatNumber(a, language, digitsA)}/${formatNumber(b, language, digitsB)}`;
  if (text.length > 12 && digitsA > 0) {
    text = `${formatNumber(a, language, 0)}/${formatNumber(b, language, digitsB)}`;
  }
  return text;
};

export async function summaryWidget(gladys, { language = 'en' } = {}) {
  const stats = await snapshot();
  const live = stats.live ?? { voltage: {} };
  const today = stats.today ?? {};
  const tariff = tariffLabel(stats.live?.tariff);
  const selfConsumed = Math.max(0, today.solar - today.export);
  const totalConsumption = today.import + selfConsumed;
  const solarShare = totalConsumption > 0 ? (selfConsumed / totalConsumption) * 100 : null;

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
      value: solarShare === null ? formatNumber(totalConsumption, language, 1) : combined(totalConsumption, solarShare, language),
      unit: solarShare === null ? 'kWh' : 'kWh/%',
      label: { en: 'Total / solar share', fr: 'Total / part solaire' },
      icon: 'activity',
      color: W.PRIMARY,
    },
  ];

  if (stats.autoconsumption !== null) {
    components.push({
      type: 'value',
      value: combined(today.solar, stats.autoconsumption, language),
      unit: 'kWh/%',
      label: { en: 'Solar / autoconsump.', fr: 'Solaire / autocons.' },
      icon: 'sun',
      color: W.SUCCESS,
    });
  }

  components.push(
    {
      type: 'value',
      value: combined(today.hp, today.hc, language),
      unit: 'kWh',
      label: { en: 'Grid HP / HC', fr: 'Réseau HP / HC' },
      icon: 'zap',
      color: W.WARNING,
    },
    {
      type: 'value',
      value: combined(today.export_hp, today.export_hc, language),
      unit: 'kWh',
      label: { en: 'Inject. HP / HC', fr: 'Injection HP / HC' },
      icon: 'refresh-cw',
      color: W.SUCCESS,
    },
  );

  // cos φ in %, L1 voltage in V and peak power in kW, joined in one 12-char value.
  const liveParts = [];
  if (Number.isFinite(live.power_factor)) {
    liveParts.push(formatNumber(live.power_factor * 100, language));
  }
  if (Number.isFinite(live.voltage?.[1])) {
    liveParts.push(formatNumber(live.voltage[1], language));
  }
  liveParts.push(formatNumber(stats.peak_w / 1000, language, 1));
  components.push({
    type: 'value',
    value: liveParts.join('/'),
    label: { en: 'cosφ% / V / peak kW', fr: 'cosφ% / V / pic kW' },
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
