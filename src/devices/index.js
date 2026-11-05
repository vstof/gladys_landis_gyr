// -----------------------------------------------------------------------------
// Device registry: one meter type today, dispatched by external_id.
//   - ingest(gladys, payload) : a source pushed data (the real-time path)
//   - onPoll(gladys, config)  : Gladys polls (the liveness path)
//   - actions                 : manifest action handlers
// -----------------------------------------------------------------------------

import { meter } from './meter.js';

export const DEVICE_BLUEPRINTS = [meter];

/**
 * Build the discovery payload for Gladys (all devices).
 */
export function buildDiscoveredDevices(gladys, config) {
  return DEVICE_BLUEPRINTS.map((bp) => bp.buildDevice(gladys, config));
}

/**
 * Find the blueprint that owns a given device, from its external_id.
 */
export function findBlueprintByDevice(gladys, device) {
  return DEVICE_BLUEPRINTS.find((bp) => bp.deviceExternalId(gladys) === device.external_id);
}
