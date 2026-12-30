// -----------------------------------------------------------------------------
// Optional solar production input.
//
// A P1 meter measures the grid exchange, not the roof: solar production must be
// fed in from the outside. This module subscribes to an MQTT topic (published
// by the huawei-sun2000 integration) or polls an HTTP URL, and calls back with
// `{ power (W), total (kWh), daily (kWh) }`. No Modbus code, no Gladys scene.
//
// "Trigger, not data": the callback is the only path to the statistics; this
// module keeps a copy only so the widgets can show a live solar power without
// waiting for the next /data write.
//
// `probeSolarInput` opens its own short-lived client / single HTTP request so
// the "Test the solar input" configuration action diagnoses the link without
// disturbing the live subscription.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';

const logger = createLogger({ name: 'solar-input' });

let client = null;
let pollTimer = null;
let stopped = true;
let latest = { power: null, total: null, daily: null, at: null };
let configSnapshot = null;
let onReading = null;
let connectFactory = null;

/** Inject a `connect` factory (tests: no broker). */
export function setSolarConnectFactoryForTests(factory) {
  connectFactory = factory;
}

/** Latest solar values received, or null before the first reading. */
export function getSolarSnapshot() {
  return { ...latest };
}

/** Tests only: forget the cached reading and the clients. */
export function resetSolarForTests() {
  stopSolarInput();
  latest = { power: null, total: null, daily: null, at: null };
}

function normalizeReading(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = String(text).trim();
  }
  // A bare number (JSON or plain text) is a power in watts.
  if (payload !== null && typeof payload !== 'object' && Number.isFinite(Number(payload))) {
    payload = { power: Number(payload) };
  }
  if (payload === null || typeof payload !== 'object') {
    return null;
  }
  const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  const reading = {
    power: number(payload.power ?? payload.power_ac ?? payload.solar_power),
    total: number(payload.total ?? payload.energy ?? payload.solar_index),
    daily: number(payload.daily ?? payload.daily_energy),
  };
  if (reading.power === null && reading.total === null && reading.daily === null) {
    return null;
  }
  return reading;
}

async function accept(text) {
  const reading = normalizeReading(text);
  if (reading === null) {
    return false;
  }
  latest = { ...reading, at: Date.now() };
  if (typeof onReading === 'function') {
    try {
      await onReading(reading);
    } catch (error) {
      logger.debug(`Unable to record a solar reading: ${error.message}`);
    }
  }
  return true;
}

async function createMqttClient(config) {
  const url = `mqtt://${config.solar_mqtt_host}:${config.solar_mqtt_port}`;
  const options = {
    clientId: `gladys-p1-solar-${Math.random().toString(16).slice(2, 10)}`,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    keepalive: 60,
    username: config.solar_mqtt_username || undefined,
    password: config.solar_mqtt_password || undefined,
  };
  const mqtt = connectFactory ? { connect: connectFactory } : await import('mqtt');
  return mqtt.connect(url, options);
}

async function connectMqtt(config) {
  const created = await createMqttClient(config);
  client = created;
  created.on('error', (error) => logger.debug(`Solar MQTT error: ${error.message}`));
  created.on('message', (_topic, payload) => {
    accept(payload.toString()).catch(() => {});
  });
  return new Promise((resolve) => {
    let done = false;
    const finish = (connected) => {
      if (done) return;
      done = true;
      resolve(connected);
    };
    created.once('connect', () => {
      created.subscribe(config.solar_mqtt_topic, { qos: 0 }, (error) => {
        if (error) {
          logger.debug(`Solar MQTT subscribe failed: ${error.message}`);
          finish(false);
        } else {
          finish(true);
        }
      });
    });
    created.once('error', () => finish(false));
    created.once('close', () => {
      if (!stopped && configSnapshot?.solar_input === 'mqtt') {
        setTimeout(() => {
          if (!stopped) {
            connectMqtt(config).catch(() => {});
          }
        }, 5000).unref?.();
      }
    });
  });
}

