# stamina-react-native

📱 SDK d'attribution STAMINA pour React Native / Expo.
Attribution web-to-app, sessions et revenu par source d'acquisition : [getstamina.io](https://getstamina.io).

## Installation

```bash
npm install stamina-react-native
npx expo prebuild          # (ou un build EAS) : le module natif embarqué est autolinké, rien à ajouter
```

**Zéro dépendance tierce.** Depuis 0.6.0 le paquet embarque son propre module natif (Swift + Kotlin,
Expo Modules API, autolinké via `expo-module.config.json`) qui collecte tout ce qui demandait avant
un paquet communautaire :

| Signal | iOS | Android |
|---|---|---|
| Jeton **AdServices** (Apple Search Ads → campagne, groupe, mot-clé, déterministe) | `AAAttribution.attributionToken()` | — |
| **Install Referrer** Play Store (déterministe) | — | `InstallReferrerClient` |
| **IDFA / GAID** (tout-à-zéro et « Limit Ad Tracking » ignorés) | `ASIdentifierManager` si ATT autorisé | `AdvertisingIdClient` hors main thread |
| Prompt + statut **ATT** | `ATTrackingManager` | toujours `authorized` |
| **IDFV** / Android ID | `identifierForVendor` | `ANDROID_ID` |
| **User-agent WebView** (signal n°1 du matching probabiliste) | `WKWebView` | `WebSettings.getDefaultUserAgent` |
| Modèle exact (`iPhone15,2`), fabricant, locale, fuseau, version/build de l'app | ✓ | ✓ |
| **Stockage** persistant (id, file d'événements, sessions) | `UserDefaults` suite dédiée | `SharedPreferences` dédiées |

Prérequis : app Expo (SDK ≥ 52) ou React Native nue avec `expo-modules-core` (`npx install-expo-modules`).
Un **nouveau build natif** est nécessaire après l'installation (pas d'OTA) ; dans Expo Go le module est
absent et le SDK le signale (`[STAMINA] module natif absent`).

Migration depuis < 0.6 : rien à faire. Les données écrites dans AsyncStorage (id, sessions, file) sont
reprises dans le stockage natif au premier lancement, clé par clé. Les paquets communautaires encore
présents dans l'app (`react-native-device-info`, `expo-tracking-transparency`…) ne servent plus que de repli
quand le module natif n'est pas lié ; ils peuvent être retirés s'ils ne servent qu'à STAMINA.

### Plugin Expo (recommandé)

```json
{
  "plugins": [
    ["stamina-react-native", { "trackingDescription": "Nous utilisons cet identifiant pour mesurer nos campagnes." }]
  ]
}
```

Injecte au prebuild `NSUserTrackingUsageDescription` (iOS — sans cette clé le prompt ATT ne s'affiche pas
et `requestTrackingAuthorization()` renvoie `false`). Les permissions Android (`INTERNET`,
`ACCESS_NETWORK_STATE`, `AD_ID`) sont déclarées par le manifest du module lui-même et fusionnées
automatiquement ; le plugin les garantit aussi. Option `advertisingAttributionEndpoint` pour SKAN.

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
| `requestTrackingAuthorization()` | Prompt ATT iOS (true sur Android) — facultatif : si l'app affiche déjà son prompt (ou AppsFlyer, expo-tracking-transparency…), **rien à brancher** : le SDK relit le statut au retour au premier plan et rattache l'IDFA à l'install dès qu'il est autorisé, une seule fois |
| `getTrackingStatus()` | `authorized` / `denied` / `restricted` / `not_determined` / `unavailable` |
| `syncAdvertisingId()` | Facultatif : force la relecture immédiate de l'IDFA/GAID (le SDK le fait déjà seul au retour au premier plan) |
| `flush()` | Vide la queue immédiatement |
| `clearData()` | Reset complet (kill-switch inclus) |
| `isInitialized()` / `isSdkDisabled()` | État |
| `getDeviceInfo()` | Diagnostic des signaux collectés — `modules.native` doit être `true` en prod |
| `destroy()` | Coupe timers/listeners |

