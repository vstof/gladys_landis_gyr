# Gladys Linky P1

External **Gladys Assistant** integration for electricity meters that speak
**P1 / DSMR**: **Landis+Gyr E360-3P**, **Linky**, Fluvius/ORES meters…

- Sources: **TCP** (raw telegram), **MQTT** (topic), **HTTP** (URL) — all three
  are supported and selected in the configuration.
- Data: consumed **and** produced power (W), consumed **and** produced energy
  indices (kWh), per-phase voltage and current (V/A), active tariff, meter ID.
- History: the **30-minute consumption** is computed by Gladys from the
  published index; the **30-minute production** is computed by the integration.

📖 User documentation: [`docs/en.md`](docs/en.md) · [`docs/fr.md`](docs/fr.md)

## Development

```bash
npm install
npm test        # node --test, no network access
```

Architecture:

```
index.js                     SDK wiring + source lifecycle
src/config.js                DEFAULT_CONFIG + normalization
src/dsmr.js                  DSMR/JSON parser -> normalized "readings"
src/production.js            30-minute production windows (+ /data persistence)
src/probe.js                 "Test the connection" action
src/sources/tcp.js           TCP stream, reconnection with backoff
src/sources/mqtt.js          MQTT subscription (mqtt client)
src/sources/http.js          HTTP(S) polling
src/sources/index.js         source factory based on configuration
src/devices/index.js         device registry
src/devices/meter.js         the meter: features, publishing, status, action
gladys-assistant-integration.json   manifest
test/                        43 tests
```

## Build and install

```bash
npm run build:image     # docker build + io.gladysassistant.manifest label
```

Then Gladys → **Integrations → Install an integration → Developer mode →**
image `linky-p1-gladys:1.0.0`.

## Protocol read

| OBIS | Meaning | Feature |
|---|---|---|
| `1-0:1.7.0` | instantaneous power imported (kW → W) | `Puissance consommée` |
| `1-0:2.7.0` | instantaneous power exported | `Puissance produite` |
| `1-0:1.8.1` / `1-0:1.8.2` | peak / off-peak imported indices (kWh) | `Index consommation …` |
| `1-0:1.8.0` | total imported index (kWh) | `Index consommation (total)` |
| `1-0:2.8.1` / `1-0:2.8.2` / `1-0:2.8.0` | exported indices | `Index production …` |
| `1-0:32.7.x` | voltage of phase x+1 (V) | `Tension L1..L3` |
| `1-0:52.7.x` | current of phase x+1 (A) | `Courant L1..L3` |
| `0-0:96.14.0` | active tariff | `Tarif actif` |
| `0-0:96.1.1` | meter identifier | `Identifiant compteur` |

JSON payloads published by third-party firmware are also accepted (OBIS keys or
common aliases, see the user documentation).

## Manifest validation

```bash
npx github:GladysAssistant/integration-store --skip-image-check .
```

`--skip-image-check` is expected: the image is built locally and installed by
name (developer mode); it is not published on the store.

## License

Apache-2.0. Gladys Assistant is also licensed under Apache-2.0.
