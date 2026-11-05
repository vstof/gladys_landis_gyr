# Compteur P1 / DSMR pour Gladys Assistant

Intégration externe qui lit un compteur électrique par son **port P1** (DSMR) :
**Landis+Gyr E360-3P**, **Linky**, compteurs Fluvius/ORES…, via un lecteur sur
votre réseau (TCP, MQTT ou HTTP).

## Ce que l'intégration donne

| Donnée | Feature Gladys | Historique |
|---|---|---|
| Puissance consommée (W) | `Puissance consommée` | ✅ (1 point / 30 s max) |
| Puissance produite (W) | `Puissance produite` | ✅ |
| Énergie consommée (kWh) | `Index consommation HP/HC` | ✅ **courbe 30 min calculée par Gladys** |
| Énergie produite (kWh) | `Index production HP/HC` | ✅ **courbe 30 min calculée par l'intégration** |
| Tension L1/L2/L3 (V) | `Tension L1..L3` | lecture en direct |
| Courant L1/L2/L3 (A) | `Courant L1..L3` | lecture en direct |
| Tarif actif | `Tarif actif` (Tarif 1 HP / Tarif 2 HC) | lecture en direct |
| Identifiant compteur | `Identifiant compteur` | lecture en direct |

Le compteur n'a **aucune commande** : tout est en lecture.

### Historique : qui calcule quoi ?

- **Consommation 30 min** : publiée automatiquement par **Gladys** à partir de
  l'index que publie l'intégration (il crée la feature `Index … (consumption)`
  quand vous créez l'appareil, puis calcule les écarts toutes les 30 minutes).
  C'est Gladys 5.3 ou supérieur qui sait faire — d'où `gladys_version: ">=5.3.0"`.
- **Production 30 min** : Gladys ne dérive pas les index de production, alors
  l'intégration clôt elle-même chaque fenêtre de 30 minutes (état persisté dans
  `/data/linky-p1-production.json`) et publie le delta à la fermeture.

### Indices HP/HC et index total

Le télégramme porte parfois `1-0:1.8.1` (HP) **et** `1-0:1.8.0` (total). Les
publier tous les deux ferait deux courbes qui se recouvrent → **consommation
comptée deux fois** dans les tableaux de bord. Règle appliquée :

- si les indices par tarif existent → seuls eux sont publiés (leur somme est le total) ;
- sinon → l'index total est publié.

## Prérequis

1. **Un lecteur P1** : le port P1 du compteur est un port série (3,3 V /
   5 V selon le profil), il ne se branche pas sur Gladys directement. Un
   lecteur le transforme en données réseau :
   - **ESP32 / ESP-DSMR / ESPHome** qui publie un topic MQTT → source **MQTT** ;
   - **dsmr-reader** ou un bridge P1 qui expose le flux TCP → source **TCP** ;
   - un boîtier qui sert le télégramme (ou du JSON) via une URL → source **HTTP**.
2. **Gladys 5.3 ou supérieur**, avec accès au socket Docker.
3. Le lecteur et Gladys sur le **même réseau** que le compteur.

## Configuration

| Champ | Rôle |
|---|---|
| **Type de source** | `TCP`, `MQTT` ou `HTTP` |
| **Adresse du lecteur** | IP/hôte (TCP, MQTT) ou URL complète (HTTP) |
| **Port** | `0` = défaut (TCP 23, MQTT 1883 ; HTTP pris dans l'URL) |
| **Topic MQTT** | topic portant le télégramme ou un JSON (génériques `+`/`#` acceptés) |
| **Utilisateur / mot de passe MQTT** | si le broker est protégé |
| **Intervalle de lecture (s)** | HTTP : fréquence d'interrogation ; toutes sources : contrôle du flux (un compteur silencieux 5× ce délai est signalé injoignable) |

Bouton **« Tester la connexion »** : ouvre la source pendant ~12 s et affiche
la puissance, l'énergie et la tension lues — c'est le plus rapide pour valider
une IP, un topic ou une URL.

### Formats de payload acceptés

La source envoie un texte ; trois formes sont reconnues :

1. **Télégramme DSMR brut** (celui du port P1, avec ou sans ligne de CRC) ;
2. **JSON dont les clés sont des codes OBIS** : `{ "1-0:1.7.0": 312, "1-0:1.8.1": 123.4 }` ;
3. **JSON avec des noms courants** : `power_consumption`, `power_production`,
   `energy_consumption`, `energy_production`, `voltage_l1`, `current_l1`,
   `tariff`, `meter_id`…

Attention : un JSON **sans unité** est pris tel quel dans l'unité cible
(W pour la puissance, kWh pour l'énergie). Si votre module publie des kW,
multipliez par 1000 avant.

## Installation

```bash
git clone <ce-dépôt> linky-p1 && cd linky-p1
npm run build:image     # docker build + étiquette io.gladysassistant.manifest
```

Puis Gladys → **Intégrations → Installer une intégration → Mode développeur** →
image `linky-p1-gladys:1.0.0`. Renseignez la source, cliquez sur
**« Tester la connexion »**, puis créez l'appareil **« Compteur P1 (Linky) »**
en Découverte et placez-le dans une pièce.

> Sans l'étiquette du manifeste, l'installation échoue avec `MANIFEST_NOT_FOUND`
> : c'est le rôle du script `npm run build:image`.

## Dépannage

| Symptôme | Cause probable |
|---|---|
| « Tester la connexion » : aucune donnée reçue | Mauvaise IP/port, topic MQTT faux, URL erronée, ou le lecteur n'est pas allumé |
| Statut « Compteur injoignable » | Plus de flux depuis 5× l'intervalle : vérifier le lecteur et le câble P1 |
| Aucune valeur connue dans le payload | Le JSON utilise un nom que l'intégration ne connaît pas : ouvrez un ticket avec un exemple de payload |
| Puissance nulle mais index qui monte | Normal : la puissance instantanée est à 0 W au moment de la lecture |
| Index HP/HC absents | Le compteur est en tarif unique et ne publie pas ces indices : l'index total prend le relais |
| Courbe de consommation absente | Gladys < 5.3, ou la feature `… (consumption)` n'a pas été créée : recréez l'appareil depuis la Découverte |

## Limites

- **Pas de commande** : le port P1 est en lecture seule.
- **Pas de vérification de checksum** : le CRC du télégramme est détecté mais
  non recalculé (un lecteur défaillant reste détectable par le statut).
- Les fenêtres de production perdues à l'arrêt (au plus une) ne sont pas
  recomposées : elles repartent proprement au prochain redémarrage.
