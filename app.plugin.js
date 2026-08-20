/**
 * Plugin de config Expo — STAMINA SDK.
 * Injecte au prebuild :
 *   iOS     : NSUserTrackingUsageDescription (ATT) + NSAdvertisingAttributionReportEndpoint (option)
 *   Android : INTERNET, ACCESS_NETWORK_STATE, com.google.android.gms.permission.AD_ID
 *
 * app.json :
 *   "plugins": [["stamina-react-native", { "trackingDescription": "…" }]]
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

const withStamina = (config, props) => {
  const description =
    props?.trackingDescription ??
    'This identifier will be used to deliver personalized ads to you.';

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.NSUserTrackingUsageDescription = description;
    if (props?.advertisingAttributionEndpoint) {
      cfg.modResults.NSAdvertisingAttributionReportEndpoint = props.advertisingAttributionEndpoint;
    }
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    for (const permission of ANDROID_PERMISSIONS) {
      ensureAndroidPermission(cfg.modResults, permission);
    }
    return cfg;
  });

  return config;
};

module.exports = withStamina;
