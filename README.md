# stamina-react-native

📱 SDK d'attribution STAMINA pour React Native / Expo.
Fait partie du workspace [STAMINA](../README.md) · spec : `docs/03-SPEC-TECHNIQUE.md` §4 ·
gap analysis vs AppSprint : `docs/06-SDK-GAP-ANALYSIS.md`.

## Installation

```bash
npm install stamina-react-native
# fortement recommandé (persistance + fingerprint enrichi → meilleur matching) :
npx expo install @react-native-async-storage/async-storage expo-device expo-localization
# optionnels mais conseillés :
npx expo install expo-tracking-transparency        # prompt ATT iOS
npm install react-native-device-info               # WebView UA (signal de matching critique)
npm install react-native-play-install-referrer     # Install Referrer Android (déterministe)
```

### Plugin Expo (obligatoire pour les builds EAS)

```json
{
  "plugins": [
    ["stamina-react-native", { "trackingDescription": "Nous utilisons cet identifiant pour mesurer nos campagnes." }]
  ]
}
```

Injecte au prebuild : `NSUserTrackingUsageDescription` (iOS) + permissions `INTERNET`,
`ACCESS_NETWORK_STATE`, `AD_ID` (Android). **Sans lui, le build Android part sans AD_ID →
GAID silencieusement absent.** Option `advertisingAttributionEndpoint` pour SKAN.

## Usage

```ts
import { Platform } from 'react-native';
import { Stamina } from 'stamina-react-native';

// Le plus tôt possible — App.tsx / _layout.tsx. Non bloquant.
await Stamina.configure({
  apiKey: Platform.select({ ios: 'stam_ios_live_…', android: 'stam_android_live_…' })!,
});

// ⚠️ OBLIGATOIRE pour le revenu : identité partagée RevenueCat
import Purchases from 'react-native-purchases';
await Purchases.logIn(await Stamina.getDeviceUserId());

// Events (taxonomy standard normalisée, le reste part en custom)
await Stamina.sendEvent('login');
await Stamina.sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' });
await Stamina.sendEvent('custom', 'level_complete', { level: 5, score: 1200 });

// Connectivité
const r = await Stamina.sendTestEvent();

// Attribution de cet install (deferred deep linking / personnalisation onboarding)
const attribution = await Stamina.getAttribution();
// { status: 'resolved', isAttributed: true, source: 'tiktok_ads', method: 'probabilistic', … }

// ATT iOS (après configure ; true direct sur Android)
const granted = await Stamina.requestTrackingAuthorization();
if (granted) await Stamina.refreshAttribution();
```

## API

| Méthode | Rôle |
|---|---|
| `configure(config)` | Init non bloquante ; install en arrière-plan avec retry/backoff (30s/2min/10min) |
| `getDeviceUserId()` | Id anonyme stable — **à passer à RevenueCat** |
| `sendEvent(name, subtype?, params?)` | Event ; `revenue`/`price` + `currency` pour le revenu |
| `sendTestEvent()` | Vérification de connectivité (marche même SDK désactivé) |
| `getAttribution()` / `refreshAttribution()` | Attribution résolue de l'install (cache / refetch) |
| `setCustomerUserId(id)` | Lie ton id interne (opaque/hashé — jamais de PII brute) |
| `requestTrackingAuthorization()` | Prompt ATT iOS (true sur Android) |
| `flush()` | Vide la queue immédiatement |
| `clearData()` | Reset complet (kill-switch inclus) |
| `isInitialized()` / `isSdkDisabled()` | État |
| `getDeviceInfo()` | Diagnostic des signaux collectés |
| `destroy()` | Coupe timers/listeners |

### Config

| Option | Défaut | Description |
|---|---|---|
| `apiKey` | — | Clé plateforme (`stam_ios_live_…` / `stam_android_live_…`) |
| `endpoint` | worker de prod | Override de l'API d'ingestion |
| `autoTrackSessions` | `true` | `session_start` sur configure + foreground, **débouncé 30 min** |
| `advertisingId` | — | IDFA/GAID (les valeurs tout-à-zéro sont ignorées) |
| `installReferrer` / `adservicesToken` / `webviewUserAgent` | auto si module présent | Signaux déterministes |
| `customerUserId` | — | Id interne (retry auto en cas d'échec) |
| `googleAdsConsent` | — | `{ adUserData: 'granted' \| 'denied' \| 'unspecified' }` (DMA) |

## Comportements de fiabilité (leçons AppSprint)

- **Sessions débouncées 30 min** → rétention D1/D7/D30 fiable.
- **Install** : une seule fois, retry backoff 30s → 2min → 10min, puis au prochain launch.
- **Queue offline** persistée (500 max), flush par batch de 100 + **timer 20 s** + backoff
  exponentiel (30 s → 5 min) sur échec réseau.
- **Kill-switch** : clé rejetée (401/403) → plus aucun envoi jusqu'à `clearData()`.
- **Hygiène** : GAID/IDFA tout-à-zéro ignorés ; ne jamais mettre de PII brute dans
  `params`/`customerUserId` (persistés localement pour le retry).
- **WebView UA** collecté si `react-native-device-info` est présent — c'est le signal qui
  matche l'user-agent du clic web (leçon clé du changelog AppSprint).

## Dev

```bash
npm install && npm run typecheck
```
