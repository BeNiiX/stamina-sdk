/**
 * STAMINA — SDK d'attribution pour React Native / Expo.
 *
 * Usage minimal :
 *   await Stamina.configure({ apiKey: Platform.select({ ios: 'stam_ios_live_…', android: 'stam_android_live_…' })! });
 *   await Stamina.sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' });
 *
 * ⚠️ Identité partagée RevenueCat (sinon pas de ROAS) :
 *   await Purchases.logIn(await Stamina.getDeviceUserId());
 *
 * Durcissements (leçons du changelog AppSprint) :
 *   - sessions débouncées 30 min (configure + foreground)
 *   - install registration avec retry/backoff, flush périodique de la queue
 *   - kill-switch sur clé rejetée (401/403) jusqu'à clearData()
 *   - drop des GAID/IDFA tout-à-zéro, WebView UA collecté comme signal critique
 */
import {
  AppState,
  collectDeviceInfo,
  getInstallReferrer,
  Platform,
  requestTrackingPermission,
  type CollectedDeviceInfo,
} from './native';
import { storageGet, storageRemove, storageSet } from './storage';

const DEFAULT_ENDPOINT = 'https://stamina-tracker.stamina.workers.dev'; // futur : api.stamina.app

const K = {
  deviceId: '@stamina/device_user_id',
  installSent: '@stamina/install_registered',
  queue: '@stamina/event_queue',
  lastSession: '@stamina/last_session_ts',
  disabled: '@stamina/disabled',
  attribution: '@stamina/attribution',
  pendingCustomerId: '@stamina/pending_customer_id',
} as const;

const SESSION_DEBOUNCE_MS = 30 * 60 * 1000; // 30 min, comme AppSprint
const FLUSH_INTERVAL_MS = 20 * 1000;
const INSTALL_RETRY_DELAYS_MS = [30_000, 120_000, 600_000]; // 30s, 2min, 10min
const MAX_QUEUE = 500;
const BATCH_SIZE = 100;
const ZERO_ID_RE = /^[0-]+$/;

export type GoogleAdsConsentStatus = 'granted' | 'denied' | 'unspecified';
export type GoogleAdsConsent = { adUserData: GoogleAdsConsentStatus };

