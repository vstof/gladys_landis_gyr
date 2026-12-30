# P1 / DSMR meter for Gladys Assistant

External integration that reads an electricity meter through its **P1 port**
(DSMR): **Landis+Gyr E360-3P**, **Linky**, Fluvius/ORES meters…, via a reader
on your network (TCP, MQTT or HTTP).

## What the integration provides

| Data | Gladys feature | History |
|---|---|---|
| Power consumed (W) | `Puissance consommée` | ✅ (at most 1 point / 30 s) |
| Power produced (W) | `Puissance produite` | ✅ |
| Energy consumed (kWh) | `Index consommation HP/HC` | ✅ **30-min curve computed by Gladys** |
| Energy produced (kWh) | `Index production HP/HC` | ✅ **30-min curve computed by the integration** |
| Voltage L1/L2/L3 (V) | `Tension L1..L3` | live reading |
| Current L1/L2/L3 (A) | `Courant L1..L3` | live reading |
| Power factor cos φ (%) | `Facteur de puissance (cos φ)` | live reading |
| Active tariff | `Tarif actif` (Tarif 1 peak / Tarif 2 off-peak) | live reading |
| Meter identifier | `Identifiant compteur` | live reading |

The meter exposes **no commands**: everything is read-only.

### Facteur de puissance (cos φ)

Le capteur `Facteur de puissance (cos φ)` est affiché en pourcentage (0–100 %).
Il vaut **cos φ = P / S** : la puissance active (`1-0:1.7.0` / `1-0:2.7.0`, en
kW) divisée par la puissance apparente du sens dans lequel le compteur
travaille. La trame P1 d'ORES (Wallonie) ne publie pas de kVA (`1-0:9.7.0`) :
la puissance apparente est donc reconstruite à partir des tensions et courants
par phase mesurés par le compteur, `S = Σ(V·I)` — tensions `32.7.0` /
`52.7.0` / `72.7.0`, courants `31.7.0` / `51.7.0` / `71.7.0`. Si le compteur
publie `1-0:9.7.0` / `10.7.0`, cette valeur est utilisée en priorité. Aucune
valeur n'est publiée à l'arrêt (P = 0 W), où cos φ n'a pas de sens.

Pour diagnostiquer, activez les logs de débogage (`LOG_LEVEL=debug` sur le
conteneur) : chaque payload reçu y est affiché (texte brut tronqué, puis les
valeurs normalisées). Le bouton « Tester la connexion » affiche aussi la valeur
lue.

### History: who computes what?

- **30-minute consumption**: published automatically by **Gladys** from the
  index published by the integration (it creates the `Index … (consumption)`
  feature when you create the device, then computes the deltas every 30
  minutes). This requires Gladys 5.3 or newer — hence `gladys_version: ">=5.3.0"`.
- **30-minute production**: Gladys derives no curve from a production index, so
  the integration closes each 30-minute window itself (state persisted in
  `/data/linky-p1-production.json`) and publishes the delta when it closes.

### HP/HC tiers and the total index

The telegram may carry `1-0:1.8.1` (peak) **and** `1-0:1.8.0` (total). Publishing
both creates two overlapping curves → **energy counted twice** in the
dashboards. Rule applied:

- when tier indices exist, only they are published (their sum *is* the total);
- otherwise the total index is published.

## Requirements

1. **A P1 reader**: the P1 port of the meter is a serial port (3.3 V / 5 V
   depending on the profile); it does not plug into Gladys directly. A reader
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
| **Port** | `0` = default (TCP 23, MQTT 1883; HTTP comes from the URL) |
| **MQTT topic** | topic carrying the telegram or a JSON payload (`+`/`#` allowed) |
| **MQTT username / password** | when the broker requires them |
| **Read interval (s)** | HTTP: polling rate; every source: liveness check (a meter silent for 5× this delay is flagged unreachable) |

The **"Test the connection"** button opens the source for ~12 s and shows the
power, energy and voltage it read — the fastest way to validate an IP, a topic
or a URL.

### Accepted payload formats

The source sends text; three shapes are recognized:

1. **A raw DSMR telegram** (the one from the P1 port, with or without the CRC line);
2. **JSON keyed by OBIS code**: `{ "1-0:1.7.0": 312, "1-0:1.8.1": 123.4 }`;
3. **JSON with friendly names**: `power_consumption`, `power_production`,
   `energy_consumption`, `energy_production`, `voltage_l1`, `current_l1`,
   `tariff`, `meter_id`…

Caution: a JSON **without a unit** is taken as-is in the target unit (W for
power, kWh for energy). If your module publishes kW, multiply by 1000 first.

## Installation

```bash
git clone <this-repo> linky-p1 && cd linky-p1
npm run build:image     # docker build + io.gladysassistant.manifest label
```

Then Gladys → **Integrations → Install an integration → Developer mode** →
image `ghcr.io/vstof/gladys-linky-p1:1.2.7`. Fill in the source, click
**"Test the connection"**, then create the **"Compteur P1 (Linky)"** device
from Discovery and place it in a room.

> Without the manifest label, installation fails with `MANIFEST_NOT_FOUND`:
> that is what `npm run build:image` is for.

