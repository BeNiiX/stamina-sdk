/**
 * Signaux d'appareil et d'attribution.
 *
 * Source principale : le module natif STAMINA embarqué dans ce paquet (« StaminaNative »,
 * voir native-module.ts) — jeton AdServices, IDFA/GAID, IDFV, Install Referrer, UA WebView,
 * modèle, locale, fuseau, stockage. Le SDK ne dépend d'aucun paquet tiers.
 *
 * Replis, uniquement quand le module natif n'est pas lié (Expo Go, web, build antérieur au
 * module) et que l'app hôte a par ailleurs ces paquets :
 *   expo-device / expo-localization / expo-application / expo-tracking-transparency
 *   react-native-device-info / react-native-play-install-referrer
 *   react-native-attribution-token / @brigad/react-native-adservices
 *   @react-native-async-storage/async-storage (repli + migration, voir storage.ts)
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const require: any;

import { StaminaNative, type TrackingStatus } from './native-module';

export type { TrackingStatus } from './native-module';

/** Alias local : TypeScript ne propage pas le rétrécissement de type d'un import dans les closures. */
const Native = StaminaNative;

/**
 * ⚠️ Metro (React Native) n'accepte QUE des require() à chaîne littérale : un
 * `require(variable)` dans un paquet de node_modules est transformé en throw à
 * l'exécution (dynamicDepsInPackages = "throwAtRuntime"). Bug constaté le
 * 2026-09-11 sur la première vraie install : TOUS les modules (react-native
 * compris) étaient null → aucun signal d'appareil envoyé.
 *
 * Chaque module optionnel est donc requis avec une chaîne littérale dans son propre
 * try/catch : Expo (@expo/metro-config) active `allowOptionalDependencies`, ce qui
 * permet au bundle de passer même si le module n'est pas installé. Un require passé
 * via une fonction ou une variable fait échouer le bundle si le module manque.
 */
let RN: any = null;
try {
  RN = require('react-native');
} catch {
  RN = null;
}
export const Platform: { OS: string; Version?: string | number } = RN?.Platform ?? { OS: 'unknown' };
export const AppState: any = RN?.AppState ?? null;
export const Dimensions: any = RN?.Dimensions ?? null;
export const Appearance: any = RN?.Appearance ?? null;

// ── Replis tiers (jamais requis, jamais recommandés : le module natif fait tout) ──────────

let AsyncStorageModule: any = null;
try {
  AsyncStorageModule = require('@react-native-async-storage/async-storage');
} catch {
  AsyncStorageModule = null;
}
/** Exposé pour storage.ts : repli sans module natif + migration des données des builds < 0.6. */
export const AsyncStorage: {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
} | null = AsyncStorageModule?.default ?? AsyncStorageModule ?? null;

let ExpoDevice: any = null;
try {
  ExpoDevice = require('expo-device');
} catch {
  ExpoDevice = null;
}

let ExpoLocalization: any = null;
try {
  ExpoLocalization = require('expo-localization');
} catch {
  ExpoLocalization = null;
}

let DeviceInfoRaw: any = null;
try {
  DeviceInfoRaw = require('react-native-device-info');
} catch {
  DeviceInfoRaw = null;
}
const DeviceInfoModule: any = DeviceInfoRaw?.default ?? DeviceInfoRaw;

let PlayInstallReferrerRaw: any = null;
try {
  PlayInstallReferrerRaw = require('react-native-play-install-referrer');
} catch {
  PlayInstallReferrerRaw = null;
}
const PlayInstallReferrer: any =
  PlayInstallReferrerRaw?.PlayInstallReferrer ?? PlayInstallReferrerRaw?.default ?? PlayInstallReferrerRaw;

let TrackingTransparency: any = null;
try {
  TrackingTransparency = require('expo-tracking-transparency');
} catch {
  TrackingTransparency = null;
}

let AttributionTokenRaw: any = null;
try {
  AttributionTokenRaw = require('react-native-attribution-token');
} catch {
  AttributionTokenRaw = null;
}
let BrigadAdServicesRaw: any = null;
try {
  BrigadAdServicesRaw = require('@brigad/react-native-adservices');
} catch {
  BrigadAdServicesRaw = null;
}
const AdServicesFallback: any =
  AttributionTokenRaw?.getAttributionToken ? AttributionTokenRaw
  : AttributionTokenRaw?.default?.getAttributionToken ? AttributionTokenRaw.default
  : BrigadAdServicesRaw?.getAttributionToken ? BrigadAdServicesRaw
  : BrigadAdServicesRaw?.default?.getAttributionToken ? BrigadAdServicesRaw.default
  : null;

