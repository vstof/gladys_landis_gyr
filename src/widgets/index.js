// -----------------------------------------------------------------------------
// Barrel of the dashboard widgets: the entry point only needs registerWidgets.
// -----------------------------------------------------------------------------

export { WIDGET_KEYS } from './shared.js';
export { summaryWidget } from './summary.js';
export { energyWidget, handleEnergyAction, setEnergyRefresh, resetEnergyStateForTests } from './energy.js';
export { tariffsWidget } from './tariffs.js';

import { WIDGET_KEYS } from './shared.js';
import { summaryWidget } from './summary.js';
import { energyWidget, handleEnergyAction, setEnergyRefresh, resetEnergyStateForTests } from './energy.js';
import { tariffsWidget } from './tariffs.js';

export function resetNavStateForTests() {
  resetEnergyStateForTests();
}

export function registerWidgets(gladys) {
  gladys.onWidgetGet(WIDGET_KEYS.summary, (options) => summaryWidget(gladys, options ?? {}));
  gladys.onWidgetGet(WIDGET_KEYS.energy, (options) => energyWidget(gladys, options ?? {}));
  gladys.onWidgetGet(WIDGET_KEYS.tariffs, (options) => tariffsWidget(gladys, options ?? {}));
  setEnergyRefresh(() => gladys.requestWidgetRefresh(WIDGET_KEYS.energy));
  gladys.onWidgetAction(WIDGET_KEYS.energy, (actionKey) => handleEnergyAction(actionKey));
}
