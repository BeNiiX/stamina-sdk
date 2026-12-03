/**
 * STAMINA — SDK d'attribution pour React Native / Expo.
 *
 * Usage minimal :
 *   await Stamina.configure({ apiKey: Platform.select({ ios: 'stam_ios_live_…', android: 'stam_android_live_…' })! });
 *   await Stamina.sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' });
 *
 * ⚠️ Identité partagée RevenueCat (sinon pas de ROAS) — après Purchases.configure(),
 *    et à refaire après chaque Purchases.logIn / logOut de l'app :
 *   await Stamina.linkRevenueCat(Purchases);
 *   Couvre tous les cas : RC anonyme (logIn avec l'id STAMINA → alias), UUID maison déjà
 *   passé à RC (retenu comme customer_user_id), id de compte (idem). Dans tous les cas
 *   l'attribut abonné `stamina_device_user_id` est posé : le serveur lie le revenu via
 *   app_user_id, original_app_user_id, aliases[] ou cet attribut.
 *
 * Durcissements :
 *   - sessions : session_start (numérotée) au 1er plan après ≥ 30 min d'inactivité,
 *     session_end (durée) au passage en arrière-plan — base de la rétention
 *   - install registration avec retry/backoff, flush périodique de la queue
 *   - kill-switch sur clé rejetée (401/403) jusqu'à clearData()
 *   - drop des GAID/IDFA tout-à-zéro, WebView UA collecté comme signal critique
 */
import {
  AppState,
  collectDeviceInfo,
  getAdvertisingId,
  getInstallReferrer,
  getAdServicesToken,
  getTrackingStatus,
  getVendorId,
  Platform,
  readEnvironment,
  requestTrackingAuthorization,
  resolvedModules,
  type CollectedDeviceInfo,
  type TrackingStatus,
} from './native';
import { storageGet, storageIsPersistent, storageRemove, storageSet } from './storage';

export type { CollectedDeviceInfo, TrackingStatus } from './native';
export { normalizeEnvironment, resolveEnvironment, type EnvironmentInput } from './native';

/** À garder aligné sur package.json (envoyé dans extras.sdk_version de chaque install). */
export const SDK_VERSION = '0.7.0';

/**
 * Adresses de l'API d'ingestion, essayées dans l'ordre. Une adresse injoignable (erreur
 * réseau : DNS, TLS, timeout) est écartée pour la durée du process ; les erreurs HTTP ne
 * déclenchent pas de bascule. L'adresse workers.dev reste active pour toujours : les
 * builds déjà installés ne cassent jamais quand on change de domaine. Pour changer de
 * domaine, mettre la nouvelle adresse en 1re position ici et publier le SDK ; les apps la
 * prennent à leur prochain build, sans modification de code.
 */
const ENDPOINTS = [
  'https://api.getstamina.io', // domaine custom (zone active depuis le 2026-09-15)
  'https://stamina-tracker.stamina.workers.dev', // adresse historique : repli permanent, jamais désactivée
];

const K = {
  deviceId: '@stamina/device_user_id',
  installSent: '@stamina/install_registered',
  queue: '@stamina/event_queue',
  lastActivity: '@stamina/last_activity_ts',
  sessionId: '@stamina/session_id',
  sessionCount: '@stamina/session_count',
  sessionStartedAt: '@stamina/session_started_at',
  disabled: '@stamina/disabled',
  attribution: '@stamina/attribution',
  pendingCustomerId: '@stamina/pending_customer_id',
  pendingAdvertisingId: '@stamina/pending_advertising_id',
  advertisingIdSent: '@stamina/advertising_id_sent',
} as const;

const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 min d'arrière-plan = nouvelle session (comme Mixpanel / Amplitude)
const FLUSH_INTERVAL_MS = 20 * 1000;
const INSTALL_RETRY_DELAYS_MS = [30_000, 120_000, 600_000]; // 30s, 2min, 10min
const MAX_QUEUE = 500;
const BATCH_SIZE = 100;
const REQUEST_TIMEOUT_MS = 15_000; // une requête qui pend ne doit jamais bloquer la file
const ZERO_ID_RE = /^[0-]+$/;

/** Sous-ensemble de l'API `react-native-purchases` utilisé par linkRevenueCat(). */
export type PurchasesLike = {
  isAnonymous(): Promise<boolean>;
  getAppUserID(): Promise<string>;
  logIn(appUserID: string): Promise<unknown>;
  setAttributes(attributes: Record<string, string | null>): Promise<void>;
};

