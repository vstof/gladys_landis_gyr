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
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';

const logger = createLogger({ name: 'solar-input' });

let client = null;
let pollTimer = null;
let stopped = true;
let latest = { power: null, total: null, daily: null, at: null };
let configSnapshot = null;
let onReading = null;
let onStatus = null;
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

async function accept(text, topic = null) {
  // Debug (LOG_LEVEL=debug): what the solar source actually sent, so a wrong
  // topic or an unexpected JSON shape can be diagnosed from the logs.
  const origin = topic === null ? 'http' : `mqtt ${topic}`;
  logger.debug(`solar payload received (${origin}, ${text.length} chars): ${text.replace(/\s+/g, ' ').slice(0, 500)}`);
  const reading = normalizeReading(text);
  if (reading === null) {
    logger.debug('solar payload ignored: no power, total or daily value in it');
    return false;
  }
  logger.debug(`solar reading: ${JSON.stringify(reading)}`);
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

async function connectMqtt(config) {
  const url = `mqtt://${config.solar_mqtt_host}:${config.solar_mqtt_port}`;
  const options = {
    clientId: `gladys-p1-solar-${Math.random().toString(16).slice(2, 10)}`,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    keepalive: 60,
    username: config.mqtt_username || undefined,
    password: config.mqtt_password || undefined,
  };
  const mqtt = connectFactory ? { connect: connectFactory } : await import('mqtt');
  const created = mqtt.connect(url, options);
  client = created;
  created.on('error', (error) => logger.debug(`Solar MQTT error: ${error.message}`));
  created.on('message', (topic, payload) => {
    accept(payload.toString(), topic).catch(() => {});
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
export async function startSolarInput(config, { onReading: reader, onStatus: status } = {}) {
  stopSolarInput();
  onReading = reader;
  onStatus = status;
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
