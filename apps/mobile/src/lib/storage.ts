/**
 * Secure token and device-key storage wrapper using `expo-secure-store`
 * (Keychain / Keystore `WHEN_UNLOCKED_THIS_DEVICE_ONLY`) with an in-memory
 * fallback for development or non-native environments.
 */

import type { DevicePrivateKeyJwk } from './dpop.js';

export interface PairedCredentials {
  deviceId: string;
  deviceName: string;
  bearerToken: string;
  widgetToken: string;
  hostName: string;
  tsUrl: string;
  lanUrl?: string;
  spkiFp: string;
  privateKeyJwk: DevicePrivateKeyJwk;
  pairedAt: number;
}

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

export const STORAGE_KEYS = {
  CREDENTIALS: 'hextrail.credentials.v1',
  DEVICE_KEY: 'hextrail.device_private_key.v1',
} as const;

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, string>();

  async getItem(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }

  async deleteItem(key: string): Promise<void> {
    this.map.delete(key);
  }
}

interface ExpoSecureStoreModule {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: number;
  isAvailableAsync(): Promise<boolean>;
  getItemAsync(key: string, options?: { keychainAccessible?: number }): Promise<string | null>;
  setItemAsync(
    key: string,
    value: string,
    options?: { keychainAccessible?: number },
  ): Promise<void>;
  deleteItemAsync(key: string, options?: { keychainAccessible?: number }): Promise<void>;
}

/**
 * Creates a `KeyValueStore` backed by `expo-secure-store` when available,
 * transparently falling back to an in-memory store in dev/test environments.
 */
export function createSecureKeyValueStore(
  fallback: KeyValueStore = new MemoryKeyValueStore(),
): KeyValueStore {
  let resolvedStore: Promise<KeyValueStore> | null = null;

  const getStore = (): Promise<KeyValueStore> => {
    if (!resolvedStore) {
      resolvedStore = (async (): Promise<KeyValueStore> => {
        try {
          const mod = (await import('expo-secure-store')) as unknown as ExpoSecureStoreModule;
          if (typeof mod.isAvailableAsync === 'function' && (await mod.isAvailableAsync())) {
            const opts = { keychainAccessible: mod.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
            return {
              getItem: (key) => mod.getItemAsync(key, opts),
              setItem: (key, value) => mod.setItemAsync(key, value, opts),
              deleteItem: (key) => mod.deleteItemAsync(key, opts),
            };
          }
        } catch {
          // Fall back to in-memory store when expo-secure-store is unavailable
        }
        return fallback;
      })();
    }
    return resolvedStore;
  };

  return {
    async getItem(key) {
      return (await getStore()).getItem(key);
    },
    async setItem(key, value) {
      return (await getStore()).setItem(key, value);
    },
    async deleteItem(key) {
      return (await getStore()).deleteItem(key);
    },
  };
}

function isValidPrivateKeyJwk(value: unknown): value is DevicePrivateKeyJwk {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.kty === 'OKP' &&
    v.crv === 'Ed25519' &&
    typeof v.x === 'string' &&
    v.x.length === 43 &&
    /^[A-Za-z0-9_-]+$/.test(v.x) &&
    typeof v.d === 'string' &&
    v.d.length === 43 &&
    /^[A-Za-z0-9_-]+$/.test(v.d)
  );
}

/**
 * High-level store for paired daemon credentials and the device Ed25519 private key.
 * Fails closed (returns `null`) if stored entries are missing or corrupted.
 */
export class CredentialStore {
  private readonly store: KeyValueStore;

  constructor(store: KeyValueStore = createSecureKeyValueStore()) {
    this.store = store;
  }

  async save(credentials: PairedCredentials): Promise<void> {
    const { privateKeyJwk, ...rest } = credentials;
    await Promise.all([
      this.store.setItem(STORAGE_KEYS.CREDENTIALS, JSON.stringify(rest)),
      this.store.setItem(STORAGE_KEYS.DEVICE_KEY, JSON.stringify(privateKeyJwk)),
    ]);
  }

  async load(): Promise<PairedCredentials | null> {
    const [rawCreds, rawKey] = await Promise.all([
      this.store.getItem(STORAGE_KEYS.CREDENTIALS),
      this.store.getItem(STORAGE_KEYS.DEVICE_KEY),
    ]);
    if (!rawCreds || !rawKey) {
      return null;
    }

    try {
      const creds = JSON.parse(rawCreds) as Record<string, unknown>;
      const key = JSON.parse(rawKey) as unknown;
      if (
        !isValidPrivateKeyJwk(key) ||
        typeof creds.deviceId !== 'string' ||
        typeof creds.deviceName !== 'string' ||
        typeof creds.bearerToken !== 'string' ||
        typeof creds.widgetToken !== 'string' ||
        typeof creds.hostName !== 'string' ||
        typeof creds.tsUrl !== 'string' ||
        typeof creds.spkiFp !== 'string' ||
        typeof creds.pairedAt !== 'number'
      ) {
        return null;
      }

      return {
        deviceId: creds.deviceId,
        deviceName: creds.deviceName,
        bearerToken: creds.bearerToken,
        widgetToken: creds.widgetToken,
        hostName: creds.hostName,
        tsUrl: creds.tsUrl,
        ...(typeof creds.lanUrl === 'string' ? { lanUrl: creds.lanUrl } : {}),
        spkiFp: creds.spkiFp,
        privateKeyJwk: key,
        pairedAt: creds.pairedAt,
      };
    } catch {
      return null;
    }
  }

  async clear(): Promise<void> {
    await Promise.all([
      this.store.deleteItem(STORAGE_KEYS.CREDENTIALS),
      this.store.deleteItem(STORAGE_KEYS.DEVICE_KEY),
    ]);
  }
}