export type LinkRevenueCatResult = {
  /** Id STAMINA de l'appareil. */
  deviceUserId: string;
  /** Id sous lequel RevenueCat connaît l'abonné après l'appel (null si RC n'a pas répondu). */
  appUserId: string | null;
  /**
   *  - 'login'     : RC était anonyme → Purchases.logIn(deviceUserId), RC crée un alias
   *  - 'same'      : RC utilisait déjà l'id STAMINA (ex. configure({ deviceUserId }))
   *  - 'customer'  : RC a une identité propre à l'app → retenue comme customer_user_id
   *  - 'attribute' : identité RC inconnue → seul l'attribut abonné est posé
   */
  method: 'login' | 'same' | 'customer' | 'attribute';
  /** Attribut abonné `stamina_device_user_id` posé côté RC. */
  attributeSet: boolean;
};

export type GoogleAdsConsentStatus = 'granted' | 'denied' | 'unspecified';
export type GoogleAdsConsent = { adUserData: GoogleAdsConsentStatus };

export type StaminaConfig = {
  apiKey: string;
  /** Override de l'endpoint d'ingestion (défaut : worker de prod). */
  endpoint?: string;
  /** Forcer un id (sinon UUID généré et persisté au 1er lancement). */
  deviceUserId?: string;
  /** Android : referrer Play Store. Auto-collecté par le module natif ; à passer seulement si l'app le lit déjà. */
  installReferrer?: string;
  /** iOS : jeton AdServices (Apple Search Ads). Auto-collecté par le module natif ; à passer seulement si l'app le lit déjà. */
  adservicesToken?: string;
  /**
   * IDFA / GAID. Auto-collecté par le module natif (IDFA seulement si ATT déjà autorisé au moment de
   * l'install ; sinon envoyé après requestTrackingAuthorization()). Les valeurs tout-à-zéro sont ignorées.
   */
  advertisingId?: string;
  /** WebView UA. Auto-collecté par le module natif. */
  webviewUserAgent?: string;
  /** Ton id utilisateur interne (opaque/hashé, jamais de PII brute). */
  customerUserId?: string;
  /**
   * Sessions automatiques (défaut true) :
   *  - `session_start` sur configure + retour au 1er plan après ≥ 30 min d'arrière-plan,
   *    params `{ session_id, session_number }` (session_number = 1 à la 1re ouverture).
   *  - `session_end` au passage en arrière-plan, params `{ session_id, session_number, duration_s }`.
   *    Si l'app revient avant 30 min, la même session continue et un nouveau session_end
   *    (durée cumulée) est émis : prendre le max(duration_s) par session_id.
   */
  autoTrackSessions?: boolean;
  /**
   * Environnement du build : `production`, `testflight`, `debug`, `simulator`, ou un jeton libre
   * (`staging`, `internal`, `qa`… : minuscules, chiffres, `_` et `-`, 32 caractères au plus). Seule
   * la `production` compte dans les chiffres. C'est ici que l'app branche sa propre variable :
   *
   *   Stamina.configure({ apiKey, environment: process.env.EXPO_PUBLIC_APP_ENV });
   *
   * Priorité : cette option > réglage de build natif (Info.plist `StaminaEnvironment`, meta-data
   * Android `io.getstamina.environment`) > détection automatique. Normalisée (espaces, casse ;
   * `prod` → `production`, `dev` / `development` → `debug`). Une valeur hors format est ignorée
   * avec un avertissement ; absente, vide ou non résolue (`$(…)`, `${…}`), elle est ignorée sans
   * avertissement. `production` est ignoré (avertissement) dans un build détecté `debug` ou `simulator`.
   */
  environment?: string | null;
  /** Consent Google Ads (DMA). Transmis avec l'install. */
  googleAdsConsent?: GoogleAdsConsent;
};

export type EventParams = {
  revenue?: number;
  price?: number | string;
  currency?: string;
  [key: string]: unknown;
};

export type AttributionResult = {
  status: 'resolved' | 'pending' | 'unknown_device';
  isAttributed?: boolean;
  source?: string | null;
  label?: string | null;
  method?: 'deterministic' | 'probabilistic' | 'organic' | string | null;
  matchedAt?: string | null;
};

/** Taxonomy standard — tout le reste part en custom. */
const STANDARD_EVENTS = new Set([
  'session_start', 'session_end', 'onboarding', 'login', 'sign_up', 'register', 'purchase', 'subscribe',
  'start_trial', 'add_payment_info', 'add_to_cart', 'add_to_wishlist',
  'initiate_checkout', 'view_content', 'view_item', 'search', 'share',
  'tutorial_complete', 'achieve_level', 'level_start', 'level_complete',
  'test', 'custom',
]);

