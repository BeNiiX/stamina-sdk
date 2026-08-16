# stamina-react-native

📱 SDK d'attribution STAMINA pour React Native / Expo.
Fait partie du workspace [STAMINA](../README.md) · spec : `docs/03-SPEC-TECHNIQUE.md` §4.

## Installation

```bash
npm install stamina-react-native
# recommandé (enrichit le fingerprint → meilleur matching) :
npx expo install @react-native-async-storage/async-storage expo-device expo-localization
```

Le SDK fonctionne sans aucun module natif (fallbacks mémoire), mais AsyncStorage est
fortement recommandé pour la persistance de l'identité et de la queue offline.

## Usage

```ts
import { Platform } from 'react-native';
import { Stamina } from 'stamina-react-native';

// Le plus tôt possible — App.tsx, root layout ou _layout.tsx. Non bloquant.
await Stamina.configure({
  apiKey: Platform.select({
    ios: 'stam_ios_live_…',
    android: 'stam_android_live_…',
  })!,
});

// Events
await Stamina.sendEvent('login');
await Stamina.sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' });
await Stamina.sendEvent('custom', 'level_complete', { level: 5, score: 1200 });

// Vérifier la connectivité
const r = await Stamina.sendTestEvent();
console.log(r.success, r.message);
```

## ⚠️ Identité partagée avec RevenueCat (obligatoire pour le revenu)

Le rattachement du revenu aux installs repose sur un id commun :

```ts
import Purchases from 'react-native-purchases';

await Purchases.logIn(await Stamina.getDeviceUserId());
```

Sans cette ligne, les webhooks RevenueCat ne peuvent pas être joints aux installs → pas de
ROAS. (Pattern identique à ton setup Expo : un id anonyme unique partagé entre services.)

## Améliorer le matching (optionnel mais recommandé)

| Signal | Comment | Effet |
|---|---|---|
| **Install Referrer** (Android) | `react-native-play-install-referrer` → `configure({ installReferrer })` | Matching **déterministe** (le tracker met slug+click_id dans le referrer Play Store) |
| **AdServices token** (iOS) | Module natif `AAAttribution.attributionToken()` → `configure({ adservicesToken })` | Attribution Apple Search Ads déterministe niveau mot-clé |
| **IDFA / GAID** | `expo-tracking-transparency` (ATT) puis id pub → `configure({ advertisingId })` | Matching déterministe cross-réseau |

Sans ces signaux, le matching retombe sur le fingerprint probabiliste (IP + device + fenêtre
temporelle) — voir `stamina-tracker/supabase/migrations/002_matching.sql`.

## Comportement

- `configure()` : génère/charge un `device_user_id` (UUID persisté), enregistre l'install au
  **premier lancement uniquement** (fire & forget, retry au prochain launch si offline),
  émet `session_start` à chaque retour au premier plan.
- Queue offline persistée (500 events max), flush par batch de 100.
- Events standards reconnus par les rollups : `session_start`, `sign_up`, `register`,
  `start_trial`, `subscribe`, `purchase` (+ vos customs).

## Dev

```bash
npm install && npm run typecheck
```
