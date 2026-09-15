# stamina-react-native

📱 SDK d'attribution STAMINA pour React Native / Expo.
Fait partie du workspace [STAMINA](../README.md) · spec : `docs/03-SPEC-TECHNIQUE.md` §4 ·
gap analysis vs AppSprint : `docs/06-SDK-GAP-ANALYSIS.md`.

## Installation

```bash
npm install stamina-react-native
# OBLIGATOIRE : async-storage (sans lui, l'identifiant n'est pas persisté → un « install » par lancement)
# recommandé : expo-device (modèle), expo-localization (langue/fuseau), expo-application (IDFV)
npx expo install @react-native-async-storage/async-storage expo-device expo-localization expo-application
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

// Onboarding : funnel typé. Nom d'étape STABLE en snake_case (jamais de valeur dynamique).
// L'ordre des étapes se déclare dans le dashboard (Réglages → Funnel d'onboarding) ;
// `step` n'est qu'un indice de secours. Réservés : 'completed' (fin), 'skipped' (abandon).
await Stamina.trackOnboardingStep('choose_goal', { step: 2 });
await Stamina.trackOnboardingStep('completed');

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
| `autoTrackSessions` | `true` | `session_start` (`session_id`, `session_number`) sur configure + retour au 1er plan après **≥ 30 min** d'arrière-plan ; `session_end` (`duration_s`) au passage en arrière-plan |
| `advertisingId` | — | IDFA/GAID (les valeurs tout-à-zéro sont ignorées) |
| `installReferrer` / `adservicesToken` / `webviewUserAgent` | auto si module présent | Signaux déterministes |
| `customerUserId` | — | Id interne (retry auto en cas d'échec) |
| `googleAdsConsent` | — | `{ adUserData: 'granted' \| 'denied' \| 'unspecified' }` (DMA) |

## Comportements de fiabilité (leçons AppSprint)

- **Sessions numérotées, timeout 30 min** (mesuré depuis la dernière mise en arrière-plan, pas depuis le début de session) → rétention D1/D7/D30 fiable, « achat à la Nᵉ session », durée moyenne de session.
  `session_end` est ré-émis à chaque arrière-plan avec la durée cumulée : prendre `max(duration_s)` par `session_id`. Pas de `session_end` si l'app est tuée (la durée reste inconnue, la session compte quand même).
- **Install** : une seule fois, retry backoff 30s → 2min → 10min, puis au prochain launch.
- **Queue offline** persistée (500 max), flush par batch de 100 + **timer 20 s** + backoff
  exponentiel (30 s → 5 min) sur échec réseau.
- **Kill-switch** : clé rejetée (401/403) → plus aucun envoi jusqu'à `clearData()`.
- **Hygiène** : GAID/IDFA tout-à-zéro ignorés ; ne jamais mettre de PII brute dans
  `params`/`customerUserId` (persistés localement pour le retry).
- **WebView UA** collecté si `react-native-device-info` est présent — c'est le signal qui
  matche l'user-agent du clic web (leçon clé du changelog AppSprint).

## Modules optionnels — règle Metro (leçon du 2026-09-11)

Chaque module optionnel est chargé par un `require('nom-littéral')` dans son propre
`try/catch` (`src/native.ts`). C'est la **seule** forme que Metro accepte comme dépendance
optionnelle : un `require(variable)` ou un require passé via une fonction fait échouer le bundle
(ou renvoie null pour tout, `react-native` compris). Ne jamais « factoriser » ces requires.
`Stamina.getDeviceInfo().modules` indique ce qui a été résolu.

## Dev

```bash
npm install && npm run typecheck
```
