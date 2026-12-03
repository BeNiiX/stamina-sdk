// Module natif STAMINA — Android (Expo Modules API).
//
// Même surface que le module iOS (voir ios/StaminaNativeModule.swift) :
//   - Install Referrer Play Store (attribution déterministe Android)   ← react-native-play-install-referrer
//   - GAID + respect de « Limit Ad Tracking »                          ← (jamais collecté avant : l'app devait le passer)
//   - Android ID (identifiant de vendeur)                              ← expo-application
//   - user-agent WebView (signal n°1 du matching probabiliste)         ← react-native-device-info
//   - modèle, fabricant, locale, fuseau, version d'app                 ← expo-device / expo-localization
//   - stockage clé/valeur persistant (id, file d'événements)           ← @react-native-async-storage
package io.getstamina.sdk

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.webkit.WebSettings
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.google.android.gms.ads.identifier.AdvertisingIdClient
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import java.util.TimeZone

class StaminaNativeModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Fichier de préférences dédié : n'entre jamais en collision avec les clés de l'app hôte. */
  private val store by lazy { context.getSharedPreferences("io.getstamina.sdk", Context.MODE_PRIVATE) }

  override fun definition() = ModuleDefinition {
    Name("StaminaNative")

    Constant("nativeVersion") { NATIVE_VERSION }
    Constant("platform") { "android" }

    // ── Appareil ────────────────────────────────────────────────────────────

    Function("getDeviceInfo") {
      val packageInfo = try {
        context.packageManager.getPackageInfo(context.packageName, 0)
      } catch (e: PackageManager.NameNotFoundException) {
        null
      }
      val versionCode = packageInfo?.let {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) it.longVersionCode
        else @Suppress("DEPRECATION") it.versionCode.toLong()
      }
      mapOf(
        "os_version" to Build.VERSION.RELEASE,
        "device_model" to Build.MODEL,
        "device_manufacturer" to Build.MANUFACTURER,
        "device_brand" to Build.BRAND,
        "locale" to Locale.getDefault().toLanguageTag(),
        "timezone" to TimeZone.getDefault().id,
        "app_version" to packageInfo?.versionName,
        "app_build" to versionCode?.toString(),
        "bundle_id" to context.packageName,
        "is_simulator" to isEmulator(),
        "environment" to buildEnvironment(),
        "environment_build" to buildSettingEnvironment(),
      )
    }

    /** Android ID — stable par (appareil, clé de signature, utilisateur) ; pendant de l'IDFV iOS. */
    Function("getVendorId") {
      Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
    }

    /** UA de la WebView système, sans instancier de WebView (thread-safe). */
    AsyncFunction<String?>("getWebViewUserAgent") {
      try {
        WebSettings.getDefaultUserAgent(context)
      } catch (e: Throwable) {
        null
      }
    }

    // ── Identifiants publicitaires ─────────────────────────────────────────

    // Pas d'ATT sur Android : le consentement se joue via « Limit Ad Tracking » (voir getAdvertisingId).
    Function("getTrackingAuthorizationStatus") { "authorized" }
    AsyncFunction<String>("requestTrackingAuthorization") { "authorized" }

    /**
     * GAID — lu hors main thread (Google l'exige), nul si l'utilisateur a limité le suivi
     * ou si Play Services est absent. Nécessite la permission AD_ID (déclarée par ce module).
     */
    AsyncFunction("getAdvertisingId") {
      try {
        val info = AdvertisingIdClient.getAdvertisingIdInfo(context)
        val id = info.id
        val limited = info.isLimitAdTrackingEnabled
        val isZero = id == null || id.replace(Regex("[0-]"), "").isEmpty()
        mapOf(
          "id" to if (limited || isZero) null else id,
          "status" to if (limited) "denied" else "authorized",
        )
      } catch (e: Throwable) {
        mapOf("id" to null, "status" to "unavailable")
      }
    }

    /** iOS uniquement — présent pour que le JS ait la même surface sur les deux plateformes. */
    AsyncFunction<String?>("getAdServicesToken") { null }

    // ── Install Referrer (Play Store) ──────────────────────────────────────

    /**
     * Referrer posé par le Play Store à l'installation : il transporte le slug + click_id du lien
     * de tracking → attribution déterministe. null hors Play Store (APK, autre store) ou si le
     * service ne répond pas ; le JS pose son propre timeout.
     */
    AsyncFunction("getInstallReferrer") { promise: Promise ->
      val client = InstallReferrerClient.newBuilder(context).build()
      var settled = false
      fun settle(value: Map<String, Any?>?) {
        if (!settled) {
          settled = true
          promise.resolve(value)
        }
        try { client.endConnection() } catch (_: Throwable) {}
      }
      try {
        client.startConnection(object : InstallReferrerStateListener {
          override fun onInstallReferrerSetupFinished(responseCode: Int) {
            if (responseCode != InstallReferrerClient.InstallReferrerResponse.OK) {
              settle(null)
              return
            }
            try {
              val details = client.installReferrer
              settle(
                mapOf(
                  "installReferrer" to details.installReferrer,
                  "referrerClickTimestampSeconds" to details.referrerClickTimestampSeconds.toDouble(),
                  "installBeginTimestampSeconds" to details.installBeginTimestampSeconds.toDouble(),
                  "googlePlayInstantParam" to details.googlePlayInstantParam,
                )
              )
            } catch (e: Throwable) {
              settle(null)
            }
          }

          override fun onInstallReferrerServiceDisconnected() {
            settle(null)
          }
        })
      } catch (e: Throwable) {
        settle(null)
      }
    }

    // ── Stockage clé/valeur ─────────────────────────────────────────────────

    Function("storageGet") { key: String -> store.getString(key, null) }
    Function("storageSet") { key: String, value: String -> store.edit().putString(key, value).apply() }
    Function("storageRemove") { key: String -> store.edit().remove(key).apply() }
  }

  /**
   * Réglage de build (spec §13), renvoyé brut : le JS normalise et applique le garde-fou.
   * `<meta-data android:name="io.getstamina.environment" android:value="${staminaEnvironment}" />`,
   * alimentée par `manifestPlaceholders` (par buildType ou flavor). Seul moyen de sortir une piste
   * de test du Play Store des chiffres.
   */
  private fun buildSettingEnvironment(): String? = try {
    context.packageManager
      .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      .metaData
      ?.get(ENVIRONMENT_META_DATA)
      ?.toString()
  } catch (e: Throwable) {
    null
  }

  /**
   * Détection automatique (niveau 3). Les pistes de test du Play Store sont des builds release :
   * indiscernables de la production sans le réglage de build ci-dessus.
   */
  private fun buildEnvironment(): String = when {
    isEmulator() -> "simulator"
    context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 -> "debug"
    else -> "production"
  }

  private fun isEmulator(): Boolean =
    Build.FINGERPRINT.startsWith("generic") ||
      Build.FINGERPRINT.contains("emulator") ||
      Build.MODEL.contains("Emulator") ||
      Build.MODEL.contains("Android SDK built for") ||
      Build.HARDWARE.contains("goldfish") ||
      Build.HARDWARE.contains("ranchu") ||
      Build.PRODUCT.contains("sdk_gphone")

  companion object {
    const val NATIVE_VERSION = "0.7.0"
    const val ENVIRONMENT_META_DATA = "io.getstamina.environment"
  }
}
