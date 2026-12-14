// -----------------------------------------------------------------------------
// Entry point of the Gladys external integration.
//
// This file wires the SDK to the meter: discovery, polls, actions — and owns
// the SOURCE lifecycle (TCP / MQTT / HTTP), the one thing that must live
// outside the polls: the sources push readings as soon as they arrive.
//
// Environment variables provided by the Gladys supervisor:
//   - GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { normalizeConfig } from './src/config.js';
import { DEVICE_BLUEPRINTS, buildDiscoveredDevices, findBlueprintByDevice } from './src/devices/index.js';
import { meter, resetMeterCache, setSourceStatus } from './src/devices/meter.js';
import { createSource } from './src/sources/index.js';
import { startSolarInput, stopSolarInput } from './src/solar.js';
import { registerWidgets, WIDGET_KEYS } from './src/widgets/index.js';

const gladys = new GladysIntegration();

// Current configuration (hot-reloaded via onConfigUpdated).
let config = normalizeConfig();
let source = null;

function stopSource() {
  if (!source) {
    return;
  }
  try {
    source.stop();
  } catch (error) {
    logger.debug('source stopped with an error', error);
  }
  source = null;
}

function startSource() {
  stopSource();
  if (!config.host) {
    // Nothing configured yet: the Configuration screen says it better than a
    // red status would.
    logger.warn(`No reader address configured (source: ${config.source_type})`);
    return;
  }
  const created = createSource(config, {
    onPayload: (payload) => {
      meter.ingest(gladys, payload).catch((error) => logger.error('Unable to publish a reading', error));
    },
    onStatus: (status) => {
      setSourceStatus(gladys, status).catch((error) => logger.debug('status not published', error));
    },
  });
  source = created;
  try {
    // MQTT sources resolve asynchronously (dynamic import of the client).
    Promise.resolve(created.start()).catch((error) => {
      setSourceStatus(gladys, { connected: false, message: error.message }).catch(() => {});
    });
  } catch (error) {
    setSourceStatus(gladys, { connected: false, message: error.message }).catch(() => {});
  }
}

function startSolar() {
  stopSolarInput();
  startSolarInput(config, {
    onReading: () => {
      // The summary's solar/autoconsumption tiles are computed from /data:
      // nudge the core so they follow the production without waiting for TTL.
      try {
        gladys.requestWidgetRefresh(WIDGET_KEYS.summary);
      } catch {
        // fire-and-forget
      }
    },
  });
}

// --- Discovery: Gladys asks for the list of devices --------------------------
gladys.onScanRequest(async () => {
  logger.info('onScanRequest -> publishing the discovered meter');
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
});

// --- The meter has nothing to command: every feature is read-only ------------

// --- Polling: Gladys asks to refresh the device ------------------------------
gladys.onPoll(async (device) => {
  const blueprint = findBlueprintByDevice(gladys, device);
  if (blueprint && typeof blueprint.onPoll === 'function') {
    await blueprint.onPoll(gladys, config);
  }
});

// --- Dashboard widgets --------------------------------------------------------
// Three widgets (see the manifest `widgets`): the six-tile summary, the
// per-phase consumption and the stacked energy chart. They read the statistics
// written by the meter (and the optional solar input), never the P1 port.
registerWidgets(gladys);

// --- Manifest actions: buttons in the Configuration screen -------------------
for (const blueprint of DEVICE_BLUEPRINTS) {
  for (const [actionKey, handler] of Object.entries(blueprint.actions ?? {})) {
    gladys.onAction(actionKey, (fields) => handler(gladys, { fields, config }));
  }
}

// --- Configuration updated by the user ---------------------------------------
gladys.onConfigUpdated(async (newConfig) => {
  logger.info('onConfigUpdated -> new configuration received');
  config = normalizeConfig(newConfig);
  resetMeterCache();
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
  // Restart the source: the address, the source type or the credentials may
  // all have changed.
  startSource();
  startSolar();
});

// --- Connection lifecycle ----------------------------------------------------
gladys.on('connected', async () => {
  try {
    config = normalizeConfig(await gladys.getConfig());
    resetMeterCache();
    await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, config));
    startSource();
    startSolar();
  } catch (error) {
    logger.error('Post-connection initialization failed', error);
    await gladys
      .setConnectionStatus(false, {
        en: 'Initialization failed, check the integration logs.',
        fr: "L'initialisation a échoué, consultez les logs de l'intégration.",
      })
      .catch(() => {});
  }
});

gladys.on('disconnected', () => {
  stopSource();
  stopSolarInput();
});

// --- Graceful shutdown -------------------------------------------------------
gladys.handleShutdown((signal) => {
  logger.info(`Received ${signal} -> graceful shutdown`);
  stopSource();
  stopSolarInput();
});

// --- Startup -----------------------------------------------------------------
logger.info('Starting the P1 / DSMR meter integration...');
gladys.connect().catch((error) => {
  logger.error('Initial connection failed', error);
  process.exit(1);
});
