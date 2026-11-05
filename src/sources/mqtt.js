// -----------------------------------------------------------------------------
// MQTT source: the reader (ESP-DSMR, ESPHome, dsmr-reader...) publishes the
// telegram or a JSON payload on a topic. The payload is handed over as text:
// toReadings() recognises a raw telegram, an object keyed by OBIS code, and the
// usual friendly aliases.
// -----------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {string} options.host - Broker address.
 * @param {number} options.port - Broker port.
 * @param {string} options.topic - Topic filter (wildcards allowed).
 * @param {string} [options.username]
 * @param {string} [options.password]
 * @param {(payload: string) => void} options.onPayload
 * @param {(status: { connected: boolean, message?: string }) => void} options.onStatus
 */
export function createMqttSource({ host, port, topic, username, password, onPayload, onStatus }) {
  let client = null;
  let stopped = true;

  return {
    async start() {
      stopped = false;
      if (!topic) {
        onStatus({ connected: false, message: 'no MQTT topic configured' });
        return;
      }
      const { default: mqtt } = await import('mqtt');
      client = mqtt.connect(`mqtt://${host}:${port}`, {
        username: username || undefined,
        password: password || undefined,
        reconnectPeriod: 5000,
        connectTimeout: 10000,
        // The broker is on the LAN: keep the session light and traceable.
        clientId: `gladys-linky-p1-${Math.random().toString(16).slice(2, 10)}`,
      });

      client.on('connect', () => {
        onStatus({ connected: true });
        client.subscribe(topic, { qos: 0 }, (error) => {
          if (error) {
            onStatus({ connected: false, message: `subscribe failed: ${error.message}` });
          }
        });
      });
      client.on('message', (_topic, payload) => onPayload(payload.toString('utf8')));
      client.on('error', (error) => onStatus({ connected: false, message: error.message }));
      client.on('reconnect', () => onStatus({ connected: false, message: 'reconnecting to the broker' }));
      client.on('close', () => {
        if (!stopped) {
          onStatus({ connected: false, message: 'broker connection closed' });
        }
      });
    },
    stop() {
      stopped = true;
      client?.end(true);
      client = null;
    },
  };
}