export type StaminaConfig = {
  apiKey: string;
  /** Override de l'endpoint d'ingestion (défaut : worker de prod). */
  endpoint?: string;
  /** Forcer un id (sinon UUID généré et persisté au 1er lancement). */
  deviceUserId?: string;
  /** Android : referrer Play Store (auto-collecté si react-native-play-install-referrer présent). */
  installReferrer?: string;
  /** iOS : token AdServices (Apple Search Ads) si récupéré côté natif. */
  adservicesToken?: string;
  /** IDFA / GAID si l'app a la permission (ATT / AD_ID). Les valeurs tout-à-zéro sont ignorées. */
  advertisingId?: string;
  /** WebView UA (auto-collecté si react-native-device-info présent). */
  webviewUserAgent?: string;
  /** Ton id utilisateur interne (opaque/hashé, jamais de PII brute). */
  customerUserId?: string;
  /** Fire session_start sur configure + foreground, débouncé 30 min. Défaut true. */
  autoTrackSessions?: boolean;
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

/** Taxonomy standard (alignée AppSprint) — tout le reste part en custom. */
const STANDARD_EVENTS = new Set([
  'session_start', 'login', 'sign_up', 'register', 'purchase', 'subscribe',
  'start_trial', 'add_payment_info', 'add_to_cart', 'add_to_wishlist',
  'initiate_checkout', 'view_content', 'view_item', 'search', 'share',
  'tutorial_complete', 'achieve_level', 'level_start', 'level_complete',
  'test', 'custom',
]);

type QueuedEvent = {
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
  private endpoint = DEFAULT_ENDPOINT;
  private deviceUserId: string | null = null;
  private configured = false;
  private disabled = false;
  private flushing = false;
  private flushFailCount = 0;
  private nextFlushAllowedAt = 0;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove?: () => void } | null = null;
  private lastConfig: StaminaConfig | null = null;

  // ── API publique ───────────────────────────────────────────────────────────

  /** À appeler le plus tôt possible. Non bloquant : l'install part en arrière-plan. */
  async configure(config: StaminaConfig): Promise<void> {
    if (!config?.apiKey || !config.apiKey.trim()) {
      throw new Error('Stamina.configure requires a non-empty apiKey.');
    }
    this.apiKey = config.apiKey.trim();
    this.lastConfig = config;
    if (config.endpoint) this.endpoint = config.endpoint.replace(/\/$/, '');
    this.disabled = (await storageGet(K.disabled)) === '1';

    let id = config.deviceUserId ?? (await storageGet(K.deviceId));
    if (!id) id = uuid();
    await storageSet(K.deviceId, id);
    this.deviceUserId = id;
    this.configured = true;

    // install en arrière-plan avec retry/backoff
    void this.registerInstallWithRetry(config, 0);

    // sessions auto (débouncées)
    if (config.autoTrackSessions !== false) {
      if (AppState?.addEventListener) {
        this.appStateSub = AppState.addEventListener('change', (state: string) => {
          if (state === 'active') void this.trackSessionDebounced();
        });
      }
      void this.trackSessionDebounced();
    }

    // identité client en attente (échec précédent) → retry
    const pendingCustomer = await storageGet(K.pendingCustomerId);
    if (config.customerUserId) void this.setCustomerUserId(config.customerUserId);
    else if (pendingCustomer) void this.setCustomerUserId(pendingCustomer);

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
      name: isStandard ? normalized : 'custom',
      subtype: subtype ?? (isStandard ? null : normalized),
      ts: new Date().toISOString(),
      ...(revenue !== undefined ? { revenue } : {}),
      ...(typeof currency === 'string' ? { currency: currency.toUpperCase() } : {}),
      ...(Object.keys(rest).length ? { params: rest } : {}),
    };
    await this.enqueue(ev);
    void this.flushQueue();
    this.ensureFlushTimer();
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
      const res = await this.fetchWithKey(
        `${this.endpoint}/v1/sdk/attribution?device_user_id=${encodeURIComponent(id)}`,
        { method: 'GET' },
      );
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
      const res = await this.post('/v1/sdk/identify', {
        device_user_id: await this.getDeviceUserId(),
        customer_user_id: customerUserId,
      });
      if (res.ok) await storageRemove(K.pendingCustomerId);
      else await storageSet(K.pendingCustomerId, customerUserId);
    } catch {
      await storageSet(K.pendingCustomerId, customerUserId);
    }
  }

  /** Prompt ATT iOS (true sur Android / module absent). À appeler après configure(). */
  async requestTrackingAuthorization(): Promise<boolean> {
    return requestTrackingPermission();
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

  /** Diagnostic : signaux device collectés (selon modules présents). */
  async getDeviceInfo(): Promise<CollectedDeviceInfo> {
    return collectDeviceInfo();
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

  private async trackSessionDebounced(): Promise<void> {
    const last = Number((await storageGet(K.lastSession)) ?? 0);
    if (Date.now() - last < SESSION_DEBOUNCE_MS) return;
    await storageSet(K.lastSession, String(Date.now()));
    await this.sendEvent('session_start');
  }

  private async registerInstallWithRetry(config: StaminaConfig, attempt: number): Promise<void> {
    if (this.disabled) return;
    try {
      if ((await storageGet(K.installSent)) === '1') return;
      const info = await collectDeviceInfo();
      const referrer = config.installReferrer ?? (await getInstallReferrer());
      const adId =
        config.advertisingId && !ZERO_ID_RE.test(config.advertisingId)
          ? config.advertisingId
          : null;

      const res = await this.post('/v1/sdk/install', {
        device_user_id: await this.getDeviceUserId(),
        ...info,
        webview_user_agent: config.webviewUserAgent ?? info.webview_user_agent,
        install_referrer: referrer,
        adservices_token: config.adservicesToken ?? null,
        idfa: Platform.OS === 'ios' ? adId : null,
        gaid: Platform.OS === 'android' ? adId : null,
        customer_user_id: config.customerUserId ?? null,
        extras: config.googleAdsConsent ? { google_ads_consent: config.googleAdsConsent } : null,
      });
      if (res.ok) {
        await storageSet(K.installSent, '1');
        return;
      }
      if (this.handleAuthFailure(res.status)) return;
      throw new Error(`install HTTP ${res.status}`);
    } catch {
      const delay = INSTALL_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) {
        setTimeout(() => void this.registerInstallWithRetry(config, attempt + 1), delay);
      }
      // sinon : retenté au prochain configure() (flag installSent absent)
    }
  }

  private async enqueue(ev: QueuedEvent): Promise<void> {
    const raw = await storageGet(K.queue);
    const queue: QueuedEvent[] = raw ? JSON.parse(raw) : [];
    queue.push(ev);
    await storageSet(K.queue, JSON.stringify(queue.slice(-MAX_QUEUE)));
  }

  private ensureFlushTimer(): void {
    if (this.flushTimer || !this.configured) return;
    this.flushTimer = setInterval(() => {
      void (async () => {
        const raw = await storageGet(K.queue);
        const empty = !raw || raw === '[]';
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
      const raw = await storageGet(K.queue);
      const queue: QueuedEvent[] = raw ? JSON.parse(raw) : [];
      if (queue.length === 0) return;
      const batch = queue.slice(0, BATCH_SIZE);
      const res = await this.post('/v1/sdk/events', {
        device_user_id: await this.getDeviceUserId(),
        events: batch,
      });
      if (res.ok) {
        this.flushFailCount = 0;
        this.nextFlushAllowedAt = 0;
        await storageSet(K.queue, JSON.stringify(queue.slice(batch.length)));
        if (queue.length > batch.length) {
          this.flushing = false;
          return this.flushQueue();
        }
      } else if (!this.handleAuthFailure(res.status)) {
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

  /** Clé rejetée → kill-switch persistant (leçon AppSprint). */
  private handleAuthFailure(status: number): boolean {
    if (status === 401 || status === 403) {
      this.disabled = true;
      void storageSet(K.disabled, '1');
      return true;
    }
    return false;
  }

  private fetchWithKey(url: string, init: { method: string; body?: string }): Promise<Response> {
    if (!this.apiKey) throw new Error('Stamina.configure() must be called first');
    return fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
    });
  }

  private post(path: string, body: unknown): Promise<Response> {
    return this.fetchWithKey(`${this.endpoint}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }
}

export const Stamina = new StaminaSDK();
export default Stamina;
