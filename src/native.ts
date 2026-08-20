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
 *   expo-tracking-transparency                 → prompt ATT (iOS)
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
  removeItem(k: string): Promise<void>;
} | null = (() => {
  const m = tryRequire('@react-native-async-storage/async-storage');
  return m?.default ?? m ?? null;
})();

const RN: any = tryRequire('react-native');
export const Platform: { OS: string; Version?: string | number } = RN?.Platform ?? { OS: 'unknown' };
export const AppState: any = RN?.AppState ?? null;
export const Dimensions: any = RN?.Dimensions ?? null;
export const Appearance: any = RN?.Appearance ?? null;

const ExpoDevice: any = tryRequire('expo-device');
const ExpoLocalization: any = tryRequire('expo-localization');
const DeviceInfoModule: any = tryRequire('react-native-device-info');
const PlayInstallReferrer: any = tryRequire('react-native-play-install-referrer');
const TrackingTransparency: any = tryRequire('expo-tracking-transparency');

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

export async function collectDeviceInfo(): Promise<CollectedDeviceInfo> {
  const screen = Dimensions?.get?.('screen');
  const locales = ExpoLocalization?.getLocales?.();
  const calendars = ExpoLocalization?.getCalendars?.();
  return {
    os_version: Platform.Version != null ? String(Platform.Version) : null,
    device_model: ExpoDevice?.modelId ?? ExpoDevice?.modelName ?? null,
    device_manufacturer: ExpoDevice?.manufacturer ?? null,
    screen_w: screen ? Math.round(screen.width) : null,
    screen_h: screen ? Math.round(screen.height) : null,
    screen_scale: typeof screen?.scale === 'number' ? screen.scale : null,
    color_scheme: Appearance?.getColorScheme?.() ?? null,
    locale: locales?.[0]?.languageTag ?? null,
    timezone:
      calendars?.[0]?.timeZone ??
      (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : null) ??
      null,
    webview_user_agent: await getWebViewUserAgent(),
  };
}
