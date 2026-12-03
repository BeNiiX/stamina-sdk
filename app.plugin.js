/**
 * Plugin de config Expo — STAMINA SDK.
 * Injecte au prebuild :
 *   iOS     : NSUserTrackingUsageDescription (ATT) + NSAdvertisingAttributionReportEndpoint (option)
 *   Android : INTERNET, ACCESS_NETWORK_STATE, com.google.android.gms.permission.AD_ID
 *
 *   option `environment` (chaîne) : réglage de build de la spec §13 — clé Info.plist `StaminaEnvironment`
 *   et meta-data Android `io.getstamina.environment`. Sans l'option, rien n'est écrit ni retiré.
 *
 * app.json :
 *   "plugins": [["stamina-react-native", { "trackingDescription": "…" }]]
 * app.config.js :
 *   plugins: [["stamina-react-native", { environment: process.env.APP_ENV }]]
 *
 * ⚠️ Sans ce plugin, un build EAS Android part sans AD_ID/ACCESS_NETWORK_STATE :
 * le GAID et l'état réseau sont silencieusement absents → matching dégradé.
 */
const { withAndroidManifest, withInfoPlist } = require('@expo/config-plugins');

const ANDROID_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'com.google.android.gms.permission.AD_ID',
];

function ensureAndroidPermission(androidManifest, permissionName) {
  const permissions = androidManifest.manifest['uses-permission'] ?? [];
  const alreadyDeclared = permissions.some(
    (permission) => permission.$?.['android:name'] === permissionName,
  );
  if (!alreadyDeclared) {
    permissions.push({ $: { 'android:name': permissionName } });
  }
  androidManifest.manifest['uses-permission'] = permissions;
}

const ENVIRONMENT_META_DATA = 'io.getstamina.environment';

/** Pose (ou remplace) une meta-data dans <application> du manifeste principal. */
function setApplicationMetaData(androidManifest, name, value) {
  const application = androidManifest.manifest.application?.[0];
  if (!application) return;
  const metaData = (application['meta-data'] ?? []).filter((item) => item.$?.['android:name'] !== name);
  metaData.push({ $: { 'android:name': name, 'android:value': value } });
  application['meta-data'] = metaData;
}

const withStamina = (config, props) => {
  // Valeur brute : le SDK la normalise et applique le garde-fou à l'exécution (une valeur hors format y est ignorée).
  const environment = typeof props?.environment === 'string' && props.environment.trim() ? props.environment.trim() : null;

  const description =
    props?.trackingDescription ??
    'This identifier will be used to deliver personalized ads to you.';

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.NSUserTrackingUsageDescription = description;
    if (props?.advertisingAttributionEndpoint) {
      cfg.modResults.NSAdvertisingAttributionReportEndpoint = props.advertisingAttributionEndpoint;
    }
    if (environment) cfg.modResults.StaminaEnvironment = environment;
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    for (const permission of ANDROID_PERMISSIONS) {
      ensureAndroidPermission(cfg.modResults, permission);
    }
    if (environment) setApplicationMetaData(cfg.modResults, ENVIRONMENT_META_DATA, environment);
    return cfg;
  });

  return config;
};

module.exports = withStamina;
