# Gladys Linky P1

Intégration externe **Gladys Assistant** pour compteurs électriques parlant
**P1 / DSMR** : **Landis+Gyr E360-3P**, **Linky**, compteurs Fluvius/ORES…

- Sources : **TCP** (télégramme brut), **MQTT** (topic), **HTTP** (URL) — les
  trois sont supportées, choisies dans la configuration.
- Données : puissance consommée **et** produite (W), indices d'énergie
  consommée **et** produite (kWh), tension et courant par phase (V/A), tarif
  actif, identifiant compteur.
- Historique : la **consommation 30 min** est calculée par Gladys à partir de
  l'index publié ; la **production 30 min** est calculée par l'intégration.

📖 Documentation utilisateur : [`docs/fr.md`](docs/fr.md) (FR) · [`docs/en.md`](docs/en.md) (EN)

## Développement

```bash
npm install
npm test        # node --test, aucun accès réseau
```

Architecture :

```
index.js                     câblage du SDK + cycle de vie des sources
src/config.js                DEFAULT_CONFIG + normalisation
src/dsmr.js                  parseur DSMR/JSON -> "readings" normalisés
src/production.js            fenêtres de production de 30 min (+ persistance /data)
src/probe.js                 action « Tester la connexion »
src/sources/tcp.js           flux TCP, reconnexion avec backoff
src/sources/mqtt.js          abonnement MQTT (client mqtt)
src/sources/http.js          polling HTTP(S)
src/sources/index.js         fabrique de source selon la configuration
src/devices/index.js         registre des appareils
src/devices/meter.js         le compteur : features, publication, statut, action
gladys-assistant-integration.json   manifeste
test/                        43 tests
```

## Construire et installer

```bash
npm run build:image     # docker build + étiquette io.gladysassistant.manifest
```

Puis Gladys → **Intégrations → Installer une intégration → Mode développeur →**
image `linky-p1-gladys:1.0.0`.

## Protocole lu

| OBIS | Signification | Feature |
|---|---|---|
| `1-0:1.7.0` | puissance instantanée appelée (kW → W) | `Puissance consommée` |
| `1-0:2.7.0` | puissance instantanée injectée | `Puissance produite` |
| `1-0:1.8.1` / `1-0:1.8.2` | index appelés HP / HC (kWh) | `Index consommation …` |
| `1-0:1.8.0` | index appelé total (kWh) | `Index consommation (total)` |
| `1-0:2.8.1` / `1-0:2.8.2` / `1-0:2.8.0` | index injectés | `Index production …` |
| `1-0:32.7.x` | tension phase x+1 (V) | `Tension L1..L3` |
| `1-0:52.7.x` | courant phase x+1 (A) | `Courant L1..L3` |
| `0-0:96.14.0` | tarif actif | `Tarif actif` |
| `0-0:96.1.1` | identifiant compteur | `Identifiant compteur` |

Les JSON publiés par les firmwares tiers sont aussi acceptés (clés OBIS ou
noms courants, voir la doc utilisateur).

## Validation du manifeste

```bash
npx github:GladysAssistant/integration-store --skip-image-check .
```

`--skip-image-check` est attendu : l'image est construite localement et
installée par son nom (mode développeur), elle n'est pas publiée sur le store.

## Licence

Apache-2.0. Gladys Assistant est également sous licence Apache-2.0.
