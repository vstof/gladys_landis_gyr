// -----------------------------------------------------------------------------
// Integration configuration (config_schema of the manifest).
// Defaults MUST stay consistent with the manifest (test/manifest.test.js).
// -----------------------------------------------------------------------------

export const DEFAULT_CONFIG = {
  source_type: 'tcp', // 'tcp' | 'http' | 'mqtt'
  host: '', // reader host, or the full URL when source_type is 'http'
  port: 0, // 0 = the default of the source (TCP 23, MQTT 1883)
  mqtt_topic: '', // topic filter carrying the telegram or a JSON payload
  mqtt_username: '',
  mqtt_password: '',
  // Seconds between two reads for the HTTP source, and the cadence at which
  // the liveness of the push sources (TCP / MQTT) is checked.
  poll_frequency: 60,
};

// Default port of each source when the user leaves `port` at 0.
export const SOURCE_PORTS = { tcp: 23, mqtt: 1883, http: 80 };

/**
 * Merge the user config with the defaults.
 * @param {Record<string, unknown>} raw config returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const sourceType = ['tcp', 'http', 'mqtt'].includes(raw.source_type) ? raw.source_type : DEFAULT_CONFIG.source_type;
  const port = Number(raw.port ?? DEFAULT_CONFIG.port);
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    source_type: sourceType,
    host: String(raw.host ?? DEFAULT_CONFIG.host).trim(),
    port: Number.isFinite(port) && port > 0 ? Math.min(port, 65535) : SOURCE_PORTS[sourceType],
    mqtt_topic: String(raw.mqtt_topic ?? DEFAULT_CONFIG.mqtt_topic).trim(),
    mqtt_username: String(raw.mqtt_username ?? DEFAULT_CONFIG.mqtt_username).trim(),
    // Never logged: only used to open the broker session.
    mqtt_password: String(raw.mqtt_password ?? DEFAULT_CONFIG.mqtt_password),
    poll_frequency: Number(raw.poll_frequency ?? DEFAULT_CONFIG.poll_frequency),
  };
}
