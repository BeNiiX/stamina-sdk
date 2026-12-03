/**
 * Accès au module natif STAMINA (ios/StaminaNativeModule.swift, android/…/StaminaNativeModule.kt),
 * enregistré sous le nom « StaminaNative » via l'Expo Modules API et autolinké au prebuild.
 *
 * Absent (null) dans Expo Go, sur le web, ou dans un build fait avant l'ajout du module au
 * paquet : le SDK retombe alors sur les modules tiers s'ils sont présents (voir native.ts),
 * sinon sur des valeurs nulles. Il ne plante jamais.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const require: any;

export type TrackingStatus = 'authorized' | 'denied' | 'restricted' | 'not_determined' | 'unavailable';

export type NativeDeviceInfo = {
  os_version?: string;
  device_model?: string;
  device_manufacturer?: string;
  device_brand?: string;
  locale?: string;
  timezone?: string;
  app_version?: string;
  app_build?: string;
  bundle_id?: string;
  is_simulator?: boolean;
  /** détection automatique : production, testflight, debug ou simulator */
  environment?: string;
  /**
   * Réglage de build brut, non normalisé : iOS clé `StaminaEnvironment` de l'Info.plist, Android
   * meta-data `io.getstamina.environment`. Absent si le réglage n'est pas posé (ou natif < 0.7.0).
   */
  environment_build?: string | null;
};

export type NativeInstallReferrer = {
  installReferrer?: string;
  referrerClickTimestampSeconds?: number;
  installBeginTimestampSeconds?: number;
  googlePlayInstantParam?: boolean;
};

export type StaminaNativeModule = {
  nativeVersion: string;
  platform: 'ios' | 'android';
  getDeviceInfo(): NativeDeviceInfo;
  /** IDFV (iOS) / Android ID */
  getVendorId(): string | null;
  getWebViewUserAgent(): Promise<string | null>;
  getTrackingAuthorizationStatus(): TrackingStatus;
  requestTrackingAuthorization(): Promise<TrackingStatus>;
  /** IDFA (si ATT autorisé) / GAID (si suivi non limité) — jamais la valeur tout-à-zéro */
  getAdvertisingId(): Promise<{ id?: string | null; status: TrackingStatus }>;
  /** iOS : jeton AdServices (Apple Search Ads) ; Android : null */
  getAdServicesToken(): Promise<string | null>;
  /** Android : Install Referrer Play Store ; iOS : null */
  getInstallReferrer(): Promise<NativeInstallReferrer | null>;
  storageGet(key: string): string | null;
  storageSet(key: string, value: string): void;
  storageRemove(key: string): void;
};

/*
 * require() à chaîne littérale dans un try/catch : la seule forme que Metro accepte comme
 * dépendance optionnelle (cf. native.ts). expo-modules-core est présent dans toute app Expo ;
 * dans une app React Native nue il faut `npx install-expo-modules`.
 */
let resolved: StaminaNativeModule | null = null;
try {
  const core = require('expo-modules-core');
  const requireOptional = core?.requireOptionalNativeModule ?? core?.default?.requireOptionalNativeModule;
  resolved = typeof requireOptional === 'function' ? (requireOptional('StaminaNative') ?? null) : null;
} catch {
  resolved = null;
}

export const StaminaNative: StaminaNativeModule | null = resolved;
