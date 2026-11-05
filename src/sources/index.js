// -----------------------------------------------------------------------------
// Source factory: one config field (`source_type`) selects how the meter is
// read. All three sources hand the same thing to the integration: the raw text
// of a payload, understood by toReadings().
//   - tcp  : the raw DSMR stream, pushed as telegrams complete
//   - mqtt : a topic carrying the telegram or a JSON object, pushed
//   - http : a URL polled at `poll_frequency`
// -----------------------------------------------------------------------------

import { createTcpSource } from './tcp.js';
import { createMqttSource } from './mqtt.js';
import { createHttpSource } from './http.js';

/**
 * @param {object} config - Normalized configuration.
 * @param {object} handlers - { onPayload, onStatus }
 * @returns {{ start: Function, stop: Function }} lifecycle of the source
 */
export function createSource(config, { onPayload, onStatus }) {
  switch (config.source_type) {
    case 'mqtt':
      return createMqttSource({
        host: config.host,
        port: config.port,
        topic: config.mqtt_topic,
        username: config.mqtt_username,
        password: config.mqtt_password,
        onPayload,
        onStatus,
      });
    case 'http': {
      const url = /^https?:\/\//i.test(config.host) ? config.host : `http://${config.host}`;
      const pollMs = config.poll_frequency * 1000;
      return createHttpSource({ url, pollMs, onPayload, onStatus });
    }
    default:
      return createTcpSource({ host: config.host, port: config.port, onPayload, onStatus });
  }
}
