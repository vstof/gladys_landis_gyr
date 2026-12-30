# P1 / DSMR meter for Gladys Assistant

An external integration that reads an electricity meter through its **P1 port**
(DSMR): **Landis+Gyr E360-3P**, **Linky**, Fluvius/ORES meters…, via a reader
on your network (TCP, MQTT or HTTP).

## What it gives you

| Data | Gladys feature | History |
|---|---|---|
| Instant power consumed (W) | `Puissance consommée` | ✅ (at most 1 point / 30 s) |
| Instant power produced (W) | `Puissance produite` | ✅ |
| Energy consumed (kWh) | `Index consommation HP/HC` | ✅ **30-min curve computed by Gladys** |
| Energy produced (kWh) | `Index production HP/HC` | ✅ **30-min curve computed by the integration** |
| Voltage L1/L2/L3 (V) | `Tension L1..L3` | live read |
| Current L1/L2/L3 (A) | `Courant L1..L3` | live read |
| Power factor cos φ (%) | `Facteur de puissance (cos φ)` | live read |
| Active tariff | `Tarif actif` (Tarif 1 HP / Tarif 2 HC) | live read |
| Meter identifier | `Identifiant compteur` | live read |

The meter exposes **no command**: everything is read-only.

### Power factor (cos φ)

The `Facteur de puissance (cos φ)` feature is shown in percent (0–100 %). It is
**cos φ = P / S**: the active power (`1-0:1.7.0` / `1-0:2.7.0`, in kW) divided
by the apparent power of the direction the meter is in. ORES P1 (Wallonia) does
not publish kVA (`1-0:9.7.0`), so S is reconstructed from the meter's per-phase
voltages and currents: `S = Σ(V·I)` — voltages on `32.7.0` / `52.7.0` /
`72.7.0`, currents on `31.7.0` / `51.7.0` / `71.7.0`. If the meter publishes
`1-0:9.7.0` / `10.7.0`, that value wins. No value at idle (P = 0 W), where cos φ
is undefined.

To diagnose a meter, enable debug logs (`LOG_LEVEL=debug` on the container):
every received payload is logged there (raw text truncated, then the
normalized values), solar input messages included (with their MQTT topic). The
"Test the connection" button also reports the value it read.

### History: who computes what?

- **30-minute consumption**: published automatically by **Gladys** from the
  index the integration publishes (the core creates the `… (consumption)`
  feature when you create the device, then computes the deltas every 30
  minutes). This is a Gladys 5.3+ behaviour — hence `gladys_version: ">=5.3.0"`.
- **30-minute production**: Gladys derives no curve from a production index, so
  the integration closes each 30-minute window itself (state persisted in
  `/data/linky-p1-production.json`) and publishes the delta when it closes.

### HP/HC tiers and the total index

The telegram may carry `1-0:1.8.1` (peak) **and** `1-0:1.8.0` (total).
Publishing both creates two overlapping curves → **energy counted twice** in
the dashboards. Rule applied:

- when tier indices exist, only they are published (their sum *is* the total);
- otherwise the total index is published.

## Requirements

1. **A P1 reader**: the P1 port of the meter is a serial port (3.3 V / 5 V
   depending on the profile), it does not plug into Gladys directly. A reader
   turns it into network data:
   - **ESP32 / ESP-DSMR / ESPHome** publishing an MQTT topic → **MQTT** source;
   - **dsmr-reader** or a P1 bridge exposing the stream → **TCP** source;
   - a box serving the telegram (or JSON) at a URL → **HTTP** source.
2. **Gladys 5.3 or newer**, with access to the Docker socket.
3. The reader and Gladys on the **same network** as the meter.

## Configuration

| Field | Role |
|---|---|
| **Source type** | `TCP`, `MQTT` or `HTTP` |
| **Reader address** | IP/hostname (TCP, MQTT) or full URL (HTTP) |
| **Port** | `0` = default (TCP 23, MQTT 1883 ; HTTP comes from the URL) |
| **MQTT topic** | topic carrying the telegram or a JSON payload (`+`/`#` allowed) |
| **MQTT username / password** | when the broker requires them |
| **Read interval (s)** | HTTP: polling rate ; every source: liveness check (a meter silent for 5× this delay is flagged unreachable) |

