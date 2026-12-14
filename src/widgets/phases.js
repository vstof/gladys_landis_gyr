// -----------------------------------------------------------------------------
// Widget 2 — energy per phase A / B / C.
//
// A P1 telegram carries per-phase voltage and current but no per-phase energy
// register: the statistics integrate V x I between two readings. It is an
// ESTIMATE (labelled as such in the device documentation), honest about gaps.
// -----------------------------------------------------------------------------

import { W, round, dayLabel } from './shared.js';
import { dayTotals, hourlyFor, dataBounds, dayDiff, addDays, localDate, snapshot } from '../stats.js';

const VIEWS = ['hourly', 'week'];
const VIEW_TABS = {
  hourly: { en: 'Hour by hour', fr: 'Heure par heure' },
  week: { en: '7 days', fr: '7 jours' },
};
const PHASES = [1, 2, 3];
const phaseName = (phase) => ({ en: `Phase ${'ABC'[phase - 1]}`, fr: `Phase ${'ABC'[phase - 1]}` });

let phasesView = 'hourly';
let phasesDayOffset = 0;
let refresh = null;

export function setPhasesRefresh(fn) {
  refresh = fn;
}

async function clampOffset(offset) {
  const bounds = await dataBounds();
  const min = bounds.firstDay ? -dayDiff(bounds.firstDay, localDate()) : 0;
  return Math.min(0, Math.max(min, offset));
}

export async function handlePhasesAction(actionKey) {
  if (actionKey.startsWith('view_')) {
    const view = actionKey.slice('view_'.length);
    if (VIEWS.includes(view)) {
      phasesView = view;
      phasesDayOffset = 0;
      return { en: `Showing the ${VIEW_TABS[view].en.toLowerCase()} view`, fr: `Vue ${VIEW_TABS[view].fr.toLowerCase()} affichée` };
    }
  }
  const forward = actionKey === 'nav_next';
  const step = phasesView === 'week' ? 7 : 1;
  const requested = phasesDayOffset + (forward ? step : -step);
  const clamped = await clampOffset(requested);
  phasesDayOffset = clamped;
  try {
    refresh?.();
  } catch {
    // fire-and-forget
  }
  if (clamped !== requested) {
    return forward
      ? { en: 'Already showing the current period', fr: 'Période courante déjà affichée' }
      : { en: 'No recorded data before this period', fr: 'Pas de données enregistrées avant cette période' };
  }
  return forward
    ? { en: 'Showing the next period', fr: 'Période suivante affichée' }
    : { en: 'Showing the previous period', fr: 'Période précédente affichée' };
}

export async function phasesWidget(gladys, { language = 'en' } = {}) {
  phasesDayOffset = await clampOffset(phasesDayOffset);
  const date = addDays(localDate(), phasesDayOffset);
  const stats = await snapshot();
  const live = stats.live ?? { voltage: {}, power_import: null };
  const components = [];

  // Live per-phase power: V x I as measured now (an estimate, not a register).
  for (const phase of PHASES) {
    const v = live.voltage?.[phase];
    if (Number.isFinite(v)) {
      components.push({
        type: 'value',
        value: Math.round(v * (live.current?.[phase] ?? 0)),
        unit: 'W',
        label: phaseName(phase),
        icon: 'zap',
        color: phase === 1 ? W.PRIMARY : W.INFO,
      });
    }
  }

  let pointsFor;
  let title;
  if (phasesView === 'hourly') {
    const hourly = await hourlyFor(date);
    pointsFor = (phase) => {
      const profile = hourly?.phases?.[phase] ?? new Array(24).fill(0);
      return profile.map((kwh, hour) => ({ t: `${date}T${String(hour).padStart(2, '0')}:00:00`, v: round(kwh) }));
    };
    title = { en: dayLabel(date, 'en'), fr: dayLabel(date, 'fr') };
  } else {
    const dates = [];
    for (let back = 6; back >= 0; back -= 1) {
      dates.push(addDays(date, -back));
    }
    const buckets = await Promise.all(dates.map((day) => dayTotals(day)));
    pointsFor = (phase) => dates.map((day, index) => ({ t: day, v: round(buckets[index]?.phases?.[phase] ?? 0) }));
    title = {
      en: `7 days to ${dayLabel(date, 'en')}`,
      fr: `7 jours jusqu'au ${dayLabel(date, 'fr')}`,
    };
  }

  components.push({
    type: 'chart',
    chart_type: 'bar',
    title,
    unit: 'kWh',
    series: PHASES.map((phase) => ({ name: phaseName(phase), points: pointsFor(phase) })),
  });

  components.push(
    ...VIEWS.map((view) => ({
      type: 'button',
      label: VIEW_TABS[view],
      icon: view === 'hourly' ? 'clock' : 'bar-chart-2',
      style: view === phasesView ? 'primary' : 'secondary',
      action: { key: `view_${view}` },
    })),
    { type: 'button', label: { en: 'Previous', fr: 'Précédent' }, icon: 'chevron-left', action: { key: 'nav' } },
    { type: 'button', label: { en: 'Next', fr: 'Suivant' }, icon: 'chevron-right', action: { key: 'nav_next' } },
  );

  return { ttl_seconds: 60, components };
}

export function resetPhasesStateForTests() {
  phasesView = 'hourly';
  phasesDayOffset = 0;
}
