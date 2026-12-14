// -----------------------------------------------------------------------------
// Shared helpers of the three P1 dashboard widgets.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';

export const W = WIDGET_COLORS;

export const MONTH_NAMES = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
};

export const MONTH_NAMES_LONG = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
};

export const round = (value, digits = 2) => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export const monthIndex = (monthKey) => (Number(monthKey.split('-')[1]) || 1) - 1;

export function monthLabelLong(monthKey, language) {
  const names = MONTH_NAMES_LONG[language] ?? MONTH_NAMES_LONG.en;
  return `${names[monthIndex(monthKey)] ?? monthKey} ${monthKey.slice(0, 4)}`;
}

export function dayLabel(dateKey, language) {
  const names = MONTH_NAMES[language] ?? MONTH_NAMES.en;
  const [, month, day] = dateKey.split('-').map(Number);
  if (language === 'fr') {
    return `${day} ${names[month - 1] ?? dateKey} ${dateKey.slice(0, 4)}`;
  }
  return `${names[month - 1] ?? dateKey} ${day}, ${dateKey.slice(0, 4)}`;
}

export function featureExternalId(gladys, key) {
  return gladys.externalIds('meter', 'p1-meter').feature(key);
}

/** Short kWh number: one decimal, French uses a comma. */
export function formatKwh(value, language) {
  const text = String(round(value, 1));
  return language === 'fr' ? text.replace('.', ',') : text;
}

// Widget keys: declared identically in the manifest. Kept here to avoid a
// circular import with index.js (which imports the widget modules).
export const WIDGET_KEYS = {
  summary: 'p1_summary',
  phases: 'p1_phases',
  energy: 'p1_energy',
};
