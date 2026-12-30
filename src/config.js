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
  // Optional solar production input: the P1 meter cannot see the roof, so the
  // huawei-sun2000 integration publishes its production on MQTT for us.
  solar_input: 'none', // 'none' | 'mqtt' | 'http'
  solar_mqtt_host: '', // empty + MQTT meter source => reuse `host`
  solar_mqtt_port: 1883,
  solar_mqtt_topic: 'gladys/solar/huawei',
  solar_mqtt_username: '',
  solar_mqtt_password: '',
  solar_http_url: '',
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
  const solarPort = Number(raw.solar_mqtt_port ?? DEFAULT_CONFIG.solar_mqtt_port);
  const solarInput = ['mqtt', 'http'].includes(raw.solar_input) ? raw.solar_input : 'none';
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
    solar_input: solarInput,
    solar_mqtt_host:
      String(raw.solar_mqtt_host ?? DEFAULT_CONFIG.solar_mqtt_host).trim() ||
      (sourceType === 'mqtt' && solarInput === 'mqtt' ? String(raw.host ?? '').trim() : ''),
    solar_mqtt_port: Number.isFinite(solarPort) && solarPort > 0 ? Math.min(solarPort, 65535) : DEFAULT_CONFIG.solar_mqtt_port,
    solar_mqtt_topic: String(raw.solar_mqtt_topic ?? DEFAULT_CONFIG.solar_mqtt_topic).trim(),
    // Dedicated solar credentials, falling back to the meter's MQTT ones so
    // existing configurations keep working unchanged.
    solar_mqtt_username:
      String(raw.solar_mqtt_username ?? '').trim() || String(raw.mqtt_username ?? DEFAULT_CONFIG.mqtt_username).trim(),
    solar_mqtt_password:
      String(raw.solar_mqtt_password ?? '') || String(raw.mqtt_password ?? DEFAULT_CONFIG.mqtt_password),
    solar_http_url: String(raw.solar_http_url ?? DEFAULT_CONFIG.solar_http_url).trim(),
  };
}
