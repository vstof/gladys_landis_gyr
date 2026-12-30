// -----------------------------------------------------------------------------
// Widget 3 — grid consumption by tariff (HP / T1 and HC / T2):
//   - today's HP and HC taken from the grid, and their sum
//   - the active tariff (device-bound tile)
//   - cumulative HP / HC counters since the integration started
//
// Only what the meter actually reported is shown: a single-tariff meter has
// no HC delta, so its HC tile reads 0 kWh and HP holds the whole consumption.
// -----------------------------------------------------------------------------

import { W, formatNumber, featureExternalId } from './shared.js';
import { snapshot } from '../stats.js';

export async function tariffsWidget(gladys, { language = 'en' } = {}) {
  const stats = await snapshot();
  const today = stats.today ?? {};
  const counters = stats.counters ?? {};
  const hp = today.hp ?? 0;
  const hc = today.hc ?? 0;

  const components = [
    {
      type: 'value',
      value: formatNumber(hp, language, 1),
      unit: 'kWh',
      label: { en: 'Grid HP / T1 today', fr: 'Réseau HP / T1 jour' },
      icon: 'zap',
      color: W.WARNING,
    },
    {
      type: 'value',
      value: formatNumber(hc, language, 1),
      unit: 'kWh',
      label: { en: 'Grid HC / T2 today', fr: 'Réseau HC / T2 jour' },
      icon: 'moon',
      color: W.INFO,
    },
    {
      type: 'value',
      value: formatNumber(hp + hc, language, 1),
      unit: 'kWh',
      label: { en: 'Grid total today', fr: 'Réseau total jour' },
      icon: 'activity',
      color: W.PRIMARY,
    },
    {
      type: 'value',
      device_feature: featureExternalId(gladys, 'tariff'),
      label: { en: 'Active tariff', fr: 'Tarif actif' },
      icon: 'clock',
      color: W.SUCCESS,
    },
    {
      type: 'status',
      items: [
        {
          label: { en: 'Cumulated HP / T1', fr: 'Cumul HP / T1' },
          value: `${formatNumber(counters.import_t1 ?? 0, language, 1)} kWh`,
          color: W.WARNING,
        },
        {
          label: { en: 'Cumulated HC / T2', fr: 'Cumul HC / T2' },
          value: `${formatNumber(counters.import_t2 ?? 0, language, 1)} kWh`,
          color: W.INFO,
        },
      ],
    },
  ];

  return { ttl_seconds: 60, components };
}
