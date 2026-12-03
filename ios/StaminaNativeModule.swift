// Module natif STAMINA — iOS (Expo Modules API).
//
// Tout ce que le SDK déléguait à des paquets tiers est ici, dans le paquet :
//   - jeton AdServices (Apple Search Ads, attribution déterministe)      ← react-native-attribution-token
//   - IDFA + prompt / statut ATT                                         ← expo-tracking-transparency
//   - IDFV                                                               ← expo-application
//   - user-agent WebView (signal n°1 du matching probabiliste)           ← react-native-device-info
//   - identifiant de modèle (iPhone15,2), locale, fuseau, version d'app  ← expo-device / expo-localization
//   - stockage clé/valeur persistant (id, file d'événements)             ← @react-native-async-storage
//
// Le JS ne dépend d'aucun de ces paquets : s'ils sont présents ils servent seulement de repli
// quand ce module n'est pas lié (Expo Go, web).

import ExpoModulesCore
import WebKit
import AdSupport
import AppTrackingTransparency
import AdServices

public class StaminaNativeModule: Module {
  /// WKWebView doit vivre jusqu'au retour de evaluateJavaScript : on les retient le temps de l'appel.
  private var pendingWebViews: [WKWebView] = []
  /// Suite dédiée : n'entre jamais en collision avec les clés de l'app hôte.
  private let store = UserDefaults(suiteName: "io.getstamina.sdk") ?? .standard

  public func definition() -> ModuleDefinition {
    Name("StaminaNative")

    Constant("nativeVersion") { StaminaNativeModule.nativeVersion }
    Constant("platform") { "ios" }

    // ── Appareil ────────────────────────────────────────────────────────────

    Function("getDeviceInfo") { () -> [String: Any] in
      let bundle = Bundle.main
      var info: [String: Any] = [
        "os_version": UIDevice.current.systemVersion,
        "device_model": StaminaNativeModule.modelIdentifier,
        "device_manufacturer": "Apple",
        "device_brand": "Apple",
        "locale": Locale.preferredLanguages.first ?? Locale.current.identifier,
        "timezone": TimeZone.current.identifier,
        "is_simulator": StaminaNativeModule.isSimulator,
        "environment": StaminaNativeModule.buildEnvironment
      ]
      if let v = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String { info["app_version"] = v }
      if let b = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String { info["app_build"] = b }
      if let id = bundle.bundleIdentifier { info["bundle_id"] = id }
      // Réglage de build (spec §13), renvoyé brut : le JS normalise et applique le garde-fou.
      // Info.plist : <key>StaminaEnvironment</key><string>$(STAMINA_ENVIRONMENT)</string>, réglage xcconfig par configuration.
      if let env = bundle.object(forInfoDictionaryKey: "StaminaEnvironment") as? String { info["environment_build"] = env }
      return info
    }

    /// IDFV — stable par éditeur, survit à la réinstallation tant qu'une app de l'éditeur reste installée.
    Function("getVendorId") { () -> String? in
      UIDevice.current.identifierForVendor?.uuidString
    }

    /// UA de la WebView système : c'est l'UA que Safari/la WebView a envoyé au clic sur le lien de tracking.
    AsyncFunction("getWebViewUserAgent") { (promise: Promise) in
      let webView = WKWebView(frame: .zero)
      self.pendingWebViews.append(webView)
      webView.evaluateJavaScript("navigator.userAgent") { result, _ in
        self.pendingWebViews.removeAll { $0 === webView }
        promise.resolve(result as? String)
      }
    }
    .runOnQueue(.main)

    // ── Identifiants publicitaires / ATT ───────────────────────────────────

    Function("getTrackingAuthorizationStatus") { () -> String in
      StaminaNativeModule.trackingStatus()
    }

    /// Affiche le prompt ATT (une seule fois par install, iOS s'en charge) et renvoie le statut final.
    AsyncFunction("requestTrackingAuthorization") { (promise: Promise) in
      // Sans NSUserTrackingUsageDescription iOS ne montre rien et répond « denied » :
      // on le signale plutôt que de laisser croire à un refus utilisateur.
      guard Bundle.main.object(forInfoDictionaryKey: "NSUserTrackingUsageDescription") != nil else {
        promise.resolve("unavailable")
        return
      }
      ATTrackingManager.requestTrackingAuthorization { _ in
        promise.resolve(StaminaNativeModule.trackingStatus())
      }
    }
    .runOnQueue(.main)

    /// IDFA — uniquement si l'utilisateur a autorisé le suivi (sinon iOS renvoie 0000… : on renvoie nil).
    AsyncFunction("getAdvertisingId") { () -> [String: Any] in
      let status = StaminaNativeModule.trackingStatus()
      let raw = ASIdentifierManager.shared().advertisingIdentifier.uuidString
      let isZero = raw.replacingOccurrences(of: "[0-]", with: "", options: .regularExpression).isEmpty
      var out: [String: Any] = ["status": status]
      if status == "authorized" && !isZero { out["id"] = raw }
      return out
    }

    // ── Apple Search Ads ────────────────────────────────────────────────────

    /// Jeton AdServices : généré localement, valable 24 h, échangé par le serveur auprès d'Apple.
    /// nil sur simulateur ou si le framework refuse (pas d'attribution possible).
    AsyncFunction("getAdServicesToken") { () -> String? in
      do {
        return try AAAttribution.attributionToken()
      } catch {
        return nil
      }
    }

    /// Android uniquement — présent pour que le JS ait la même surface sur les deux plateformes.
    AsyncFunction("getInstallReferrer") { () -> [String: Any]? in
      nil
    }

    // ── Stockage clé/valeur ─────────────────────────────────────────────────

    Function("storageGet") { (key: String) -> String? in
      self.store.string(forKey: key)
    }

    Function("storageSet") { (key: String, value: String) in
      self.store.set(value, forKey: key)
    }

    Function("storageRemove") { (key: String) in
      self.store.removeObject(forKey: key)
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  static let nativeVersion = "0.7.0"

  private static func trackingStatus() -> String {
    switch ATTrackingManager.trackingAuthorizationStatus {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "not_determined"
    @unknown default: return "not_determined"
    }
  }

  /// « iPhone15,2 » — l'identifiant matériel exact, ce que les régies et le clic web voient.
  /// Sur simulateur uname renvoie l'archi du Mac : on prend le modèle simulé.
  static let modelIdentifier: String = {
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
      return simulated
    }
    var systemInfo = utsname()
    uname(&systemInfo)
    let mirror = Mirror(reflecting: systemInfo.machine)
    return mirror.children.reduce("") { identifier, element in
      guard let value = element.value as? Int8, value != 0 else { return identifier }
      return identifier + String(UnicodeScalar(UInt8(value)))
    }
  }()

  /// Détection automatique (niveau 3 de la spec §13 ; le réglage de build `StaminaEnvironment` passe avant, côté JS).
  /// Origine du build, comme StaminaKit : un build App Store ou TestFlight n'embarque pas de profil
  /// de provisionnement, TestFlight se reconnaît à son reçu sandbox.
  static let buildEnvironment: String = {
    if StaminaNativeModule.isSimulator { return "simulator" }
    if Bundle.main.path(forResource: "embedded", ofType: "mobileprovision") != nil { return "debug" }
    if Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" { return "testflight" }
    return "production"
  }()

  static let isSimulator: Bool = {
    #if targetEnvironment(simulator)
    return true
    #else
    return false
    #endif
  }()
}