### Config

| Option | Défaut | Description |
|---|---|---|
| `apiKey` | — | Clé plateforme (`stam_ios_live_…` / `stam_android_live_…`) |
| `endpoint` | liste interne | Force une adresse unique (désactive le repli). Par défaut le SDK essaie `api.getstamina.io` puis `stamina-tracker.stamina.workers.dev` ; une adresse injoignable (erreur réseau) est écartée pour la durée du process |
| `autoTrackSessions` | `true` | `session_start` (`session_id`, `session_number`) sur configure + retour au 1er plan après **≥ 30 min** d'arrière-plan ; `session_end` (`duration_s`) au passage en arrière-plan |
| `advertisingId` | auto (module natif) | IDFA/GAID si l'app le lit déjà elle-même (les valeurs tout-à-zéro sont ignorées) |
| `installReferrer` / `adservicesToken` / `webviewUserAgent` | auto (module natif) | À fournir seulement si l'app collecte déjà ces signaux elle-même |
| `customerUserId` | — | Id interne (retry auto en cas d'échec) |
| `environment` | auto | Environnement du build (`process.env.EXPO_PUBLIC_APP_ENV`…) : voir [Environnement](#environnement). Seule la `production` compte dans les chiffres |
| `googleAdsConsent` | — | `{ adUserData: 'granted' \| 'denied' \| 'unspecified' }` (DMA) |

## Environnement

Les builds de test (dev, simulateur, TestFlight, recette) ne doivent pas compter dans les chiffres : le serveur ne
compte que `production`. Le SDK résout l'environnement à chaque `configure()` et l'envoie avec l'install
(`extras.environment`), chaque lot d'événements et chaque `identify` (`environment`). Trois niveaux, par priorité :

**1. Explicite** : branche la variable d'environnement de ton app.

```ts
await Stamina.configure({
  apiKey: Platform.select({ ios: 'stam_ios_live_…', android: 'stam_android_live_…' })!,
  environment: process.env.EXPO_PUBLIC_APP_ENV, // 'production', 'staging', 'preview'… (undefined → niveaux suivants)
});
```

**2. Réglage de build natif**, sans toucher au JS. Avec Expo, l'option `environment` du plugin l'écrit au prebuild
(clé `StaminaEnvironment` de l'Info.plist et meta-data `io.getstamina.environment`) ; sans l'option, le plugin n'écrit
rien :

```js
// app.config.js
export default {
  plugins: [['stamina-react-native', { trackingDescription: '…', environment: process.env.APP_ENV }]],
};
```

Sans Expo, ou pour une valeur par configuration / flavor, pose le réglage à la main. C'est le seul moyen de sortir une piste de test du Play Store
des chiffres (rien ne la distingue de la production sur l'appareil).

```xml
<!-- iOS : Info.plist -->
<key>StaminaEnvironment</key>
<string>$(STAMINA_ENVIRONMENT)</string>
```

```
// iOS : un xcconfig par configuration
// Debug.xcconfig          STAMINA_ENVIRONMENT = debug
// Staging.xcconfig        STAMINA_ENVIRONMENT = staging
// Release.xcconfig        STAMINA_ENVIRONMENT = production
```

```xml
<!-- Android : AndroidManifest.xml, dans <application> -->
<meta-data android:name="io.getstamina.environment" android:value="${staminaEnvironment}" />
```

```groovy
// Android : app/build.gradle
android {
  buildTypes {
    debug   { manifestPlaceholders = [staminaEnvironment: "debug"] }
    release { manifestPlaceholders = [staminaEnvironment: "production"] }
  }
  productFlavors {
    internal { manifestPlaceholders = [staminaEnvironment: "internal"] } // piste de test Play Store
  }
}
```

**3. Détection automatique** (sans rien faire) : iOS `simulator`, `debug` (profil de provisionnement embarqué),
`testflight` (reçu sandbox), sinon `production` ; Android `simulator` (émulateur), `debug` (build debuggable),
sinon `production` ; `debug` sous Metro (`__DEV__`).

Règles :

- Valeur : un jeton `^[a-z0-9_-]{1,32}$`. `production`, `testflight`, `debug`, `simulator` sont canoniques ; toute
  autre valeur (`staging`, `internal`, `qa`…) est permise et compte comme un build de test.
- Normalisation des niveaux 1 et 2 : espaces retirés, minuscules ; `prod` → `production`, `dev` et `development` → `debug`.
- Une valeur hors format est ignorée avec un `warn` `[STAMINA]` ; on passe au niveau suivant. Une valeur absente,
  vide ou non résolue (`$(…)`, `${…}`) est ignorée sans `warn` (cas normal d'un Release qui ne règle rien).
- Garde-fou : `production` (explicite ou de build) est ignoré (un `warn`) quand la détection dit `debug` ou `simulator`. Un
  build de développement ne peut pas se déclarer en production (`.env` de prod utilisé en local).
- La valeur n'est pas persistée. `getDeviceInfo()` montre la valeur résolue (`environment`).
- Le niveau 2 demande un build natif fait avec cette version du paquet (un build antérieur ignore le réglage).

## Comportements de fiabilité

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
- **WebView UA** collecté par le module natif — c'est le signal qui matche l'user-agent du clic web
  (leçon clé).
- **Extras d'install** : `sdk_version`, `sdk_native`, `app_version`, `app_build`, `att_status` → on voit
  depuis le dashboard quel build tourne avec le module natif.
- **Environnement du build** : envoyé avec l'install (`extras.environment`), chaque lot d'événements et chaque
  `identify` ; le dashboard ne compte que la production. Les pistes de test du Play Store comptent comme
  production tant que le réglage de build n'est pas posé : voir [Environnement](#environnement).
- **IDFA/GAID sans branchement** : le GAID part avec l'install ; l'IDFA (jamais disponible au premier
  lancement, le prompt ATT vient après) est rattaché à l'install au retour au premier plan qui suit le
  consentement, quel que soit le code qui a affiché le prompt. Une fois, puis seulement si l'identifiant
  change. Harnais Node `scratchpad/harness/run.js` (mocks react-native + expo-modules-core + API locale) :
  iOS 1 identify après ATT, 0 renvoi ; Android 0 identify (GAID déjà dans l'install).

## Module natif — structure et règle Metro

- `expo-module.config.json` (racine) → autolinking Expo (`use_expo_modules!` / `useExpoModules()`).
- `ios/StaminaNative.podspec` + `ios/StaminaNativeModule.swift` (frameworks WebKit, AdSupport,
  AppTrackingTransparency, AdServices).
- `android/build.gradle` (`expo-module-gradle-plugin`, deps `installreferrer` + `play-services-ads-identifier`)
  + `android/src/main/java/io/getstamina/sdk/StaminaNativeModule.kt` + manifest (permissions).
- `src/native-module.ts` : `requireOptionalNativeModule('StaminaNative')` — null sans crash si absent.
- Les replis tiers (`src/native.ts`) sont chargés par un `require('nom-littéral')` dans leur propre
  `try/catch` : c'est la **seule** forme que Metro accepte comme dépendance optionnelle
  (leçon du 2026-09-11 : un `require(variable)` renvoie null pour tout, `react-native` compris).
  Ne jamais « factoriser » ces requires. `Stamina.getDeviceInfo().modules` indique ce qui a été résolu.

## Dev

```bash
npm install && npm run typecheck
npm pack                     # → stamina-react-native-x.y.z.tgz pour tester dans une app cliente
```

Vérification native : app Expo jetable (`create-expo-app --template blank-typescript@sdk-54`), installer le
`.tgz`, `npx expo prebuild`, puis `xcodebuild` (simulateur) et `./gradlew :app:compileDebugKotlin`.
Après tout changement de version : `SDK_VERSION` dans `src/index.ts`, `nativeVersion` dans le Swift et le
Kotlin, `version` dans `android/build.gradle` et `package.json`.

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