The **"Test the connection"** button opens the source for ~12 s and reports the
power, energy and voltage it read — the fastest way to validate an IP, a topic
or a URL.

### Accepted payload formats

The source sends text; three shapes are recognised:

1. **A raw DSMR telegram** (what the P1 port emits, with or without CRC line);
2. **JSON keyed by OBIS code**: `{ "1-0:1.7.0": 312, "1-0:1.8.1": 123.4 }`;
3. **JSON with friendly names**: `power_consumption`, `power_production`,
   `energy_consumption`, `energy_production`, `voltage_l1`, `current_l1`,
   `tariff`, `meter_id`…

Beware: a JSON **without a unit** is taken as is in the target unit (W for
power, kWh for energy). If your module publishes kW, multiply by 1000 first.

## Installation

```bash
git clone <this-repo> linky-p1 && cd linky-p1
npm run build:image     # docker build + io.gladysassistant.manifest label
```

Then Gladys → **Integrations → Install an integration → Developer mode** →
image `ghcr.io/vstof/gladys-linky-p1:1.2.6`. Fill in the source, press
**"Test the connection"**, then create the **"Compteur P1 (Linky)"** device
from Discovery and put it in a room.

> Without the manifest label the install fails with `MANIFEST_NOT_FOUND`:
> that is what `npm run build:image` is for.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Test the connection": no data received | Wrong IP/port, wrong MQTT topic, wrong URL, or the reader is off |
| "Compteur injoignable" status | No data for 5× the interval: check the reader and the P1 cable |
| "No known value" in the payload | The JSON uses a name this integration does not know: report a payload sample |
| Power at 0 W while the index climbs | Normal: the instantaneous reading was taken at 0 W |
| No HP/HC indices | Single-tariff meter not reporting them: the total index takes over |
| No consumption curve | Gladys < 5.3, or the `… (consumption)` feature is missing: recreate the device from Discovery |

## Limits

- **No command**: the P1 port is read-only.
- **No checksum verification**: the telegram CRC is detected but not
  recomputed (a failing reader is still visible through the status).
- The production windows lost at shutdown (one at most) are not rebuilt: the
  next start opens a fresh window.

## Counters, dashboards and solar production

Four read-only kWh features count the **consumption and injection per tariff**
(HP/T1, HC/T2) since the integration started; their history lives in Gladys.
They are plain energy values, not indices, so no second consumption curve is
derived from them.

Two dashboard widgets are available:

1. **P1 meter — Summary**: live consumption and active tariff, today's
   consumption/injection, today's peak power, autoconsumption %, L1 voltage, and
   the four absolute meter indices — consumption HP/T1, consumption HC/T2,
   production HP/T1 and production HC/T2 (shown as four labelled rows, because
   Gladys caps a tile's value at 12 characters). Thousands use a narrow
   no-break space and decimals use a comma in French.
2. **P1 meter — Energy**: a stacked bar chart over hours, days or months with
   injection (negative), grid consumption and solar self-consumption.

The energy statistics are kept in `/data/linky-p1-stats.json` (rolling history:
400 days of totals, 40 days of hourly detail).

**Solar production is optional.** A P1 meter measures the grid exchange, not
the roof. To get exact autoconsumption and the solar series, enable MQTT
publishing in the **Huawei SUN2000** integration (v1.13+), then set **Solar
input = MQTT** here with the same topic (default `gladys/solar/huawei`), port
(1883) and broker credentials. **Solar broker username / password** are
separate from the meter's MQTT credentials — leave them empty to reuse the
meter's. If the meter source is TCP/HTTP, fill in **Solar broker address**
explicitly (it is only inferred from the reader address when the meter source
is MQTT). The **"Test the solar input"** button subscribes to the solar topic
(or polls the solar URL) for a few seconds and reports the first reading — it
diagnoses the solar link independently of "Test the connection", which only
tests the meter. Any HTTP URL returning `{"power": W}` or `{"total": kWh}`
works too. Without a solar input the solar-dependent tiles are omitted and
the chart shows grid and injection only — no value is fabricated.
