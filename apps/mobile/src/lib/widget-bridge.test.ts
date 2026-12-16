import { describe, expect, it, vi } from 'vitest';
import { generateDeviceKeyPair } from './dpop.js';
import type { PairedCredentials } from './storage.js';
import {
  createWidgetBridge,
  validateWidgetConfigInput,
  type WidgetBridgeNative,
} from './widget-bridge.js';

const VALID_FP = `sha256:${'a1b2c3d4'.repeat(8)}`;
const SECRET_TOKEN = 'wtok_super_secret_9876543210';

function makeCredentials(overrides: Partial<PairedCredentials> = {}): PairedCredentials {
  const kp = generateDeviceKeyPair();
  return {
    deviceId: 'dev_01',
    deviceName: 'iPhone',
    bearerToken: 'bearer_secret_token',
    widgetToken: SECRET_TOKEN,
    hostName: 'ocgt-mbp',
    tsUrl: 'https://100.88.12.4:8443/',
    lanUrl: 'https://mbp.local:8443///',
    spkiFp: VALID_FP,
    privateKeyJwk: kp.privateKeyJwk,
    pairedAt: 1730000000000,
    ...overrides,
  };
}

describe('validateWidgetConfigInput', () => {
  it('accepts valid config, normalizes trailing slashes, and allows null/absent lanUrl', () => {
    const withLan = validateWidgetConfigInput({
      tsUrl: 'https://100.88.12.4:8443///',
      lanUrl: 'https://mbp.local:8443/',
      hostName: 'ocgt-mbp',
      spkiFp: VALID_FP,
      widgetToken: SECRET_TOKEN,
    });
    expect(withLan).toEqual({
      ok: true,
      value: {
        tsUrl: 'https://100.88.12.4:8443',
        lanUrl: 'https://mbp.local:8443',
        hostName: 'ocgt-mbp',
        spkiFp: VALID_FP,
        widgetToken: SECRET_TOKEN,
      },
    });

    const withoutLan = validateWidgetConfigInput({
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: undefined,
      hostName: 'h'.repeat(64),
      spkiFp: VALID_FP,
      widgetToken: SECRET_TOKEN,
    });
    expect(withoutLan).toEqual({
      ok: true,
      value: {
        tsUrl: 'https://100.88.12.4:8443',
        lanUrl: null,
        hostName: 'h'.repeat(64),
        spkiFp: VALID_FP,
        widgetToken: SECRET_TOKEN,
      },
    });
  });

  it('rejects non-https URLs, URLs with credentials, and invalid lanUrl', () => {
    const base = {
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: null,
      hostName: 'ocgt-mbp',
      spkiFp: VALID_FP,
      widgetToken: SECRET_TOKEN,
    };

    expect(validateWidgetConfigInput({ ...base, tsUrl: 'http://100.88.12.4:8443' }).ok).toBe(false);
    expect(validateWidgetConfigInput({ ...base, lanUrl: 'http://mbp.local:8443' }).ok).toBe(false);
    expect(
      validateWidgetConfigInput({ ...base, tsUrl: 'https://user:pass@100.88.12.4:8443' }).ok,
    ).toBe(false);
    expect(
      validateWidgetConfigInput({ ...base, lanUrl: 'https://user@mbp.local:8443' }).ok,
    ).toBe(false);
    expect(validateWidgetConfigInput({ ...base, tsUrl: 'not-a-url' }).ok).toBe(false);
    expect(validateWidgetConfigInput({ ...base, lanUrl: '' }).ok).toBe(false);
  });

  it('rejects malformed spkiFp, invalid hostName, and blank/whitespace widgetToken without leaking token', () => {
    const base = {
      tsUrl: 'https://100.88.12.4:8443',
      lanUrl: null,
      hostName: 'ocgt-mbp',
      spkiFp: VALID_FP,
      widgetToken: SECRET_TOKEN,
    };

    // Malformed fingerprints
    expect(validateWidgetConfigInput({ ...base, spkiFp: `sha256:${'A'.repeat(64)}` }).ok).toBe(
      false,
    );
    expect(validateWidgetConfigInput({ ...base, spkiFp: `sha256:${'a'.repeat(63)}` }).ok).toBe(
      false,
    );
    expect(validateWidgetConfigInput({ ...base, spkiFp: `sha1:${'a'.repeat(64)}` }).ok).toBe(
      false,
    );

    // Host name bounds
    expect(validateWidgetConfigInput({ ...base, hostName: '' }).ok).toBe(false);
    expect(validateWidgetConfigInput({ ...base, hostName: '   ' }).ok).toBe(false);
    expect(validateWidgetConfigInput({ ...base, hostName: 'x'.repeat(65) }).ok).toBe(false);

    // Blank / whitespace token — never leak token content in reason
    const blankRes = validateWidgetConfigInput({ ...base, widgetToken: '' });
    expect(blankRes.ok).toBe(false);

    const leakedCandidate = 'secret_tok_abc with_space';
    const wsRes = validateWidgetConfigInput({ ...base, widgetToken: leakedCandidate });
    expect(wsRes.ok).toBe(false);
    if (!wsRes.ok) {
      expect(wsRes.reason).not.toContain('secret_tok_abc');
      expect(wsRes.reason).not.toContain(leakedCandidate);
    }
  });
});

