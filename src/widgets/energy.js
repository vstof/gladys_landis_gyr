// -----------------------------------------------------------------------------
// Widget 3 — consumption decomposed over time, as a stacked bar chart:
//   - injection (negative, below the axis)
//   - consumption from the grid
//   - consumption from the solar panels (production − injection)
//
// One widget, three views (Hour / Day / Month) cycled by a "View" button, with
// Previous / Next to browse the periods. The period and its total share one
// heading: Gladys has no tabs inside a widget and only one focal chart.
// -----------------------------------------------------------------------------

import { monthLabelLong, dayLabel, round, formatKwh } from './shared.js';
import { dayTotals, hourlyFor, daysOfMonth, snapshot, dataBounds, addDays, addMonths, dayDiff, localDate } from '../stats.js';

const VIEWS = ['hour', 'day', 'month'];
const VIEW_TABS = {
  hour: { en: 'Hour', fr: 'Heure' },
  day: { en: 'Day', fr: 'Jour' },
  month: { en: 'Month', fr: 'Mois' },
};

const SERIES_NAMES = {
  injection: { en: 'Injection', fr: 'Injection' },
  grid: { en: 'From the grid', fr: 'Du réseau' },
  solar: { en: 'From solar', fr: 'Du solaire' },
};

let energyView = 'hour';
const periodOffset = new Map();
const offsetKey = (view) => `energy:${view}`;
const offsetOf = (view) => periodOffset.get(offsetKey(view)) ?? 0;
let refresh = null;

export function setEnergyRefresh(fn) {
  refresh = fn;
}

function monthDiff(a, b) {
  const [ay, am] = a.split('-').map(Number);
  const [by, bm] = b.split('-').map(Number);
  return by * 12 + bm - (ay * 12 + am);
}

async function clampOffset(view, offset) {
  const bounds = await dataBounds();
  const now = new Date();
  let min = 0;
  if (view === 'hour') {
    min = bounds.firstDay ? -dayDiff(bounds.firstDay, localDate()) : 0;
  } else if (view === 'day') {
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    min = bounds.firstMonth ? -monthDiff(bounds.firstMonth, currentMonth) : 0;
  } else {
    const currentYear = String(now.getFullYear());
    min = bounds.firstMonth ? Number(bounds.firstMonth.slice(0, 4)) - Number(currentYear) : 0;
  }
  if (min > 0) min = 0;
  return Math.min(0, Math.max(min, offset));
}

function controls() {
  return [
    {
      type: 'button',
      label: {
        en: `View: ${VIEW_TABS[energyView].en}`,
        fr: `Vue : ${VIEW_TABS[energyView].fr}`,
      },
      icon: 'layers',
      style: 'primary',
      action: { key: 'view_next' },
    },
    { type: 'button', label: { en: 'Previous', fr: 'Précédent' }, icon: 'chevron-left', action: { key: 'nav' } },
    { type: 'button', label: { en: 'Next', fr: 'Suivant' }, icon: 'chevron-right', action: { key: 'nav_next' } },
  ];
}

export async function handleEnergyAction(actionKey) {
  if (actionKey === 'view_next' || actionKey.startsWith('view_')) {
    const requested =
      actionKey === 'view_next'
        ? VIEWS[(VIEWS.indexOf(energyView) + 1) % VIEWS.length]
        : actionKey.slice('view_'.length);
    if (VIEWS.includes(requested)) {
      energyView = requested;
      periodOffset.set(offsetKey(requested), 0);
      try {
        refresh?.();
      } catch {
        // fire-and-forget
      }
      return {
        en: `Showing the ${VIEW_TABS[requested].en.toLowerCase()} view`,
        fr: `Vue ${VIEW_TABS[requested].fr.toLowerCase()} affichée`,
      };
    }
  }
  const forward = actionKey === 'nav_next';
  const requested = offsetOf(energyView) + (forward ? 1 : -1);
  const clamped = await clampOffset(energyView, requested);
  periodOffset.set(offsetKey(energyView), clamped);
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

const consumptionOf = (bucket) => bucket.import + Math.max(0, bucket.solar - bucket.export);

const seriesFrom = (points) => [
  { name: SERIES_NAMES.injection, points: points.map((p) => ({ t: p.t, v: -round(p.bucket.export) })) },
  { name: SERIES_NAMES.grid, points: points.map((p) => ({ t: p.t, v: round(p.bucket.import) })) },
  {
    name: SERIES_NAMES.solar,
    points: points.map((p) => ({ t: p.t, v: round(Math.max(0, p.bucket.solar - p.bucket.export)) })),
  },
];

function heading(period, total, language) {
  const value = total === null ? (language === 'fr' ? 'sans données' : 'no data') : `${formatKwh(total, language)} kWh`;
  const text = `${period[language] ?? period.en} · ${value}`;
  return { en: text, fr: text };
}

export async function energyWidget(gladys, { language = 'en' } = {}) {
  const view = energyView;
  const offset = await clampOffset(view, offsetOf(view));
  periodOffset.set(offsetKey(view), offset);

  let period;
  let total = null;
  let points = [];
  let caption = null;

  if (view === 'hour') {
    const date = addDays(localDate(), offset);
    period = { en: dayLabel(date, 'en'), fr: dayLabel(date, 'fr') };
    const [bucket, hourly] = await Promise.all([dayTotals(date), hourlyFor(date)]);
    if (bucket) {
      total = consumptionOf(bucket);
    }
    if (hourly) {
      points = Array.from({ length: 24 }, (_, hour) => ({
        t: `${date}T${String(hour).padStart(2, '0')}:00:00`,
        bucket: {
          import: hourly.import[hour],
          export: hourly.export[hour],
          solar: hourly.solar[hour],
        },
      }));
    } else {
      caption = {
        en: 'No hourly detail for this day.',
        fr: 'Pas de détail horaire pour ce jour.',
      };
    }
  } else if (view === 'day') {
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const month = addMonths(currentMonth, offset);
    period = { en: monthLabelLong(month, 'en'), fr: monthLabelLong(month, 'fr') };
    const days = await daysOfMonth(month);
    points = days.map((day) => ({ t: day.date, bucket: day }));
    total = points.reduce((sum, point) => sum + consumptionOf(point.bucket), 0);
    if (days.length === 0) {
      caption = { en: 'No recorded day for this month.', fr: 'Aucun jour enregistré pour ce mois.' };
    }
  } else {
    const now = new Date();
    const currentYear = String(Number(now.getFullYear()) + offset);
    period = { en: currentYear, fr: currentYear };
    const stats = await snapshot();
    const months = stats.months.filter((entry) => entry.month.startsWith(currentYear));
    points = months.map((month) => ({ t: month.month, bucket: month }));
    total = points.reduce((sum, point) => sum + consumptionOf(point.bucket), 0);
    if (months.length === 0) {
      caption = { en: 'No recorded month for this year.', fr: 'Aucun mois enregistré pour cette année.' };
    }
  }

  const components = [{ type: 'text', variant: 'heading', text: heading(period, total, language) }];
  if (points.length > 0) {
    components.push({ type: 'chart', chart_type: 'bar', unit: 'kWh', series: seriesFrom(points) });
  }
  if (caption) {
    components.push({ type: 'text', variant: 'caption', text: caption });
  }
  components.push(...controls());

  return { ttl_seconds: 60, components };
}

export function resetEnergyStateForTests() {
  energyView = 'hour';
  periodOffset.clear();
}
