# Changelog

## 0.7.0 — 2026-12-03

Environnement du build : les builds de test (Metro, simulateur, TestFlight, recette) sortent des chiffres.

- `extras.environment` envoyé avec l'install : `production`, `testflight`, `debug` ou `simulator`. Le
  dashboard ne compte que la production.
- `Stamina.configure({ environment })` pour brancher la variable d'environnement de l'app
  (`process.env.EXPO_PUBLIC_APP_ENV`…).
- Réglage de build lu par les modules natifs : clé `StaminaEnvironment` de l'Info.plist, meta-data
  `io.getstamina.environment` du manifeste ; l'option `environment` du plugin Expo écrit les deux au prebuild.
- Priorité : explicite, puis réglage de build, puis détection automatique. Alias `prod` → `production`,
  `dev` / `development` → `debug` ; une valeur hors format `[a-z0-9_-]{1,32}` est ignorée avec un
  avertissement, une valeur vide ou une variable non résolue est ignorée en silence.
- Garde-fou : un build debug ou sur simulateur ne peut pas se déclarer `production`.
- `environment` envoyé au premier niveau de chaque lot d'événements et de chaque `identify` : un appareil
  installé avec une version antérieure est reclassé dès son premier envoi. Recalculé à chaque `configure()`,
  jamais persisté.
- Première publication publique sur npm (licence MIT).

## 0.6.1 — 2026-09-18

- File d'événements : les événements arrivés pendant un envoi partent dès la fin de celui-ci.
- `extras.sdk_platform` envoyé avec l'install.

## 0.6.0 — 2026-09-18

- Module natif embarqué (Swift + Kotlin, Expo Modules API), sans dépendance tierce : jeton AdServices
  (Apple Search Ads), IDFA / GAID, IDFV, Install Referrer, user-agent WebView.
- IDFA rattaché automatiquement à l'install après le consentement ATT ; `syncAdvertisingId()` pour les apps
  qui gèrent elles-mêmes le prompt.

## 0.5.1 — 2026-09-16

- Durcissement : file verrouillée, délai d'expiration des requêtes, kill-switch sur réponse JSON, `configure()`
  idempotent.

## 0.3.0 — 2026-09-15

- Sessions numérotées et `session_end`, funnel d'onboarding typé.
- `api.getstamina.io` en adresse principale, `workers.dev` en repli.

## 0.1.0 — 2026-08-15

- Première version : attribution d'install, événements, plugin Expo, sessions, retry avec backoff.
