import { describe, expect, it, vi } from 'vitest';
import { confirmApprovalDecision, type BiometricDriver } from './biometrics.js';
import { generateDeviceKeyPair } from './dpop.js';
import {
  CredentialStore,
  MemoryKeyValueStore,
  STORAGE_KEYS,
  type PairedCredentials,
} from './storage.js';

describe('storage & biometrics', () => {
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
      spkiFp: `sha256:${'f'.repeat(64)}`,
      privateKeyJwk: kp.privateKeyJwk,
      pairedAt: 1730000000000,
    };

    await store.save(creds);
    expect(await store.load()).toEqual(creds);

    // Corrupted device key fails closed
    await kv.setItem(STORAGE_KEYS.DEVICE_KEY, '{"kty":"RSA"}');
    expect(await store.load()).toBeNull();

    await store.save(creds);
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it('requires biometrics only for approving high-risk actions and fails closed otherwise', async () => {
    const authenticateAsync = vi.fn().mockResolvedValue({ success: true });
    const driver: BiometricDriver = {
      hasHardwareAsync: vi.fn().mockResolvedValue(true),
      isEnrolledAsync: vi.fn().mockResolvedValue(true),
      authenticateAsync,
    };

    // Low & medium approve -> no biometric prompt
    const low = await confirmApprovalDecision({
      riskLevel: 'low',
      tool: 'read_file',
      decision: 'approve',
      driver,
    });
    expect(low).toEqual({ allowed: true, method: 'not_required' });
    expect(authenticateAsync).not.toHaveBeenCalled();

    // High reject -> no biometric prompt
    const highReject = await confirmApprovalDecision({
      riskLevel: 'high',
      tool: 'bash',
      decision: 'reject',
      driver,
    });
    expect(highReject).toEqual({ allowed: true, method: 'not_required' });
    expect(authenticateAsync).not.toHaveBeenCalled();

    // High approve -> requires biometrics and succeeds
    const highApprove = await confirmApprovalDecision({
      riskLevel: 'high',
      tool: 'bash',
      decision: 'approve',
      driver,
    });
    expect(highApprove).toEqual({ allowed: true, method: 'biometric' });
    expect(authenticateAsync).toHaveBeenCalledTimes(1);

    // Cancelled biometrics -> fails closed
    const cancelled = await confirmApprovalDecision({
      riskLevel: 'high',
      tool: 'bash',
      decision: 'approve',
      driver: {
        hasHardwareAsync: async () => true,
        isEnrolledAsync: async () => true,
        authenticateAsync: async () => ({ success: false, error: 'user_cancel' }),
      },
    });
    expect(cancelled.allowed).toBe(false);
    expect(cancelled.method).toBe('denied');

    // Unenrolled biometrics -> fails closed
    const unenrolled = await confirmApprovalDecision({
      riskLevel: 'high',
      tool: 'bash',
      decision: 'approve',
      driver: {
        hasHardwareAsync: async () => true,
        isEnrolledAsync: async () => false,
        authenticateAsync: async () => ({ success: true }),
      },
    });
    expect(unenrolled.allowed).toBe(false);
    expect(unenrolled.method).toBe('denied');
  });
});