type QueuedEvent = {
  /** id local : permet de retirer de la file exactement les events envoyés, même si d'autres sont arrivés entre-temps */
  id: string;
  name: string;
  subtype: string | null;
  revenue?: number;
  currency?: string;
  params?: Record<string, unknown>;
  ts: string;
};

function uuid(): string {
  const c: Crypto | undefined = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function normalizeEventName(raw: string): string {
  return raw.toLowerCase().trim().replace(/-/g, '_');
}

/** Même règle que la base (normalize_step_name) : minuscules, espaces/tirets → _, [a-z0-9_], 40 car. */
function normalizeStepName(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 40);
}

function coerceRevenue(params?: EventParams): number | undefined {
  if (typeof params?.revenue === 'number' && Number.isFinite(params.revenue)) return params.revenue;
  const price = params?.price;
  if (typeof price === 'number' && Number.isFinite(price)) return price;
  if (typeof price === 'string' && price.trim()) {
    const n = Number(price);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

class StaminaSDK {
  private apiKey: string | null = null;
  private endpoints: string[] = [...ENDPOINTS];
  private endpointIndex = 0;
  private deviceUserId: string | null = null;
  private configured = false;
  private disabled = false;
  private flushing = false;
  private flushFailCount = 0;
  private nextFlushAllowedAt = 0;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove?: () => void } | null = null;
  private lastConfig: StaminaConfig | null = null;
  /** Environnement du build (spec §13) : recalculé à chaque configure(), jamais persisté. */
  private environment: string | null = null;
  /** Verrou de la file : toutes les lectures-écritures de la queue sont sérialisées (pas d'event perdu). */
  private queueLock: Promise<void> = Promise.resolve();
  /** Verrou des sessions : deux passages au 1er plan concurrents (double configure, hot reload) ne créent qu'une session. */
  private sessionLock: Promise<void> = Promise.resolve();

  private withSessionLock(run: () => Promise<void>): Promise<void> {
    const p = this.sessionLock.then(run, run);
    this.sessionLock = p.catch(() => undefined);
    return p;
  }

  // ── API publique ───────────────────────────────────────────────────────────

  /** À appeler le plus tôt possible. Non bloquant : l'install part en arrière-plan. */
  async configure(config: StaminaConfig): Promise<void> {
    if (!config?.apiKey || !config.apiKey.trim()) {
      // Pas de clé pour cette plateforme (ex. Android pas encore créé) : on ne
      // plante JAMAIS l'app hôte, on se désactive silencieusement.
      console.warn('[STAMINA] configure: apiKey manquante pour cette plateforme — SDK inactif.');
      return;
    }
    // configure() rappelé (hot reload, double montage) : on repart propre, sans doubler les listeners
    this.appStateSub?.remove?.();
    this.appStateSub = null;
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = null;
    this.apiKey = config.apiKey.trim();
    this.lastConfig = config;
    this.environment = readEnvironment(config.environment, (message) => console.warn(message));
    if (!resolvedModules.native && Platform.OS !== 'web') {
      // Expo Go, ou build fait sans prebuild après l'ajout du paquet : les signaux natifs
      // (AdServices, IDFA/GAID, IDFV, Install Referrer, UA WebView) manquent → attribution dégradée.
      console.warn(
        '[STAMINA] module natif absent : lance `npx expo prebuild` puis un nouveau build (EAS ou local). ' +
          'Dans Expo Go c\'est attendu.',
      );
    }
    if (!storageIsPersistent) {
      // Sans persistance, l'identifiant change à chaque lancement → un « install » par
      // ouverture d'app. C'est un défaut d'intégration, pas un comportement normal.
      console.warn('[STAMINA] aucun stockage persistant : chaque lancement sera compté comme un nouvel install.');
    }
    // override explicite = adresse unique sans repli ; sinon retour à la liste par défaut (un configure()
    // précédent avec endpoint ne doit pas déteindre sur le suivant)
    this.endpoints = config.endpoint ? [config.endpoint.replace(/\/$/, '')] : [...ENDPOINTS];
    this.endpointIndex = 0;
    this.disabled = (await storageGet(K.disabled)) === '1';

    let id = config.deviceUserId ?? (await storageGet(K.deviceId));
    if (!id) id = uuid();
    await storageSet(K.deviceId, id);
    this.deviceUserId = id;
    this.configured = true;

    // install en arrière-plan avec retry/backoff
    void this.registerInstallWithRetry(config, 0);

    // sessions auto (débouncées)
    // Le listener AppState sert aux sessions ET à la détection du consentement ATT : le dialogue
    // système fait passer l'app par inactive → active, on relit le statut à ce moment-là.
    const sessions = config.autoTrackSessions !== false;
    if (AppState?.addEventListener) {
      this.appStateSub = AppState.addEventListener('change', (state: string) => {
        if (state === 'active') {
          if (sessions) void this.onForeground();
          void this.maybeSyncAdvertisingId();
        } else if (state === 'background' && sessions) {
          void this.onBackground();
        }
      });
    }
    if (sessions) void this.onForeground();
    void this.maybeSyncAdvertisingId();

    // identité client en attente (échec précédent) → retry
    const pendingCustomer = await storageGet(K.pendingCustomerId);
    if (config.customerUserId) void this.setCustomerUserId(config.customerUserId);
    else if (pendingCustomer) void this.setCustomerUserId(pendingCustomer);

    // IDFA/GAID obtenu après l'install (ATT accordé) mais non transmis (réseau) → retry
    const pendingAdId = await storageGet(K.pendingAdvertisingId);
    if (pendingAdId) void this.sendAdvertisingId(pendingAdId);

    void this.flushQueue();
    this.ensureFlushTimer();
  }

  /** L'id anonyme à partager avec RevenueCat (Purchases.logIn). */
  async getDeviceUserId(): Promise<string> {
    if (this.deviceUserId) return this.deviceUserId;
    let id = await storageGet(K.deviceId);
    if (!id) {
      id = uuid();
      await storageSet(K.deviceId, id);
    }
    this.deviceUserId = id;
    return id;
  }

  /**
   * Envoie un event. Taxonomy standard normalisée, le reste part en custom :
   *   sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' })
   *   sendEvent('Level-Complete', null, { level: 5 })  → custom / level_complete… si non standard
   */
  async sendEvent(name: string, subtype: string | null = null, params?: EventParams): Promise<void> {
    if (this.disabled) return;
    const normalized = normalizeEventName(name);
    const isStandard = STANDARD_EVENTS.has(normalized);
    const { revenue: _r, price: _p, currency, ...rest } = params ?? {};
    const revenue = coerceRevenue(params);

    const ev: QueuedEvent = {
      id: uuid(),
      name: isStandard ? normalized : 'custom',
      subtype: normalized === 'onboarding' && subtype ? normalizeStepName(subtype) : (subtype ?? (isStandard ? null : normalized)),
      ts: new Date().toISOString(),
      ...(revenue !== undefined ? { revenue } : {}),
      ...(typeof currency === 'string' ? { currency: currency.toUpperCase() } : {}),
      ...(Object.keys(rest).length ? { params: rest } : {}),
    };
    await this.enqueue(ev);
    void this.flushQueue();
    this.ensureFlushTimer();
  }

  /**
   * Étape d'onboarding (funnel typé). Le nom de l'étape est normalisé en snake_case et doit
   * rester STABLE dans le temps ('choose_goal', 'allow_notifications'…) : c'est la clé du funnel.
   * L'ordre des étapes se déclare dans le dashboard (Réglages → Funnel d'onboarding) ;
   * `step` (index numérique, 1 = première) n'est qu'un indice de secours tant que rien n'est déclaré.
   * Étapes réservées : 'completed' (fin) et 'skipped' (abandon volontaire).
   *
   *   await Stamina.trackOnboardingStep('choose_goal', { step: 2 });
   *   await Stamina.trackOnboardingStep('completed');
   */
  async trackOnboardingStep(stepName: string, params?: EventParams & { step?: number }): Promise<void> {
    if (typeof stepName !== 'string' || !stepName.trim()) {
      console.warn('[STAMINA] trackOnboardingStep: nom d\'étape vide — ignoré.');
      return;
    }
    const name = normalizeStepName(stepName);
    if (!name) {
      console.warn(`[STAMINA] trackOnboardingStep: "${stepName}" ne contient aucun caractère valide — ignoré.`);
      return;
    }
    if (name !== stepName) {
      console.warn(`[STAMINA] trackOnboardingStep: "${stepName}" normalisé en "${name}" — utilise directement le snake_case.`);
    }
    const { step, ...rest } = params ?? {};
    const extra: EventParams = { ...rest };
    if (typeof step === 'number' && Number.isFinite(step)) extra.step = Math.round(step);
    await this.sendEvent('onboarding', name, extra);
  }

  /** Vérification de connectivité (fonctionne même SDK désactivé, pour diagnostiquer). */
  async sendTestEvent(): Promise<{ success: boolean; message: string }> {
    try {
      const res = await this.post('/v1/sdk/test', {});
      const body = (await res.json()) as { success?: boolean; message?: string };
      return { success: body.success ?? res.ok, message: body.message ?? `HTTP ${res.status}` };
    } catch (e) {
      return { success: false, message: String(e) };
    }
  }

  /** Attribution résolue de cet install (cache local, sinon fetch). */
  async getAttribution(): Promise<AttributionResult | null> {
    const cached = await storageGet(K.attribution);
    if (cached) {
      try {
        return JSON.parse(cached) as AttributionResult;
      } catch {
        /* refetch */
      }
    }
    return this.refreshAttribution();
  }

  /** Force un refetch de l'attribution côté serveur (ex. après grant ATT). */
  async refreshAttribution(): Promise<AttributionResult | null> {
    if (!this.configured) return null;
    try {
      const id = await this.getDeviceUserId();
      const res = await this.request(`/v1/sdk/attribution?device_user_id=${encodeURIComponent(id)}`, { method: 'GET' });
      if (!res.ok && res.status !== 404) return null;
      const body = (await res.json()) as AttributionResult;
      if (body.status === 'resolved') await storageSet(K.attribution, JSON.stringify(body));
      return body;
    } catch {
      return null;
    }
  }

  /** Lie ton id utilisateur interne (opaque/hashé) à l'install. Retry auto au prochain configure. */
  async setCustomerUserId(customerUserId: string): Promise<void> {
    if (!customerUserId || this.disabled) return;
    try {
      const res = await this.post('/v1/sdk/identify', this.withEnvironment({
        device_user_id: await this.getDeviceUserId(),
        customer_user_id: customerUserId,
      }));
      if (res.ok) await storageRemove(K.pendingCustomerId);
      else await storageSet(K.pendingCustomerId, customerUserId);
    } catch {
      await storageSet(K.pendingCustomerId, customerUserId);
    }
  }

  /** Rattache l'IDFA/GAID obtenu après l'install (prompt ATT accepté). Retry auto au prochain configure. */
  private async sendAdvertisingId(advertisingId: string): Promise<void> {
    if (!advertisingId || ZERO_ID_RE.test(advertisingId) || this.disabled) return;
    try {
      const res = await this.post('/v1/sdk/identify', this.withEnvironment({
        device_user_id: await this.getDeviceUserId(),
        advertising_id: advertisingId,
      }));
      if (res.ok) {
        await storageSet(K.advertisingIdSent, advertisingId);
        await storageRemove(K.pendingAdvertisingId);
      } else {
        await storageSet(K.pendingAdvertisingId, advertisingId);
      }
    } catch {
      await storageSet(K.pendingAdvertisingId, advertisingId);
    }
  }

  private adIdSyncing = false;

  /**
   * Zéro branchement côté app : quel que soit le code qui affiche le prompt ATT (l'app,
   * expo-tracking-transparency, AppsFlyer…), le SDK relit le statut au retour au premier plan
   * et, s'il est autorisé, rattache l'IDFA (iOS) / le GAID (Android) à l'install — une fois,
   * et à nouveau seulement si l'identifiant change (réinitialisation par l'utilisateur).
   * Ne fait rien tant que l'install n'est pas enregistré (l'identifiant part alors avec lui).
   */
  private async maybeSyncAdvertisingId(): Promise<string | null> {
    if (!this.configured || this.disabled || this.lastConfig?.advertisingId || this.adIdSyncing) return null;
    if (Platform.OS === 'ios' && getTrackingStatus() !== 'authorized') return null;
    this.adIdSyncing = true;
    try {
      if ((await storageGet(K.installSent)) !== '1') return null;
      const id = await getAdvertisingId();
      if (!id) return null;
      if ((await storageGet(K.advertisingIdSent)) === id) return id;
      await this.sendAdvertisingId(id);
      return id;
    } catch {
      return null;
    } finally {
      this.adIdSyncing = false;
    }
  }

  /**
   * Lie l'identité STAMINA à RevenueCat, quel que soit l'état de l'app. Ne lève jamais.
   * À appeler APRÈS Purchases.configure(), et à rappeler après chaque Purchases.logIn / logOut.
   *
   *  1. RC anonyme ($RCAnonymousID) et `logIn !== false` → Purchases.logIn(deviceUserId) :
   *     RC aliase l'anonyme vers l'id STAMINA, les achats existants sont conservés.
   *  2. RC déjà identifié par l'app (UUID maison, id de compte) → rien n'est modifié côté
   *     RC ; l'id est retenu comme customer_user_id pour que le serveur lie le revenu.
   *  3. Dans tous les cas, attribut abonné `stamina_device_user_id` = deviceUserId : il
   *     voyage dans chaque webhook, indépendamment de l'identité RC.
   */
  async linkRevenueCat(purchases: PurchasesLike, opts: { logIn?: boolean } = {}): Promise<LinkRevenueCatResult> {
    const deviceUserId = await this.getDeviceUserId();
    let method: LinkRevenueCatResult['method'] = 'attribute';
    let appUserId: string | null = null;

    try {
      const anonymous = await purchases.isAnonymous();
      if (anonymous && opts.logIn !== false) {
        await purchases.logIn(deviceUserId);
        method = 'login';
      }
      appUserId = await purchases.getAppUserID();
      if (appUserId === deviceUserId) {
        if (method !== 'login') method = 'same';
      } else if (appUserId && !anonymous) {
        method = 'customer';
        void this.setCustomerUserId(appUserId);
      }
    } catch (e) {
      console.warn('[STAMINA] linkRevenueCat: identité RevenueCat indisponible', e);
    }

    let attributeSet = false;
    try {
      await purchases.setAttributes({ stamina_device_user_id: deviceUserId });
      attributeSet = true;
    } catch (e) {
      console.warn('[STAMINA] linkRevenueCat: setAttributes a échoué', e);
    }

    return { deviceUserId, appUserId, method, attributeSet };
  }

  /**
   * Prompt ATT iOS (true sur Android). À appeler après configure(), jamais sur le tout premier écran.
   * Si l'utilisateur accepte, l'IDFA est lu et rattaché à l'install (l'install est parti avant le
   * prompt, donc sans IDFA).
   */
  async requestTrackingAuthorization(): Promise<boolean> {
    const status = await requestTrackingAuthorization();
    if (status === 'authorized') void this.maybeSyncAdvertisingId();
    return status === 'authorized';
  }

  /**
   * Facultatif : force la relecture de l'IDFA/GAID tout de suite (le SDK le fait déjà seul au
   * retour au premier plan après le prompt ATT, quel que soit le code qui l'affiche). Aucun
   * prompt. Renvoie l'identifiant rattaché à l'install, sinon null.
   */
  async syncAdvertisingId(): Promise<string | null> {
    return this.maybeSyncAdvertisingId();
  }

  /** Statut ATT courant (iOS) — « authorized » sur Android. */
  getTrackingStatus(): TrackingStatus {
    return getTrackingStatus();
  }

  /** Vide la queue immédiatement. */
  async flush(): Promise<void> {
    this.flushFailCount = 0;
    this.nextFlushAllowedAt = 0;
    await this.flushQueue();
  }

  /** Reset complet (y compris kill-switch et device id). */
  async clearData(): Promise<void> {
    for (const key of Object.values(K)) await storageRemove(key);
    this.deviceUserId = null;
    this.disabled = false;
    this.flushFailCount = 0;
    this.nextFlushAllowedAt = 0;
  }

  isInitialized(): boolean {
    return this.configured;
  }

  /** true si la clé API a été rejetée (401/403) — plus rien ne part jusqu'à clearData(). */
  isSdkDisabled(): boolean {
    return this.disabled;
  }

  /** Diagnostic : signaux device collectés (selon modules présents), `environment` résolu compris. */
  async getDeviceInfo(): Promise<CollectedDeviceInfo> {
    return collectDeviceInfo(this.lastConfig?.environment);
  }

  /** Coupe timers et listeners (tests / hot reload). */
  destroy(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = null;
    this.appStateSub?.remove?.();
    this.appStateSub = null;
    this.configured = false;
  }

  // ── interne ────────────────────────────────────────────────────────────────

  /**
   * Retour au 1er plan (ou configure) : nouvelle session si aucune session ouverte
   * ou si la dernière activité remonte à ≥ 30 min. Sinon la session en cours continue.
   */
  private onForeground(): Promise<void> {
    return this.withSessionLock(() => this.startSessionIfNeeded());
  }

  private async startSessionIfNeeded(): Promise<void> {
    if (this.disabled) return;
    const now = Date.now();
    const lastActivity = Number((await storageGet(K.lastActivity)) ?? 0);
    const currentId = await storageGet(K.sessionId);
    if (currentId && now - lastActivity < SESSION_TIMEOUT_MS) {
      await storageSet(K.lastActivity, String(now));
      return;
    }
    const sessionNumber = Number((await storageGet(K.sessionCount)) ?? 0) + 1;
    const sessionId = uuid();
    await storageSet(K.sessionCount, String(sessionNumber));
    await storageSet(K.sessionId, sessionId);
    await storageSet(K.sessionStartedAt, String(now));
    await storageSet(K.lastActivity, String(now));
    await this.sendEvent('session_start', null, { session_id: sessionId, session_number: sessionNumber });
  }

  /** Passage en arrière-plan : session_end avec la durée écoulée depuis le début de session. */
  private onBackground(): Promise<void> {
    return this.withSessionLock(() => this.endSession());
  }

  private async endSession(): Promise<void> {
    if (this.disabled) return;
    const sessionId = await storageGet(K.sessionId);
    if (!sessionId) return;
    const now = Date.now();
    const startedAt = Number((await storageGet(K.sessionStartedAt)) ?? now);
    const sessionNumber = Number((await storageGet(K.sessionCount)) ?? 0);
    await storageSet(K.lastActivity, String(now));
    await this.sendEvent('session_end', null, {
      session_id: sessionId,
      session_number: sessionNumber,
      duration_s: Math.max(0, Math.round((now - startedAt) / 1000)),
    });
  }

  private async registerInstallWithRetry(config: StaminaConfig, attempt: number): Promise<void> {
    if (this.disabled) return;
    try {
      if ((await storageGet(K.installSent)) === '1') return;
      const { modules, app_version, app_build, environment: _env, att_status, ...info } = await collectDeviceInfo();
      const referrer = config.installReferrer ?? (await getInstallReferrer());
      // IDFA/GAID : fourni par l'app, sinon lu par le module natif (IDFA seulement si ATT déjà accordé)
      const adId =
        config.advertisingId && !ZERO_ID_RE.test(config.advertisingId)
          ? config.advertisingId
          : await getAdvertisingId();

      const res = await this.post('/v1/sdk/install', {
        device_user_id: await this.getDeviceUserId(),
        ...info,
        webview_user_agent: config.webviewUserAgent ?? info.webview_user_agent,
        install_referrer: referrer,
        idfv: Platform.OS === 'ios' ? await getVendorId() : null,
        adservices_token: config.adservicesToken ?? (Platform.OS === 'ios' ? await getAdServicesToken() : null),
        idfa: Platform.OS === 'ios' ? adId : null,
        gaid: Platform.OS === 'android' ? adId : null,
        customer_user_id: config.customerUserId ?? null,
        extras: {
          sdk_platform: 'react-native',
          sdk_version: SDK_VERSION,
          sdk_native: !!modules?.native,
          app_version,
          app_build,
          environment: this.environment,
          att_status,
          ...(config.googleAdsConsent ? { google_ads_consent: config.googleAdsConsent } : {}),
        },
      });
      if (res.ok) {
        await storageSet(K.installSent, '1');
        if (adId) await storageSet(K.advertisingIdSent, adId);
        else void this.maybeSyncAdvertisingId();
        return;
      }
      if (await this.handleAuthFailure(res)) return;
      throw new Error(`install HTTP ${res.status}`);
    } catch {
      const delay = INSTALL_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) {
        setTimeout(() => void this.registerInstallWithRetry(config, attempt + 1), delay);
      }
      // sinon : retenté au prochain configure() (flag installSent absent)
    }
  }

  /** Lecture tolérante : une file corrompue (JSON invalide, mauvais type) est remise à zéro, jamais une exception. */
  private async readQueue(): Promise<QueuedEvent[]> {
    const raw = await storageGet(K.queue);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('queue is not an array');
      return parsed.filter((e): e is QueuedEvent => !!e && typeof e === 'object' && typeof (e as QueuedEvent).name === 'string');
    } catch {
      console.warn('[STAMINA] file d\'événements corrompue — réinitialisée.');
      await storageRemove(K.queue);
      return [];
    }
  }

  /** Sérialise une modification de la file (lecture → transformation → écriture) derrière un verrou. */
  private withQueue(mutate: (queue: QueuedEvent[]) => QueuedEvent[]): Promise<void> {
    const run = async () => {
      const queue = await this.readQueue();
      const next = mutate(queue);
      if (next.length === 0) await storageRemove(K.queue);
      else await storageSet(K.queue, JSON.stringify(next.slice(-MAX_QUEUE)));
    };
    const p = this.queueLock.then(run, run);
    this.queueLock = p.catch(() => undefined);
    return p;
  }

  private enqueue(ev: QueuedEvent): Promise<void> {
    return this.withQueue((queue) => [...queue, ev]);
  }

  private ensureFlushTimer(): void {
    if (this.flushTimer || !this.configured) return;
    this.flushTimer = setInterval(() => {
      void (async () => {
        const empty = (await this.readQueue()).length === 0;
        if (empty) {
          if (this.flushTimer) clearInterval(this.flushTimer);
          this.flushTimer = null;
          return;
        }
        await this.flushQueue();
      })();
    }, FLUSH_INTERVAL_MS);
  }

  private async flushQueue(): Promise<void> {
    if (!this.configured || this.flushing || this.disabled) return;
    if (Date.now() < this.nextFlushAllowedAt) return; // backoff en cours
    this.flushing = true;
    try {
      const queue = await this.readQueue();
      if (queue.length === 0) return;
      const batch = queue.slice(0, BATCH_SIZE);
      const res = await this.post('/v1/sdk/events', this.withEnvironment({
        device_user_id: await this.getDeviceUserId(),
        events: batch,
      }));
      if (res.ok) {
        this.flushFailCount = 0;
        this.nextFlushAllowedAt = 0;
        const sent = new Set(batch.map((e) => e.id));
        await this.withQueue((q) => q.filter((e) => !sent.has(e.id))); // ne retire QUE les envoyés
        // il en reste (suite du lot, ou événements arrivés PENDANT l'envoi) → on enchaîne sans attendre le timer
        if ((await this.readQueue()).length > 0) {
          this.flushing = false;
          return this.flushQueue();
        }
      } else if (!(await this.handleAuthFailure(res))) {
        this.applyFlushBackoff();
      }
    } catch {
      this.applyFlushBackoff(); // offline : queue persistée
    } finally {
      this.flushing = false;
    }
  }

  private applyFlushBackoff(): void {
    this.flushFailCount += 1;
    const backoff = Math.min(30_000 * 2 ** (this.flushFailCount - 1), 300_000); // 30s → 5min max
    this.nextFlushAllowedAt = Date.now() + backoff;
  }

  /**
   * Clé rejetée par NOTRE API → kill-switch persistant.
   * Seule une réponse 401/403 JSON `{ error: … }` émise par le Worker compte : un 403 HTML
   * (challenge Cloudflare, proxy d'entreprise, portail captif) est une panne transitoire → backoff.
   */
  private async handleAuthFailure(res: Response): Promise<boolean> {
    if (res.status !== 401 && res.status !== 403) return false;
    try {
      const ct = res.headers?.get?.('content-type') ?? '';
      if (!ct.includes('application/json')) return false;
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error !== 'string') return false;
    } catch {
      return false;
    }
    this.disabled = true;
    void storageSet(K.disabled, '1');
    console.warn('[STAMINA] clé API rejetée par le serveur — SDK désactivé jusqu\'à clearData().');
    return true;
  }

  /**
   * Requête vers l'API avec repli d'adresse : on part de la dernière adresse qui a répondu ;
   * si fetch lève (réseau), on passe à la suivante et on la retient. Si toutes échouent, on
   * relance la dernière erreur (la queue réessaiera plus tard).
   */
  private async request(path: string, init: { method: string; body?: string }): Promise<Response> {
    if (!this.apiKey) throw new Error('Stamina.configure() must be called first');
    const headers = { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
    let lastError: unknown = null;
    for (let tries = 0; tries < this.endpoints.length; tries++) {
      const i = (this.endpointIndex + tries) % this.endpoints.length;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : null;
      try {
        const res = await fetch(`${this.endpoints[i]}${path}`, { ...init, headers, ...(ctrl ? { signal: ctrl.signal } : {}) });
        this.endpointIndex = i;
        return res;
      } catch (e) {
        lastError = e;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * `environment` au premier niveau du corps des lots d'événements et des identify (spec §13).
   * Omis quand il est inconnu (sans module natif, hors `__DEV__`) : le serveur ne reclasse rien.
   */
  private withEnvironment<T extends Record<string, unknown>>(body: T): T & { environment?: string } {
    return this.environment ? { ...body, environment: this.environment } : body;
  }

  private post(path: string, body: unknown): Promise<Response> {
    return this.request(path, { method: 'POST', body: JSON.stringify(body) });
  }
}

export const Stamina = new StaminaSDK();
export default Stamina;
