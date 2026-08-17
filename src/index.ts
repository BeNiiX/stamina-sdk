/**
 * STAMINA — SDK d'attribution pour React Native / Expo.
 *
 * Usage (voir README) :
 *   await Stamina.configure({ apiKey: Platform.select({ ios: 'stam_ios_live_…', android: 'stam_android_live_…' })! });
 *   await Stamina.sendEvent('login');
 *   await Stamina.sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' });
 *
 * ⚠️ Identité partagée : passer le même id à RevenueCat, sinon le revenu
 *    ne peut pas être rattaché aux installs :
 *   await Purchases.logIn(await Stamina.getDeviceUserId());
 */
import { AppState, collectDeviceInfo } from './native';
import { storageGet, storageSet } from './storage';

const DEFAULT_ENDPOINT = 'https://stamina-tracker.stamina.workers.dev'; // futur : api.stamina.app
const KEY_DEVICE_ID = '@stamina/device_user_id';
const KEY_INSTALL_SENT = '@stamina/install_registered';
const KEY_QUEUE = '@stamina/event_queue';

export type StaminaConfig = {
  apiKey: string;
  /** Override de l'endpoint d'ingestion (défaut : worker de prod). */
  endpoint?: string;
  /** Forcer un id (sinon UUID généré et persisté au 1er lancement). */
  deviceUserId?: string;
  /** Android : referrer Play Store si récupéré via react-native-play-install-referrer. */
  installReferrer?: string;
  /** iOS : token AdServices (Apple Search Ads) si récupéré côté natif. */
  adservicesToken?: string;
  /** IDFA / GAID si l'app a demandé la permission (ATT / AD_ID). */
  advertisingId?: string;
};

type QueuedEvent = {
  name: string;
  subtype: string | null;
  revenue?: number;
  currency?: string;
  params?: Record<string, unknown>;
  ts: string;
};

function uuid(): string {
  // crypto.randomUUID dispo sur Hermes récents ; fallback manuel sinon
  const c: Crypto | undefined = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

class StaminaSDK {
  private apiKey: string | null = null;
  private endpoint = DEFAULT_ENDPOINT;
  private deviceUserId: string | null = null;
  private configured = false;
  private flushing = false;

  /**
   * À appeler le plus tôt possible (App.tsx / _layout.tsx).
   * Non bloquant : l'enregistrement de l'install part en arrière-plan.
   */
  async configure(config: StaminaConfig): Promise<void> {
    this.apiKey = config.apiKey;
    if (config.endpoint) this.endpoint = config.endpoint.replace(/\/$/, '');

    // identité anonyme stable (partagée avec RevenueCat via getDeviceUserId())
    let id = config.deviceUserId ?? (await storageGet(KEY_DEVICE_ID));
    if (!id) id = uuid();
    await storageSet(KEY_DEVICE_ID, id);
    this.deviceUserId = id;
    this.configured = true;

    // install registration — une seule fois, fire & forget
    void this.registerInstallOnce(config);

    // session_start à chaque retour au premier plan
    if (AppState?.addEventListener) {
      AppState.addEventListener('change', (state: string) => {
        if (state === 'active') void this.sendEvent('session_start');
      });
    }
    void this.sendEvent('session_start');
    void this.flushQueue();
  }

  /** L'id anonyme à partager avec RevenueCat (Purchases.logIn). */
  async getDeviceUserId(): Promise<string> {
    if (this.deviceUserId) return this.deviceUserId;
    let id = await storageGet(KEY_DEVICE_ID);
    if (!id) {
      id = uuid();
      await storageSet(KEY_DEVICE_ID, id);
    }
    this.deviceUserId = id;
    return id;
  }

  /**
   * Envoie un event. Signature compatible AppSprint :
   *   sendEvent('login')
   *   sendEvent('purchase', null, { revenue: 9.99, currency: 'USD' })
   *   sendEvent('custom', 'level_complete', { level: 5 })
   */
  async sendEvent(
    name: string,
    subtype: string | null = null,
    params?: Record<string, unknown>,
  ): Promise<void> {
    const { revenue, currency, ...rest } = params ?? {};
    const ev: QueuedEvent = {
      name,
      subtype,
      ts: new Date().toISOString(),
      ...(typeof revenue === 'number' ? { revenue } : {}),
      ...(typeof currency === 'string' ? { currency } : {}),
      ...(Object.keys(rest).length ? { params: rest } : {}),
    };
    await this.enqueue(ev);
    void this.flushQueue();
  }

  /** Vérification de connectivité : { success, message }. */
  async sendTestEvent(): Promise<{ success: boolean; message: string }> {
    try {
      const res = await this.post('/v1/sdk/test', {});
      const body = (await res.json()) as { success?: boolean; message?: string };
      return { success: body.success ?? res.ok, message: body.message ?? `HTTP ${res.status}` };
    } catch (e) {
      return { success: false, message: String(e) };
    }
  }

  // ── interne ────────────────────────────────────────────────────────────────

  private async registerInstallOnce(config: StaminaConfig): Promise<void> {
    try {
      if ((await storageGet(KEY_INSTALL_SENT)) === '1') return;
      const info = collectDeviceInfo();
      const res = await this.post('/v1/sdk/install', {
        device_user_id: await this.getDeviceUserId(),
        ...info,
        install_referrer: config.installReferrer ?? null,
        adservices_token: config.adservicesToken ?? null,
        idfa: config.advertisingId ?? null,
        gaid: config.advertisingId ?? null,
      });
      if (res.ok) await storageSet(KEY_INSTALL_SENT, '1');
    } catch {
      // réessayé au prochain configure()
    }
  }

  private async enqueue(ev: QueuedEvent): Promise<void> {
    const raw = await storageGet(KEY_QUEUE);
    const queue: QueuedEvent[] = raw ? JSON.parse(raw) : [];
    queue.push(ev);
    // borne la queue offline à 500 events
    await storageSet(KEY_QUEUE, JSON.stringify(queue.slice(-500)));
  }

  private async flushQueue(): Promise<void> {
    if (!this.configured || this.flushing) return;
    this.flushing = true;
    try {
      const raw = await storageGet(KEY_QUEUE);
      const queue: QueuedEvent[] = raw ? JSON.parse(raw) : [];
      if (queue.length === 0) return;
      const batch = queue.slice(0, 100);
      const res = await this.post('/v1/sdk/events', {
        device_user_id: await this.getDeviceUserId(),
        events: batch,
      });
      if (res.ok) {
        await storageSet(KEY_QUEUE, JSON.stringify(queue.slice(batch.length)));
        // vider le reste s'il y en a
        if (queue.length > batch.length) void this.flushQueue();
      }
    } catch {
      // offline : la queue persiste, retentée au prochain event/configure
    } finally {
      this.flushing = false;
    }
  }

  private post(path: string, body: unknown): Promise<Response> {
    if (!this.apiKey) throw new Error('Stamina.configure() must be called first');
    return fetch(`${this.endpoint}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }
}

export const Stamina = new StaminaSDK();
export default Stamina;
