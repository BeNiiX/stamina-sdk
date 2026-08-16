/**
 * Accès "best-effort" aux modules natifs optionnels.
 * Le SDK fonctionne sans aucun d'eux (fallbacks) ; chaque module présent
 * enrichit le fingerprint et donc la qualité du matching.
 *
 *   @react-native-async-storage/async-storage  → persistance id/queue
 *   react-native (Platform, Dimensions, AppState)
 *   expo-device                                → modèle device
 *   expo-localization                          → locale + timezone
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const require: any;

function tryRequire(name: string): any | null {
  try {
    return require(name);
  } catch {
    return null;
  }
}

export const AsyncStorage: {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
} | null = (() => {
  const m = tryRequire('@react-native-async-storage/async-storage');
  return m?.default ?? m ?? null;
})();

const RN: any = tryRequire('react-native');
export const Platform: { OS: string; Version?: string | number } = RN?.Platform ?? { OS: 'unknown' };
export const AppState: any = RN?.AppState ?? null;
export const Dimensions: any = RN?.Dimensions ?? null;

const ExpoDevice: any = tryRequire('expo-device');
const ExpoLocalization: any = tryRequire('expo-localization');

export function collectDeviceInfo(): {
  os_version: string | null;
  device_model: string | null;
  screen_w: number | null;
  screen_h: number | null;
  locale: string | null;
  timezone: string | null;
} {
  const screen = Dimensions?.get?.('screen');
  const locales = ExpoLocalization?.getLocales?.();
  const calendars = ExpoLocalization?.getCalendars?.();
  return {
    os_version: Platform.Version != null ? String(Platform.Version) : null,
    device_model: ExpoDevice?.modelId ?? ExpoDevice?.modelName ?? null,
    screen_w: screen ? Math.round(screen.width) : null,
    screen_h: screen ? Math.round(screen.height) : null,
    locale: locales?.[0]?.languageTag ?? null,
    timezone:
      calendars?.[0]?.timeZone ??
      (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null) ??
      null,
  };
}
