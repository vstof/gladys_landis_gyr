# Changelog

All notable changes to this integration are documented here.

## [1.2.7]

### Changed

- Summary tiles now put each unit right after its number (e.g.
  `6 kWh/41,7 %`, `2kWh/1,5kWh`, `92%/230V/3kW`), staying within Gladys'
  12-character value limit by compacting the spelling and precision when needed.
- Tiles 4 and 5 are explicitly labelled "du jour" / "today": they show the
  daily HP/HC deltas of the cumulative indices, not instantaneous power.

## [1.2.6]

### Changed

- Summary widget reorganized into six combined tiles (values separated by "/"):
  live consumption; total consumption / solar share %; solar production /
  autoconsumption %; grid consumption HP / HC; grid injection HP / HC; cos φ %
  / L1 voltage / peak power (kW). The four absolute meter indices stay below.
- Daily and hourly injection is now split between HP and HC as well.

## [1.2.5]

### Added

- Summary widget: a second percentage, **Part solaire / conso**, showing the
  share of total consumption covered by self-consumed solar production
  (`selfConsumed / totalConsumption × 100`). Peak power today moved to the
  status rows to stay within the Gladys 6-tile limit.

## [1.2.4]

### Fixed

- Belgian / ORES P1 phase OBIS: voltages are read from `1-0:32.7.0`,
  `52.7.0`, `72.7.0` and currents from `1-0:31.7.0`, `51.7.0`, `71.7.0`
  (previously a non-standard `.0/.1/.2` numbering).
- cos φ is no longer undefined on ORES meters: they do not publish kVA
  (`1-0:9.7.0`), so the apparent power is reconstructed from the phase voltages
  and currents (`S = Σ(V·I)`) and cos φ = P / S. The kVA OBIS wins when present.

### Added

- Summary widget: tiles for **total consumption today** and **solar production**;
  injection today and L1 voltage moved to the status rows to stay within the
  Gladys 6-tile limit.
- New **Compteur P1 — Réseau HP/HC** widget: today's grid consumption in HP/T1
  and HC/T2, their total, active tariff and cumulated HP/HC counters.
- Daily and hourly HP/HC grid consumption in `/data` statistics.

## [1.2.3]

### Added

- **Dedicated solar broker credentials**: "Solar broker username" and "Solar
  broker password" for the solar MQTT subscription, independent of the meter's
  MQTT credentials (leave empty to reuse them).
- **"Test the solar input" action**: subscribes to the solar topic (or polls the
  solar URL) for a few seconds and reports the first reading or the exact
  failure — diagnostics no longer depend on the meter's "Test the connection".

## [1.2.2]

### Changed

- Power factor (cos φ) is now simply `P / S`: the active power (kW) over the
  apparent power (kVA), both published by the meter. The per-phase OBIS,
  reactive-power and `V×I` estimate fallbacks are removed.
- Every payload received is logged at debug level (`LOG_LEVEL=debug`): the raw
  text, truncated, then the normalized readings. The solar input messages are
  traced the same way, with their MQTT topic.

## [1.2.1]

### Added

- Power factor (cos φ) as a read-only device feature (percent) and a summary
  widget tile. It uses the meter's own OBIS (`1-0:13.7.0` or the per-phase
  `33.7.0`/`53.7.0`/`73.7.0`), then falls back to `P/√(P²+Q²)` with reactive
  power, `P/S` with apparent power, or `P/Σ(V·I)` for Linky frames that only
  carry active power, voltage and current. No value at idle (P = 0).
- The "Test the connection" action reports the cos φ it read.
- Documentation: after an upgrade, use **Update** on the device card in the
  Discovery tab — Gladys does not add new features to an existing device.

## [1.2.0]

### Fixed

- Docker image manifest label is escaped correctly on Windows and verified
  after build: installs no longer fail with `INVALID_MANIFEST`.
- `npm run publish:image` builds and pushes a multi-arch image with that label.

### Added

- Initial release: read-only driver for P1/DSMR electricity meters
  (Landis+Gyr E360-3P, Linky, Fluvius...).
- Three sources selected in the configuration: TCP (raw telegram stream), MQTT
  (topic carrying a telegram or JSON) and HTTP (polled URL).
- DSMR parser: values and units, per-phase voltage/current, hex identifiers,
  JSON keyed by OBIS code and JSON with friendly aliases.
- Features: consumed and produced power (W), consumed and produced energy
  indices (kWh), voltage and current per phase (V/A), active tariff, meter id.
- Tier (HP/HC) and total indices are never published together, so the derived
  consumptions cannot overlap.
- 30-minute consumption curve computed by Gladys from the published index;
  30-minute production curve computed by the integration (window state kept in
  `/data/linky-p1-production.json`).
- 30-second publishing throttle and 30-minute heartbeat, to keep a
  per-second meter from flooding the state history.
- Liveness: a source error or a silent reader is reported to Gladys as an
  unreachable meter, in French and English.
- `test_connection` action: opens the configured source and reports what it read.
- Four per-tariff counter features (consumption / injection, HP / HC) and
  `/data` statistics (daily, hourly, monthly, peak power, per-phase estimate).
- Two dashboard widgets: summary and hourly/daily/monthly stacked energy chart
  (injection, grid, solar).
- Optional solar production input (MQTT topic or HTTP URL), for exact
  autoconsumption and solar self-consumption when a solar inverter publishes it.

### Changed

- The summary voltage tile shows L1 only; the former "Total HP / HC" tile is
  replaced by the four absolute meter indices (consumption and production,
  HP/T1 and HC/T2), as four labelled rows. All numbers use a narrow no-break
  space for thousands and a comma for decimals in French.

### Removed

- The `P1 meter — Phases A/B/C` widget.
