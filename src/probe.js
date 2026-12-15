// -----------------------------------------------------------------------------
// Connection probe: open the configured source for a few seconds and return the
// first usable reading. Used by the manifest action "Test the connection", the
// fastest way to check an IP, a topic or a URL without waiting for a poll.
// -----------------------------------------------------------------------------

import { createSource } from './sources/index.js';
import { toReadings, hasReadings } from './dsmr.js';

/**
 * @param {object} config - Normalized configuration.
 * @param {number} [timeoutMs] - Give up after this delay.
 * @returns {Promise<object>} readings of the first usable payload.
 */
export function probe(config, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let source = null;
    let timer = null;

    const finish = (callback, value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        source?.stop();
      } catch (e) {
        // stopping the probe must not change its outcome
      }
      callback(value);
    };

    source = createSource(config, {
      onPayload: (payload) => {
        const readings = toReadings(payload);
        // A noisy topic can carry other payloads: wait for a readable one.
        if (hasReadings(readings)) {
          finish(resolve, readings);
        }
      },
      // Failures are not final during a probe (the reader may still answer):
      // the deadline decides.
      onStatus: () => {},
    });

    timer = setTimeout(
      () => finish(reject, new Error('aucune donnée reçue / no data received')),
      timeoutMs,
    );
    source.start();
  });
}

/**
 * @description Build the bilingual message shown under the action button.
 * @param {object} readings - Result of probe().
 * @returns {{ en: string, fr: string }}
 */
export function describeReadings(readings) {
  const parts = [];
  if (Number.isFinite(readings.power.import)) {
    parts.push(['power', `${Math.round(readings.power.import)} W`]);
  }
  if (Number.isFinite(readings.energy.import.t1) || Number.isFinite(readings.energy.import.total)) {
    const total = Number.isFinite(readings.energy.import.t1)
      ? readings.energy.import.t1 + (readings.energy.import.t2 || 0)
      : readings.energy.import.total;
    parts.push(['energy', `${total.toFixed(3)} kWh`]);
  }
  if (Number.isFinite(readings.voltage[1])) {
    parts.push(['voltage', `${readings.voltage[1]} V`]);
  }
  if (Number.isFinite(readings.power_factor)) {
    parts.push(['cos φ', readings.power_factor.toFixed(2)]);
  }

  const id = readings.meter_id ? ` (${readings.meter_id})` : '';
  if (parts.length === 0) {
    return {
      en: `The meter answered, but no known value was found in the payload${id}.`,
      fr: `Le compteur a répondu, mais aucune valeur connue n'a été trouvée${id}.`,
    };
  }
  return {
    en: `Meter${id} — ${parts.map(([key, value]) => `${key}: ${value}`).join(', ')}.`,
    fr: `Compteur${id} — ${parts.map(([key, value]) => `${key} : ${value}`).join(', ')}.`,
  };
}
