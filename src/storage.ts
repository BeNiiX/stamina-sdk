/**
 * Persistance clé/valeur du SDK (id d'appareil, file d'événements, sessions, kill-switch).
 *
 *  1. Module natif STAMINA (UserDefaults suite « io.getstamina.sdk » / SharedPreferences dédiées) :
 *     synchrone, sans dépendance.
 *  2. Repli : @react-native-async-storage/async-storage s'il est dans l'app (Expo Go, web, build
 *     antérieur au module natif).
 *  3. Dernier recours : mémoire (tests) — l'identifiant ne survit pas au redémarrage.
 *
 * Migration : les builds < 0.6 écrivaient dans AsyncStorage. Au premier accès à une clé absente du
 * stockage natif, on la reprend depuis AsyncStorage puis on l'y efface (sinon clearData() la
 * ressusciterait). L'utilisateur garde donc son device_user_id, son compteur de sessions et sa file.
 */
import { AsyncStorage } from './native';
import { StaminaNative } from './native-module';

const memory = new Map<string, string>();

async function legacyGet(key: string): Promise<string | null> {
  if (!AsyncStorage) return null;
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function legacyRemove(key: string): Promise<void> {
  if (!AsyncStorage) return;
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    /* jamais bloquant */
  }
}

export async function storageGet(key: string): Promise<string | null> {
  if (StaminaNative) {
    try {
      const v = StaminaNative.storageGet(key);
      if (v != null) return v;
      // clé absente du natif : migration depuis AsyncStorage (une fois par clé)
      const legacy = await legacyGet(key);
      if (legacy != null) {
        StaminaNative.storageSet(key, legacy);
        await legacyRemove(key);
        return legacy;
      }
      return null;
    } catch {
      /* fall through */
    }
  }
  if (AsyncStorage) {
    try {
      return await AsyncStorage.getItem(key);
    } catch {
      /* fall through */
    }
  }
  return memory.get(key) ?? null;
}

export async function storageSet(key: string, value: string): Promise<void> {
  if (StaminaNative) {
    try {
      StaminaNative.storageSet(key, value);
      return;
    } catch {
      /* fall through */
    }
  }
  if (AsyncStorage) {
    try {
      await AsyncStorage.setItem(key, value);
      return;
    } catch {
      /* fall through */
    }
  }
  memory.set(key, value);
}

export async function storageRemove(key: string): Promise<void> {
  if (StaminaNative) {
    try {
      StaminaNative.storageRemove(key);
      // une valeur héritée encore dans AsyncStorage ne doit pas réapparaître au prochain get
      await legacyRemove(key);
      return;
    } catch {
      /* fall through */
    }
  }
  if (AsyncStorage) {
    try {
      await AsyncStorage.removeItem(key);
      return;
    } catch {
      /* fall through */
    }
  }
  memory.delete(key);
}

/** Vrai si l'identifiant survivra au redémarrage (natif ou AsyncStorage). */
export const storageIsPersistent = !!StaminaNative || !!AsyncStorage;
