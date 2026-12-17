import { describe, expect, it } from 'vitest';
import { generateDeviceKeyPair } from './dpop.js';
import {
  CredentialStore,
  MemoryKeyValueStore,
  STORAGE_KEYS,
  type PairedCredentials,
} from './storage.js';

describe('storage', () => {
  it('saves, loads, clears paired credentials and fails closed on corruption', async () => {
    const kv = new MemoryKeyValueStore();
    const store = new CredentialStore(kv);
    const kp = generateDeviceKeyPair();

    expect(await store.load()).toBeNull();

    const creds: PairedCredentials = {
      deviceId: 'dev_01',
      deviceName: 'iPhone',
      bearerToken: 'bearer_secret',
      widgetToken: 'widget_secret',
      hostName: 'ocgt-mbp',
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: 'https://mbp.local:8443',
      spkiFp: `sha256:${'f'.repeat(42)}A`,
      privateKeyJwk: kp.privateKeyJwk,
      pairedAt: 1730000000000,
    };

    await store.save(creds);
    expect(await store.load()).toEqual(creds);

    // Corrupted device key fails closed
    await kv.setItem(STORAGE_KEYS.DEVICE_KEY, '{"kty":"RSA"}');
    expect(await store.load()).toBeNull();

    // Missing or malformed credentials payload fails closed
    await store.save(creds);
    await kv.setItem(STORAGE_KEYS.CREDENTIALS, '{not-json');
    expect(await store.load()).toBeNull();

    await store.save(creds);
    await store.clear();
    expect(await store.load()).toBeNull();
  });
});