let ExpoApplication: any = null;
try {
  ExpoApplication = require('expo-application');
} catch {
  ExpoApplication = null;
}

/** Diagnostic (getDeviceInfo().modules) : `native` doit être true dans tout build de prod. */
export const resolvedModules = {
  native: !!Native,
  nativeVersion: Native?.nativeVersion ?? null,
  reactNative: !!RN,
  asyncStorage: !!AsyncStorage,
  expoDevice: !!ExpoDevice,
  expoLocalization: !!ExpoLocalization,
  deviceInfo: !!DeviceInfoModule,
  playInstallReferrer: !!PlayInstallReferrer,
  trackingTransparency: !!TrackingTransparency,
  expoApplication: !!ExpoApplication,
  adServices: !!Native || !!AdServicesFallback,
};

// ── Outils ────────────────────────────────────────────────────────────────────

/** Chaque signal est lu dans son propre garde-fou : un module natif qui lève ne doit jamais empêcher l'install. */
function safe<T>(read: () => T, fallback: T): T {
  try {
    const v = read();
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

/** Promesse bornée dans le temps : au-delà, on rend le repli (l'install ne doit jamais attendre un service natif). */
function withTimeout<T>(run: () => Promise<T> | T, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    Promise.resolve()
      .then(run)
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

// ── Identifiants ──────────────────────────────────────────────────────────────

/** IDFV (iOS) / Android ID — identifiant stable par éditeur, utile au dédoublonnage. */
export async function getVendorId(): Promise<string | null> {
  if (Native) return safe(() => nonEmpty(Native.getVendorId()), null);
  try {
    if (Platform.OS === 'ios' && ExpoApplication?.getIosIdForVendorAsync) {
      return nonEmpty(await ExpoApplication.getIosIdForVendorAsync());
    }
    if (Platform.OS === 'android' && ExpoApplication?.getAndroidId) {
      return nonEmpty(ExpoApplication.getAndroidId());
    }
  } catch {
    /* jamais bloquant */
  }
  return null;
}

/** Statut ATT (iOS) ; « authorized » sur Android (pas de prompt système). */
export function getTrackingStatus(): TrackingStatus {
  if (Platform.OS !== 'ios') return 'authorized';
  if (Native) return safe(() => Native.getTrackingAuthorizationStatus(), 'unavailable');
  return 'unavailable';
}

/** Prompt ATT (iOS) — iOS ne l'affiche qu'une fois ; renvoie le statut final. */
export async function requestTrackingAuthorization(): Promise<TrackingStatus> {
  if (Platform.OS !== 'ios') return 'authorized';
  if (Native) return withTimeout(() => Native.requestTrackingAuthorization(), 120_000, 'unavailable');
  if (TrackingTransparency?.requestTrackingPermissionsAsync) {
    try {
      const res = await TrackingTransparency.requestTrackingPermissionsAsync();
      return res?.status === 'granted' ? 'authorized' : res?.status === 'undetermined' ? 'not_determined' : 'denied';
    } catch {
      return 'unavailable';
    }
  }
  return 'unavailable';
}

/** Compatibilité : true si autorisé. Résout true sur Android (pas de prompt à faire). */
export async function requestTrackingPermission(): Promise<boolean> {
  if (Platform.OS !== 'ios') return true;
  return (await requestTrackingAuthorization()) === 'authorized';
}

/**
 * IDFA (iOS, seulement si ATT autorisé) / GAID (Android, seulement si le suivi n'est pas limité).
 * Jamais la valeur tout-à-zéro. null sans module natif (aucun repli tiers ne lit le GAID proprement).
 */
export async function getAdvertisingId(timeoutMs = 3000): Promise<string | null> {
  if (!Native) {
    if (Platform.OS === 'ios' && TrackingTransparency?.getAdvertisingId) {
      const id = safe(() => nonEmpty(TrackingTransparency.getAdvertisingId()), null);
      return id && !/^[0-]+$/.test(id) ? id : null;
    }
    return null;
  }
  const res = await withTimeout(() => Native.getAdvertisingId(), timeoutMs, null);
  return nonEmpty(res?.id);
}

// ── Signaux d'attribution ─────────────────────────────────────────────────────

/** WebView UA : c'est LE signal qui matche l'UA du clic web. */
async function getWebViewUserAgent(timeoutMs = 4000): Promise<string | null> {
  if (Native) {
    const ua = await withTimeout(() => Native.getWebViewUserAgent(), timeoutMs, null);
    if (ua) return ua;
  }
  try {
    if (DeviceInfoModule?.getUserAgent) return nonEmpty(await DeviceInfoModule.getUserAgent());
  } catch {
    /* jamais bloquant */
  }
  return null;
}

/** Install Referrer Play Store (Android) — transporte slug+click_id posés par le tracker. */
export async function getInstallReferrer(timeoutMs = 2500): Promise<string | null> {
  if (Platform.OS !== 'android') return null;
  if (Native) {
    const info = await withTimeout(() => Native.getInstallReferrer(), timeoutMs, null);
    return nonEmpty(info?.installReferrer);
  }
  if (!PlayInstallReferrer?.getInstallReferrerInfo) return null;
  return new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    try {
      PlayInstallReferrer.getInstallReferrerInfo((info: any, error: any) => {
        clearTimeout(timer);
        resolve(!error ? nonEmpty(info?.installReferrer) : null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * Jeton AdServices (iOS 14.3+) — Apple Search Ads. Généré localement par le
 * framework AdServices, valable 24 h ; le serveur l'échange auprès d'Apple
 * contre la campagne / le groupe / le mot-clé → attribution certaine.
 * null sur Android, simulateur, ou refus du système.
 */
export async function getAdServicesToken(timeoutMs = 3000): Promise<string | null> {
  if (Platform.OS !== 'ios') return null;
  if (Native) {
    const token = await withTimeout(() => Native.getAdServicesToken(), timeoutMs, null);
    return nonEmpty(token);
  }
  if (!AdServicesFallback?.getAttributionToken) return null;
  return withTimeout(async () => nonEmpty(await AdServicesFallback.getAttributionToken()), timeoutMs, null);
}

// ── Appareil ──────────────────────────────────────────────────────────────────

export type CollectedDeviceInfo = {
  os_version: string | null;
  device_model: string | null;
  device_manufacturer: string | null;
  screen_w: number | null;
  screen_h: number | null;
  screen_scale: number | null;
  color_scheme: string | null;
  locale: string | null;
  timezone: string | null;
  webview_user_agent: string | null;
  app_version: string | null;
  app_build: string | null;
  /** environnement résolu (spec §13) : production, testflight, debug, simulator ou un jeton libre (staging…) — seule la production compte */
  environment: string | null;
  /** statut ATT au moment de la collecte (iOS) */
  att_status: TrackingStatus;
  /** modules détectés — `native: true` attendu en prod ; sinon build sans prebuild ou Expo Go */
  modules?: typeof resolvedModules;
};

declare const __DEV__: boolean | undefined;

/** Le natif voit la signature du build ; `__DEV__` couvre Metro et Expo Go, sans module natif. */
function buildEnvironment(native: string | null): string | null {
  const dev = typeof __DEV__ !== 'undefined' && __DEV__;
  return dev && native !== 'simulator' ? 'debug' : native;
}

// ── Environnement du build (spec §13) ─────────────────────────────────────────

const ENVIRONMENT_RE = /^[a-z0-9_-]{1,32}$/;
const ENVIRONMENT_ALIASES: Record<string, string> = { prod: 'production', dev: 'debug', development: 'debug' };

export type EnvironmentInput = {
  /** Niveau 1 : `configure({ environment })`. */
  explicit?: unknown;
  /** Niveau 2 : réglage de build lu par le natif (Info.plist `StaminaEnvironment`, meta-data `io.getstamina.environment`). */
  build?: unknown;
  /** Niveau 3 : détection automatique (`production`, `testflight`, `debug`, `simulator`, ou null). */
  detected: string | null;
};

/**
 * Normalise une valeur des niveaux 1 et 2 : espaces retirés, minuscules, alias (`prod`, `dev`,
 * `development`). Renvoie null avec un `warn` pour une valeur hors format `^[a-z0-9_-]{1,32}$`.
 * Renvoie null sans avertissement pour une valeur absente (undefined / null), vide, ou une
 * variable de build non résolue (`$(…)`, `${…}`) : cas normal d'un Release qui ne règle rien.
 */
export function normalizeEnvironment(
  raw: unknown,
  origin = 'environment',
  warn: (message: string) => void = () => undefined,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    warn(`[STAMINA] ${origin} : valeur non textuelle — ignorée.`);
    return null;
  }
  const value = raw.trim().toLowerCase();
  if (!value || value.includes('$(') || value.includes('${')) return null;
  const aliased = ENVIRONMENT_ALIASES[value] ?? value;
  if (!ENVIRONMENT_RE.test(aliased)) {
    warn(`[STAMINA] ${origin} : « ${raw} » hors format (a-z, 0-9, _ et -, 32 caractères au plus) — ignorée.`);
    return null;
  }
  return aliased;
}

/**
 * Environnement du build, par priorité décroissante : explicite > réglage de build > détection.
 * Garde-fou : un `production` explicite ou de build est ignoré quand la détection dit `debug` ou
 * `simulator` (un build de développement ne peut pas se déclarer en production). Fonction pure.
 */
export function resolveEnvironment(input: EnvironmentInput, warn: (message: string) => void = () => undefined): string | null {
  const detected = input.detected ?? null;
  const devBuild = detected === 'debug' || detected === 'simulator';
  const levels: [string, unknown][] = [
    ['configure({ environment })', input.explicit],
    ['réglage de build (StaminaEnvironment / io.getstamina.environment)', input.build],
  ];
  for (const [origin, raw] of levels) {
    const value = normalizeEnvironment(raw, origin, warn);
    if (!value) continue;
    if (value === 'production' && devBuild) {
      warn(`[STAMINA] ${origin} : « production » ignoré, ce build est détecté « ${detected} ».`);
      continue;
    }
    return value;
  }
  return detected;
}

/** Niveaux 2 et 3 tels que le module natif les voit (null sans module natif, hors `__DEV__`). */
function nativeEnvironment(native: { environment?: string; environment_build?: unknown } | null): Omit<EnvironmentInput, 'explicit'> {
  return { build: native?.environment_build, detected: buildEnvironment(nonEmpty(native?.environment)) };
}

/**
 * Environnement résolu pour ce build (spec §13). `explicit` est l'option `environment` de
 * `configure()`. Synchrone : à recalculer à chaque `configure()`, jamais persisté.
 */
export function readEnvironment(explicit?: unknown, warn?: (message: string) => void): string | null {
  const native = Native ? safe(() => Native.getDeviceInfo(), null) : null;
  return resolveEnvironment({ explicit, ...nativeEnvironment(native) }, warn);
}

/** `explicitEnvironment` : l'option `environment` de `configure()`, pour que le diagnostic montre la valeur résolue. */
export async function collectDeviceInfo(explicitEnvironment?: unknown): Promise<CollectedDeviceInfo> {
  const native = Native ? safe(() => Native.getDeviceInfo(), null) : null;
  const screen = safe(() => Dimensions?.get?.('screen'), null);
  const locales = safe(() => ExpoLocalization?.getLocales?.(), null);
  const calendars = safe(() => ExpoLocalization?.getCalendars?.(), null);
  return {
    os_version:
      nonEmpty(native?.os_version) ?? safe(() => (Platform.Version != null ? String(Platform.Version) : null), null),
    device_model: nonEmpty(native?.device_model) ?? safe(() => ExpoDevice?.modelId ?? ExpoDevice?.modelName ?? null, null),
    device_manufacturer: nonEmpty(native?.device_manufacturer) ?? safe(() => ExpoDevice?.manufacturer ?? null, null),
    screen_w: screen ? Math.round(screen.width) : null,
    screen_h: screen ? Math.round(screen.height) : null,
    screen_scale: typeof screen?.scale === 'number' ? screen.scale : null,
    color_scheme: safe(() => Appearance?.getColorScheme?.() ?? null, null),
    locale: nonEmpty(native?.locale) ?? safe(() => locales?.[0]?.languageTag ?? null, null),
    timezone:
      nonEmpty(native?.timezone) ??
      safe(() => calendars?.[0]?.timeZone ?? null, null) ??
      safe(() => (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null), null) ??
      null,
    webview_user_agent: await getWebViewUserAgent(),
    app_version: nonEmpty(native?.app_version),
    app_build: nonEmpty(native?.app_build),
    environment: resolveEnvironment({ explicit: explicitEnvironment, ...nativeEnvironment(native) }),
    att_status: getTrackingStatus(),
    modules: resolvedModules,
  };
}