**Mise à jour d'un device déjà créé.** Gladys n'ajoute pas automatiquement les
nouveaux capteurs à un device existant : la découverte signale seulement un
changement de structure. Après une mise à jour, ouvrez **Intégrations → votre
intégration → Découverte** et cliquez sur **Mettre à jour** sur la carte
« Compteur P1 (Linky) ». Le capteur `Facteur de puissance (cos φ)` apparaît
alors sans recréer le device (son historique est conservé).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Test the connection": no data received | Wrong IP/port, wrong MQTT topic, wrong URL, or the reader is off |
| "Compteur injoignable" (meter unreachable) status | No data for 5× the interval: check the reader and the P1 cable |
| No known value in the payload | The JSON uses a name the integration does not recognize: open an issue with a sample payload |
| Zero power but a rising index | Normal: the instantaneous power was 0 W at the time of the reading |
| No HP/HC indices | The meter uses a single tariff and does not report them: the total index takes over |
| No consumption curve | Gladys < 5.3, or the `… (consumption)` feature was not created: recreate the device from Discovery |
| The new `Facteur de puissance` feature is missing | Click **Update** on the device card in the Discovery tab after upgrading (Gladys does not add features to an existing device on its own) |
| No `Facteur de puissance` value | Your meter publishes none of `13.7.0`, `3.7.0`/`4.7.0`, `9.7.0`/`10.7.0` or per-phase V/I; check with **Test the connection** |

## Limits

- **No commands**: the P1 port is read-only.
- **No checksum verification**: the telegram CRC is detected but not recomputed
  (a failing reader is still visible through the status).
- Production windows lost on shutdown (at most one) are not rebuilt: they
  restart cleanly on the next boot.

## Compteurs, tableaux de bord et production solaire

Quatre fonctionnalités en lecture seule comptent la **consommation et l'injection
par tarif** (HP/T1, HC/T2) depuis le démarrage de l'intégration ; leur historique
est conservé par Gladys. Ce sont des valeurs d'énergie simples, pas des index :
aucune courbe de consommation supplémentaire n'est dérivée.

Trois widgets sont disponibles :

1. **Compteur P1 — Résumé** : 6 tuiles combinées — consommation instantanée et
   tarif actif ; **Total / part solaire** (consommation totale du jour /
   pourcentage couvert par le solaire autoconsommé) ; **Solaire / autocons.**
   (production solaire / taux d'autoconsommation) ; **Réseau HP / HC**
   (prélèvement du jour par tarif) ; **Injection HP/HC du jour** (injection du
   jour par tarif) ; **cosφ % / V / pic kW** (facteur de puissance, tension L1,
   pic du jour) — puis les quatre index du compteur en lignes nommées. Gladys
   limite le widget à 6 tuiles et la valeur d'une tuile à 12 caractères : les
   valeurs associées sont affichées séparées par « / », chacune avec son unité
   juste après le chiffre (ex. `6 kWh/41,7 %`, `2kWh/1,5kWh`). Les milliers utilisent une
   espace insécable fine et les décimales une virgule en français.
2. **Compteur P1 — Énergie** : graphique en barres empilées (heures, jours ou
   mois) avec injection (négative), consommation du réseau et autoconsommation
   solaire.
3. **Compteur P1 — Réseau HP/HC** : consommation prélevée sur le réseau en
   heures pleines (HP/T1) et heures creuses (HC/T2) pour la journée en cours,
   leur total, le tarif actif et les cumuls HP/HC depuis le démarrage de
   l'intégration.

Les statistiques sont conservées dans `/data/linky-p1-stats.json` (400 jours de
totaux, 40 jours de détail horaire).

**La production solaire est optionnelle.** Un compteur P1 mesure les échanges
avec le réseau, pas la toiture. Pour obtenir une autoconsommation exacte, activez
la publication MQTT dans l'intégration **Huawei SUN2000** (v1.13+), puis choisissez
**Entrée solaire = MQTT** ici avec le même topic (par défaut
`gladys/solar/huawei`), le même port (1883) et les identifiants du broker.
Les champs **Utilisateur / Mot de passe du broker solaire** sont indépendants
de ceux du compteur : laissez-les vides pour réutiliser les identifiants MQTT
du compteur. Si la source du compteur est TCP/HTTP, renseignez explicitement
**Adresse du broker solaire** (elle n'est déduite de l'adresse du lecteur que
quand la source du compteur est MQTT). Le bouton **« Tester l'entrée solaire »**
s'abonne au topic solaire (ou interroge l'URL) pendant quelques secondes et
affiche la première valeur reçue : il diagnostique le lien solaire indépendamment
de « Tester la connexion », qui ne teste que le compteur. Toute URL HTTP
renvoyant `{"power": W}` ou `{"total": kWh}` convient aussi. Sans entrée solaire,
les tuiles correspondantes sont omises et le graphique n'affiche que réseau et
injection — aucune valeur n'est inventée.

Avec `LOG_LEVEL=debug` sur le conteneur, chaque message solaire reçu est tracé
(topic MQTT et contenu brut, puis la valeur normalisée) : c'est le moyen de
vérifier que l'inverter publie bien au bon endroit et dans un format reconnu.
