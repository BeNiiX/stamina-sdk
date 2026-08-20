/**
 * Persistance clé/valeur : AsyncStorage si dispo, sinon mémoire (dev/tests).
 */
import { AsyncStorage } from './native';

const memory = new Map<string, string>();

export async function storageGet(key: string): Promise<string | null> {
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
