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
# signaux déterministes (à installer d'office : c'est ce qui rend l'attribution certaine) :
npx expo install expo-tracking-transparency        # prompt ATT iOS
npm install react-native-device-info               # WebView UA (signal de matching critique)
npm install react-native-play-install-referrer     # Install Referrer Android (déterministe)
npm install react-native-attribution-token         # jeton AdServices iOS = Apple Search Ads (campagne + mot-clé, déterministe)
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

// ⚠️ OBLIGATOIRE pour le revenu : identité partagée RevenueCat.
// Après Purchases.configure(), et à refaire après chaque Purchases.logIn / logOut de l'app.
// Couvre tous les cas (RC anonyme, UUID maison, id de compte) — voir « Identité RevenueCat ».
import Purchases from 'react-native-purchases';
await Stamina.linkRevenueCat(Purchases);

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
| `getDeviceUserId()` | Id anonyme stable (UUID persisté, ou `configure({ deviceUserId })`) |
| `linkRevenueCat(Purchases, { logIn? })` | Identité partagée RevenueCat, **tous cas couverts** — voir ci-dessous |
| `sendEvent(name, subtype?, params?)` | Event ; `revenue`/`price` + `currency` pour le revenu |
| `sendTestEvent()` | Vérification de connectivité (marche même SDK désactivé) |
| `getAttribution()` / `refreshAttribution()` | Attribution résolue de l'install (cache / refetch) |
| `setCustomerUserId(id)` | Lie ton id interne (opaque/hashé — jamais de PII brute) ; le revenu RevenueCat porté par cet id est aussi rattaché |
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
| `endpoint` | liste interne | Force une adresse unique (désactive le repli). Par défaut le SDK essaie `api.getstamina.io` puis `stamina-tracker.stamina.workers.dev` ; une adresse injoignable (erreur réseau) est écartée pour la durée du process |
| `autoTrackSessions` | `true` | `session_start` (`session_id`, `session_number`) sur configure + retour au 1er plan après **≥ 30 min** d'arrière-plan ; `session_end` (`duration_s`) au passage en arrière-plan |
| `advertisingId` | — | IDFA/GAID (les valeurs tout-à-zéro sont ignorées) |
| `installReferrer` / `adservicesToken` / `webviewUserAgent` | auto si module présent (`react-native-play-install-referrer`, `react-native-attribution-token` ou `@brigad/react-native-adservices`, `react-native-device-info`) | Signaux déterministes (Android Install Referrer, jeton AdServices iOS = Apple Search Ads) |
| `customerUserId` | — | Id interne (retry auto en cas d'échec) |
| `googleAdsConsent` | — | `{ adUserData: 'granted' \| 'denied' \| 'unspecified' }` (DMA) |

## Comportements de fiabilité (leçons AppSprint)

- **Sessions numérotées, timeout 30 min** (mesuré depuis la dernière mise en arrière-plan, pas depuis le début de session) → rétention D1/D7/D30 fiable, « achat à la Nᵉ session », durée moyenne de session.
  `session_end` est ré-émis à chaque arrière-plan avec la durée cumulée : prendre `max(duration_s)` par `session_id`. Pas de `session_end` si l'app est tuée (la durée reste inconnue, la session compte quand même).
- **Install** : une seule fois, retry backoff 30s → 2min → 10min, puis au prochain launch.
- **Queue offline** persistée (500 max), flush par batch de 100 + **timer 20 s** + backoff
  exponentiel (30 s → 5 min) sur échec réseau.
- **Kill-switch** : clé rejetée par le Worker (401/403 **JSON** `{ error }`) → plus aucun envoi jusqu'à `clearData()`.
  Un 403 HTML (challenge Cloudflare, proxy, portail captif) est traité comme une panne transitoire → backoff, jamais de coupure.
- **File verrouillée** : toutes les écritures de la file sont sérialisées et le flush ne retire que les événements
  effectivement envoyés (id local) → aucun événement perdu même en envois concurrents. Une file corrompue est réinitialisée sans exception.
- **Timeout réseau 15 s** par requête (AbortController) : une connexion qui pend ne bloque jamais la file.
- **`configure()` idempotent** : rappelé (hot reload, double montage), il remplace le listener AppState et le timer au lieu de les doubler ; les sessions sont sérialisées (une seule `session_start`).
- **Audit production 2026-09-16** : harnais Node (React Native Android simulé) contre l'API live — 15 scénarios verts (concurrence, file corrompue, AsyncStorage en erreur, 403 HTML, requête pendante, clé invalide, zéro promesse rejetée non gérée).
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

## Identité RevenueCat

Le serveur lie un webhook RevenueCat à un install si **l'un** de ces identifiants du payload
(`app_user_id`, `original_app_user_id`, `aliases[]`, attribut abonné `stamina_device_user_id`)
est égal au `device_user_id` **ou** au `customer_user_id` de l'install. `linkRevenueCat(Purchases)`
s'occupe de tout, selon l'état de l'app :

| Situation de l'app | Ce que fait `linkRevenueCat` | `method` |
|---|---|---|
| RevenueCat anonyme (`$RCAnonymousID`) | `Purchases.logIn(deviceUserId)` → RC crée un alias, achats conservés | `login` |
| L'app passe déjà son UUID à RC **et** à `configure({ deviceUserId })` | Rien à changer | `same` |
| L'app identifie RC avec son propre id (UUID maison, id de compte) | Id retenu comme `customer_user_id`, RC intact | `customer` |
| Identité RC injoignable | — | `attribute` |

Dans tous les cas l'attribut abonné `stamina_device_user_id` est posé (`Purchases.setAttributes`) :
il voyage dans chaque webhook, indépendamment de l'identité RC. `{ logIn: false }` pour ne jamais
toucher à l'identité RC (l'attribut suffit au rattachement).

À rappeler après chaque `Purchases.logIn` / `logOut` de l'app (connexion, déconnexion) : RC change
alors d'abonné et l'attribut / le `customer_user_id` doivent suivre.