describe('createWidgetBridge', () => {
  it('calls native syncWidgetConfig with normalized args and then reloadWidgets in order', async () => {
    const callOrder: string[] = [];
    const native: WidgetBridgeNative = {
      syncWidgetConfig: vi.fn(async () => {
        callOrder.push('syncWidgetConfig');
      }),
      clearWidgetConfig: vi.fn(async () => {
        callOrder.push('clearWidgetConfig');
      }),
      reloadWidgets: vi.fn(async () => {
        callOrder.push('reloadWidgets');
      }),
    };

    const bridge = createWidgetBridge({ native });
    expect(bridge.isAvailable).toBe(true);

    const creds = makeCredentials();
    const res = await bridge.syncFromCredentials(creds);
    expect(res).toEqual({ ok: true });
    expect(native.syncWidgetConfig).toHaveBeenCalledTimes(1);
    expect(native.syncWidgetConfig).toHaveBeenCalledWith(
      'https://100.88.12.4:8443',
      'https://mbp.local:8443',
      'ocgt-mbp',
      VALID_FP,
      SECRET_TOKEN,
    );
    expect(native.reloadWidgets).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['syncWidgetConfig', 'reloadWidgets']);

    // Absent LAN URL passes null
    callOrder.length = 0;
    const credsNoLan = makeCredentials({ lanUrl: undefined, tsUrl: 'https://100.88.12.4:8443/' });
    const resNoLan = await bridge.syncFromCredentials(credsNoLan);
    expect(resNoLan).toEqual({ ok: true });
    expect(native.syncWidgetConfig).toHaveBeenLastCalledWith(
      'https://100.88.12.4:8443',
      null,
      'ocgt-mbp',
      VALID_FP,
      SECRET_TOKEN,
    );
    expect(callOrder).toEqual(['syncWidgetConfig', 'reloadWidgets']);

    // clear calls clearWidgetConfig then reloadWidgets
    callOrder.length = 0;
    await bridge.clear();
    expect(native.clearWidgetConfig).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['clearWidgetConfig', 'reloadWidgets']);

    // reload calls reloadWidgets directly
    callOrder.length = 0;
    await bridge.reload();
    expect(callOrder).toEqual(['reloadWidgets']);
  });

  it('fails closed on invalid credentials and never invokes native module', async () => {
    const native: WidgetBridgeNative = {
      syncWidgetConfig: vi.fn(async () => {}),
      clearWidgetConfig: vi.fn(async () => {}),
      reloadWidgets: vi.fn(async () => {}),
    };

    const bridge = createWidgetBridge({ native });
    const badCreds = makeCredentials({
      tsUrl: 'http://insecure.example:8443',
      widgetToken: SECRET_TOKEN,
    });

    const result = await bridge.syncFromCredentials(badCreds);
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
    expect(result.reason).not.toContain(SECRET_TOKEN);
    expect(native.syncWidgetConfig).not.toHaveBeenCalled();
    expect(native.reloadWidgets).not.toHaveBeenCalled();
  });

  it('swallows native errors safely without leaking secret widget tokens', async () => {
    const native: WidgetBridgeNative = {
      syncWidgetConfig: vi.fn(async () => {
        throw new Error(`Keychain error for token ${SECRET_TOKEN}`);
      }),
      clearWidgetConfig: vi.fn(async () => {
        throw new Error('clear failed');
      }),
      reloadWidgets: vi.fn(async () => {
        throw new Error('reload failed');
      }),
    };

    const bridge = createWidgetBridge({ native });
    const result = await bridge.syncFromCredentials(makeCredentials());
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('Native widget config sync failed');
    expect(result.reason).not.toContain(SECRET_TOKEN);
    expect(native.reloadWidgets).not.toHaveBeenCalled();

    await expect(bridge.clear()).resolves.toBeUndefined();
    await expect(bridge.reload()).resolves.toBeUndefined();
  });

  it('returns a safe no-op bridge when native module is unavailable or loader throws', async () => {
    const defaultBridge = createWidgetBridge();
    expect(defaultBridge.isAvailable).toBe(false);
    const defaultSync = await defaultBridge.syncFromCredentials(makeCredentials());
    expect(defaultSync.ok).toBe(false);
    expect(defaultSync.reason).not.toContain(SECRET_TOKEN);
    await expect(defaultBridge.clear()).resolves.toBeUndefined();
    await expect(defaultBridge.reload()).resolves.toBeUndefined();

    const nullBridge = createWidgetBridge({ native: null });
    expect(nullBridge.isAvailable).toBe(false);
    await expect(nullBridge.clear()).resolves.toBeUndefined();

    const throwingLoaderBridge = createWidgetBridge({
      loadNative: () => {
        throw new Error('Native module HextrailWidgetBridge not found');
      },
    });
    expect(throwingLoaderBridge.isAvailable).toBe(false);
    const throwSync = await throwingLoaderBridge.syncFromCredentials(makeCredentials());
    expect(throwSync.ok).toBe(false);
    await expect(throwingLoaderBridge.reload()).resolves.toBeUndefined();
  });
});
