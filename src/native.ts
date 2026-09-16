/**
 * Accès "best-effort" aux modules natifs optionnels.
 * Le SDK fonctionne sans aucun d'eux (fallbacks) ; chaque module présent
 * enrichit le fingerprint et donc la qualité du matching.
 *
 *   @react-native-async-storage/async-storage  → persistance id/queue
 *   react-native (Platform, Dimensions, AppState, Appearance)
 *   expo-device                                → modèle + fabricant
 *   expo-localization                          → locale + timezone
 *   react-native-device-info                   → WebView user-agent (signal critique)
 *   react-native-play-install-referrer         → Install Referrer (Android, déterministe)
 *   react-native-attribution-token             → jeton AdServices (iOS, Apple Search Ads, déterministe) — RECOMMANDÉ
 *   @brigad/react-native-adservices            → idem (alternative, non maintenue depuis 2022)
 *   expo-tracking-transparency                 → prompt ATT (iOS)
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const require: any;

/**
 * ⚠️ Metro (React Native) n'accepte QUE des require() à chaîne littérale : un
 * `require(variable)` dans un paquet de node_modules est transformé en throw à
 * l'exécution (dynamicDepsInPackages = "throwAtRuntime"). Bug constaté le
 * 2026-09-11 sur la première vraie install : TOUS les modules (react-native
 * compris) étaient null → aucun signal d'appareil envoyé.
 *
 * Chaque module optionnel est donc requis avec une chaîne littérale dans un
 * try/catch : Expo (@expo/metro-config) active `allowOptionalDependencies`,
 * ce qui permet au bundle de passer même si le module n'est pas installé.
 */
/*
 * Chaque require est ÉCRIT LITTÉRALEMENT dans son propre bloc try/catch : c'est
 * la seule forme que Metro reconnaît comme « dépendance optionnelle »
 * (allowOptionalDependencies, activé par @expo/metro-config). Un require passé
 * via une fonction ou une variable fait échouer le bundle si le module manque.
 */
let AsyncStorageModule: any = null;
try {
  AsyncStorageModule = require('@react-native-async-storage/async-storage');
} catch {
  AsyncStorageModule = null;
}
export const AsyncStorage: {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
} | null = AsyncStorageModule?.default ?? AsyncStorageModule ?? null;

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
const AdServicesModule: any =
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

/** Diagnostic : quels modules optionnels ont été résolus (visible via getDeviceInfo()). */
export const resolvedModules = {
  reactNative: !!RN,
  asyncStorage: !!AsyncStorage,
  expoDevice: !!ExpoDevice,
  expoLocalization: !!ExpoLocalization,
  deviceInfo: !!DeviceInfoModule,
  playInstallReferrer: !!PlayInstallReferrer,
  trackingTransparency: !!TrackingTransparency,
  expoApplication: !!ExpoApplication,
  adServices: !!AdServicesModule,
};

/** IDFV (iOS) / Android ID — identifiant stable par éditeur, utile au dédoublonnage. */
export async function getVendorId(): Promise<string | null> {
  try {
    if (Platform.OS === 'ios' && ExpoApplication?.getIosIdForVendorAsync) {
      const v = await ExpoApplication.getIosIdForVendorAsync();
      return typeof v === 'string' && v ? v : null;
    }
    if (Platform.OS === 'android' && ExpoApplication?.getAndroidId) {
      const v = ExpoApplication.getAndroidId();
      return typeof v === 'string' && v ? v : null;
    }
  } catch {
    /* jamais bloquant */
  }
  return null;
}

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
  /** modules optionnels détectés — pour diagnostiquer un signal manquant */
  modules?: typeof resolvedModules;
};

/** WebView UA — leçon AppSprint : c'est LE signal qui matche l'UA du clic web. */
async function getWebViewUserAgent(): Promise<string | null> {
  try {
    if (DeviceInfoModule?.getUserAgent) {
      const ua = await DeviceInfoModule.getUserAgent();
      return typeof ua === 'string' && ua.length > 0 ? ua : null;
    }
  } catch {
    /* jamais bloquant */
  }
  return null;
}

/** Install Referrer Play Store (Android) — transporte slug+click_id posés par le tracker. */
export async function getInstallReferrer(timeoutMs = 2500): Promise<string | null> {
  if (Platform.OS !== 'android' || !PlayInstallReferrer?.getInstallReferrerInfo) return null;
  return new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    try {
      PlayInstallReferrer.getInstallReferrerInfo((info: any, error: any) => {
        clearTimeout(timer);
        resolve(!error && typeof info?.installReferrer === 'string' ? info.installReferrer : null);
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
 * null sur Android, simulateur, module absent ou refus du système.
 */
export async function getAdServicesToken(timeoutMs = 3000): Promise<string | null> {
  if (Platform.OS !== 'ios' || !AdServicesModule?.getAttributionToken) return null;
  return new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    Promise.resolve()
      .then(() => AdServicesModule.getAttributionToken())
      .then((t: unknown) => {
        clearTimeout(timer);
        resolve(typeof t === 'string' && t.length > 0 ? t : null);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

/** Prompt ATT (iOS). Résout true sur Android / module absent (pas de prompt à faire). */
export async function requestTrackingPermission(): Promise<boolean> {
  if (Platform.OS !== 'ios' || !TrackingTransparency?.requestTrackingPermissionsAsync) return true;
  try {
    const res = await TrackingTransparency.requestTrackingPermissionsAsync();
    return res?.status === 'granted';
  } catch {
    return false;
  }
}

/** Chaque signal est lu dans son propre garde-fou : un module natif qui lève ne doit jamais empêcher l'install. */
function safe<T>(read: () => T, fallback: T): T {
  try {
    const v = read();
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export async function collectDeviceInfo(): Promise<CollectedDeviceInfo> {
  const screen = safe(() => Dimensions?.get?.('screen'), null);
  const locales = safe(() => ExpoLocalization?.getLocales?.(), null);
  const calendars = safe(() => ExpoLocalization?.getCalendars?.(), null);
  return {
    os_version: safe(() => (Platform.Version != null ? String(Platform.Version) : null), null),
    device_model: safe(() => ExpoDevice?.modelId ?? ExpoDevice?.modelName ?? null, null),
    device_manufacturer: safe(() => ExpoDevice?.manufacturer ?? null, null),
    screen_w: screen ? Math.round(screen.width) : null,
    screen_h: screen ? Math.round(screen.height) : null,
    screen_scale: typeof screen?.scale === 'number' ? screen.scale : null,
    color_scheme: safe(() => Appearance?.getColorScheme?.() ?? null, null),
    locale: safe(() => locales?.[0]?.languageTag ?? null, null),
    timezone:
      safe(() => calendars?.[0]?.timeZone ?? null, null) ??
      safe(() => (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null), null) ??
      null,
    webview_user_agent: await getWebViewUserAgent(),
    modules: resolvedModules,
  };
}
