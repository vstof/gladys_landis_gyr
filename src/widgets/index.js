// -----------------------------------------------------------------------------
// Barrel of the dashboard widgets: the entry point only needs registerWidgets.
// -----------------------------------------------------------------------------

export { WIDGET_KEYS } from './shared.js';
export { summaryWidget } from './summary.js';
export { phasesWidget, handlePhasesAction, setPhasesRefresh, resetPhasesStateForTests } from './phases.js';
export { energyWidget, handleEnergyAction, setEnergyRefresh, resetEnergyStateForTests } from './energy.js';

import { WIDGET_KEYS } from './shared.js';
import { summaryWidget } from './summary.js';
import { phasesWidget, handlePhasesAction, setPhasesRefresh, resetPhasesStateForTests } from './phases.js';
import { energyWidget, handleEnergyAction, setEnergyRefresh, resetEnergyStateForTests } from './energy.js';

export function resetNavStateForTests() {
  resetPhasesStateForTests();
  resetEnergyStateForTests();
}

export function registerWidgets(gladys) {
  gladys.onWidgetGet(WIDGET_KEYS.summary, (options) => summaryWidget(gladys, options ?? {}));
  gladys.onWidgetGet(WIDGET_KEYS.phases, (options) => phasesWidget(gladys, options ?? {}));
  gladys.onWidgetGet(WIDGET_KEYS.energy, (options) => energyWidget(gladys, options ?? {}));
  setPhasesRefresh(() => gladys.requestWidgetRefresh(WIDGET_KEYS.phases));
  setEnergyRefresh(() => gladys.requestWidgetRefresh(WIDGET_KEYS.energy));
  gladys.onWidgetAction(WIDGET_KEYS.phases, (actionKey) => handlePhasesAction(actionKey));
  gladys.onWidgetAction(WIDGET_KEYS.energy, (actionKey) => handleEnergyAction(actionKey));
}