function startHttp(config) {
  const interval = Math.max(60, Number(config.poll_frequency) || 60) * 1000;
  const poll = async () => {
    if (stopped) return;
    try {
      const response = await fetch(config.solar_http_url, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await accept(await response.text());
    } catch (error) {
      logger.debug(`Solar HTTP read failed: ${error.message}`);
    }
  };
  poll().catch(() => {});
  pollTimer = setInterval(() => poll().catch(() => {}), interval);
  pollTimer.unref?.();
}

/**
 * @description Start the configured solar input. No-op when solar_input is
 * 'none' or nothing is configured.
 */
export async function startSolarInput(config, { onReading: reader } = {}) {
  stopSolarInput();
  onReading = reader;
  stopped = false;
  configSnapshot = config;
  if (config.solar_input === 'mqtt' && config.solar_mqtt_host && config.solar_mqtt_topic) {
    try {
      const connected = await connectMqtt(config);
      if (!connected) {
        logger.debug('Solar MQTT subscription pending (broker not reachable yet)');
      }
    } catch (error) {
      logger.debug(`Solar MQTT start failed: ${error.message}`);
    }
  } else if (config.solar_input === 'http' && config.solar_http_url) {
    startHttp(config);
  }
}

/** Stop the MQTT client / HTTP timer (shutdown, config change). */
export function stopSolarInput() {
  stopped = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (client) {
    try {
      client.end(true);
    } catch (error) {
      logger.debug(`Solar MQTT close error: ${error.message}`);
    }
    client = null;
  }
}

const shortError = (error) => String(error?.message ?? error).slice(0, 120);

function describeReading(reading, source) {
  const frNumber = (value) => String(value).replace('.', ',');
  const en = [];
  const fr = [];
  if (reading.power !== null) {
    en.push(`power ${reading.power} W`);
    fr.push(`puissance ${frNumber(reading.power)} W`);
  }
  if (reading.total !== null) {
    en.push(`total ${reading.total} kWh`);
    fr.push(`index ${frNumber(reading.total)} kWh`);
  }
  if (reading.daily !== null) {
    en.push(`daily ${reading.daily} kWh`);
    fr.push(`jour ${frNumber(reading.daily)} kWh`);
  }
  return {
    en: `Solar OK (${source}): ${en.join(', ')}.`,
    fr: `Entrée solaire OK (${source}) : ${fr.join(', ')}.`,
  };
}

function probeMqtt(config, timeoutMs) {
  return createMqttClient(config).then(
    (created) =>
      new Promise((resolve) => {
        let done = false;
        const finish = (message) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try {
            created.end(true);
          } catch {
            // closing the probe client is best-effort
          }
          resolve(message);
        };
        const topic = config.solar_mqtt_topic;
        const fail = (detail) => ({
          en: `Solar MQTT on "${topic}" failed: ${detail}`,
          fr: `Entrée solaire MQTT sur « ${topic} » échouée : ${detail}`,
        });
        const timer = setTimeout(
          () =>
            finish({
              en: `Connected to MQTT, but no usable solar reading on "${topic}" within ${timeoutMs / 1000} s.`,
              fr: `Connecté au broker MQTT, mais aucune valeur solaire exploitable sur « ${topic} » en ${timeoutMs / 1000} s.`,
            }),
          timeoutMs,
        );
        created.on('error', (error) => finish(fail(shortError(error))));
        created.on('close', () => finish(fail('connection closed')));
        created.on('message', (_topic, payload) => {
          const reading = normalizeReading(payload.toString());
          if (reading !== null) {
            finish(describeReading(reading, `MQTT ${topic}`));
          }
        });
        const subscribe = () =>
          created.subscribe(topic, { qos: 0 }, (error) => {
            if (error) finish(fail(`subscribe: ${shortError(error)}`));
          });
        created.on('connect', subscribe);
        if (created.connected === true) subscribe();
      }),
    (error) => ({
      en: `Solar MQTT connection failed: ${shortError(error)}`,
      fr: `Connexion MQTT solaire échouée : ${shortError(error)}`,
    }),
  );
}

async function probeHttp(config, timeoutMs) {
  try {
    const response = await fetch(config.solar_http_url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const reading = normalizeReading(await response.text());
    if (reading === null) {
      return {
        en: `Solar HTTP answered, but no usable value (expected JSON with power or total).`,
        fr: `L'URL solaire a répondu, mais sans valeur exploitable (JSON avec power ou total attendu).`,
      };
    }
    return describeReading(reading, 'HTTP');
  } catch (error) {
    return {
      en: `Solar HTTP request failed: ${shortError(error)}`,
      fr: `Requête HTTP solaire échouée : ${shortError(error)}`,
    };
  }
}

/**
 * @description Diagnose the configured solar input on demand ("Test the solar
 * input" action), without touching the live subscription or the statistics.
 * @returns {Promise<{ en: string, fr: string }>} Bilingual toast message.
 */
export async function probeSolarInput(config, timeoutMs = 10000) {
  if (config.solar_input === 'none') {
    return {
      en: 'Solar input is disabled (set Solar input to MQTT or HTTP).',
      fr: "L'entrée solaire est désactivée (choisissez MQTT ou HTTP dans la configuration).",
    };
  }
  if (config.solar_input === 'mqtt' && (!config.solar_mqtt_host || !config.solar_mqtt_topic)) {
    return {
      en: 'Solar MQTT needs a broker address and a topic.',
      fr: "L'entrée solaire MQTT nécessite une adresse de broker et un topic.",
    };
  }
  if (config.solar_input === 'http' && !config.solar_http_url) {
    return {
      en: 'Solar HTTP needs a URL.',
      fr: "L'entrée solaire HTTP nécessite une URL.",
    };
  }
  return config.solar_input === 'mqtt'
    ? probeMqtt(config, timeoutMs)
    : probeHttp(config, timeoutMs);
}
