# Gladys Linky P1

External **Gladys Assistant** integration for electricity meters that speak
**P1 / DSMR**: **Landis+Gyr E360-3P**, **Linky**, Fluvius/ORES meters…

- Sources: **TCP** (raw telegram), **MQTT** (topic), **HTTP** (URL) — all three
  are supported and selected in the configuration. A meter plugged into the
  Raspberry Pi by **USB** can be shared over TCP with `ser2net` (see below).
- Data: consumed **and** produced power (W), consumed **and** produced energy
  indices (kWh), per-phase voltage and current (V/A), active tariff, meter ID.
- History: the **30-minute consumption** is computed by Gladys from the
  published index; the **30-minute production** is computed by the integration.
- Counters: **consumption and injection per tariff** (HP/HC) as read-only kWh
  features, plus daily/hourly/monthly statistics kept under `/data`.
- Dashboards: three widgets (summary with total consumption and solar
  production, stacked hourly/daily/monthly energy chart, grid HP/HC consumption)
  with optional **solar production** fed over MQTT by the Huawei SUN2000
  integration (v1.13+).

## Direct USB connection (ser2net)

The integration runs in a container that cannot see `/dev/ttyUSB*`. If the meter
is plugged into the Raspberry Pi with a **USB P1 cable**, expose the serial port
over TCP from the host and select the **TCP** source — no code change needed.

On the Pi:

```bash
sudo apt install -y ser2net
ls -l /dev/serial/by-id/
# e.g. usb-FTDI_FT232R_USB_UART_A50285BI-if00-port0 -> ../../ttyUSB0
```

Identify the device with `dmesg -w` while plugging the cable in. Use the stable
`/dev/serial/by-id/...` path, not `/dev/ttyUSB0`. For **ser2net 4.x**, append to
`/etc/ser2net/ser2net.yaml` (on some distros `/etc/ser2net.yaml`):

```yaml
connection: &p1meter
  accepter: tcp,23
  connector: serialdev,/dev/serial/by-id/usb-FTDI_...,115200n81,local
  timeout: 0
  options:
    kickolduser: true
```

For **ser2net 3.x**, add this line to `/etc/ser2net.conf` instead:

```
23: raw:0:/dev/serial/by-id/usb-FTDI_...:115200 8DATABITS NONE 1STOPBIT
```

Then start it and verify the telegrams arrive:

```bash
sudo usermod -aG dialout ser2net
sudo systemctl restart ser2net
nc <pi-ip> 23    # must print /ISk5... telegrams
```

In Gladys, choose **TCP**, set the reader address to the Pi's IP and the port to
the one you exposed (23 above), then use **Test the connection**.

- `115200n81` suits DSMR 4/5 (Landis+Gyr E360); use `9600n81` for Linky / DSMR 3.
- No data? Add `dtr=on` to the connector — some P1 cables need DTR to power the
  meter — and check that the cable is a proper P1/TTL adapter, not RS-232.
- `kickolduser: true` lets the **Test the connection** button take over the port
  from the running source.
- ser2net has no authentication: keep the port firewalled to your LAN.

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
src/stats.js                 per-tariff counters, day/hour/month energy stats
src/solar.js                 optional solar production input (MQTT / HTTP)
src/widgets/                 the three dashboard widgets
src/probe.js                 "Test the connection" action
src/sources/tcp.js           TCP stream (also the USB/ser2net bridge), reconnection with backoff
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
image `ghcr.io/vstof/gladys-linky-p1:1.2.6`.

After upgrading an existing install, rebuild and reinstall the new image tag so
the container is recreated, then go to **Integrations → your integration →
Discovery** and click **Update** on the "Compteur P1 (Linky)" card: Gladys does
not add new features to an already-created device on its own.

## Protocol read

| OBIS | Meaning | Feature |
|---|---|---|
| `1-0:1.7.0` | instantaneous power imported (kW → W) | `Puissance consommée` |
| `1-0:2.7.0` | instantaneous power exported | `Puissance produite` |
| `1-0:1.8.1` / `1-0:1.8.2` | peak / off-peak imported indices (kWh) | `Index consommation …` |
| `1-0:1.8.0` | total imported index (kWh) | `Index consommation (total)` |
| `1-0:2.8.1` / `1-0:2.8.2` / `1-0:2.8.0` | exported indices | `Index production …` |
| `1-0:32.7.0` / `52.7.0` / `72.7.0` | voltage L1 / L2 / L3 (V) | `Tension L1..L3` |
| `1-0:31.7.0` / `51.7.0` / `71.7.0` | current L1 / L2 / L3 (A) | `Courant L1..L3` |
| `1-0:9.7.0` / `1-0:10.7.0` | apparent power imported / exported (kVA → VA) | `Facteur de puissance (cos φ)` (%) |
| `0-0:96.14.0` | active tariff | `Tarif actif` |
| `0-0:96.1.1` | meter identifier | `Identifiant compteur` |

cos φ = P / S is published in percent (0–100), from the active power
(`1-0:1.7.0` / `1-0:2.7.0`, kW) and the apparent power of the direction the
meter is in. ORES P1 does not publish kVA (`9.7.0`), so S is reconstructed from
the meter's phase voltages and currents: `S = Σ(V·I)` (VA). When the meter does
publish kVA, that value wins. No value at idle (P = 0).

Every payload received is logged at debug level (`LOG_LEVEL=debug`): the raw
text (truncated) and the normalized readings it produced — meter telegrams and
solar input messages (with their MQTT topic) alike.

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
