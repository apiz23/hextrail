/**
 * Safe JS-to-native bridge adapter for mirroring paired Hextrail widget config
 * into iOS App Group / shared Keychain and Android SharedPreferences / Keystore.
 *
 * Strict validation runs before any native call (fail closed). Secret widget
 * tokens are never logged or echoed in failure reasons.
 */

import type { PairedCredentials } from './storage.js';

export const WIDGET_BRIDGE_MODULE_NAME = 'HextrailWidgetBridge';
export const MAX_WIDGET_HOST_NAME_LENGTH = 64;

const SPKI_FINGERPRINT_REGEX = /^sha256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const WHITESPACE_REGEX = /\s/;

export interface WidgetBridgeNative {
  syncWidgetConfig(
    tsUrl: string,
    lanUrl: string | null,
    hostName: string,
    spkiFp: string,
    widgetToken: string,
  ): Promise<void>;
  clearWidgetConfig(): Promise<void>;
  reloadWidgets(): Promise<void>;
}

export interface WidgetConfigInput {
  tsUrl: string;
  lanUrl?: string | null;
  hostName: string;
  spkiFp: string;
  widgetToken: string;
}

export interface ValidatedWidgetConfig {
  tsUrl: string;
  lanUrl: string | null;
  hostName: string;
  spkiFp: string;
  widgetToken: string;
}

export type WidgetConfigValidationResult =
  | { ok: true; value: ValidatedWidgetConfig }
  | { ok: false; reason: string };

export interface WidgetBridgeSyncResult {
  ok: boolean;
  reason?: string;
}

export interface WidgetBridge {
  readonly isAvailable: boolean;
  syncFromCredentials(creds: PairedCredentials): Promise<WidgetBridgeSyncResult>;
  clear(): Promise<void>;
  reload(): Promise<void>;
}

export interface CreateWidgetBridgeOptions {
  native?: WidgetBridgeNative | null;
  loadNative?: () => WidgetBridgeNative | null;
}

interface ExpoModuleLike {
  requireNativeModule?: <T = unknown>(moduleName: string) => T;
}

function normalizeAndValidateHttpsUrl(
  raw: unknown,
  field: 'tsUrl' | 'lanUrl',
): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { ok: false, reason: `Invalid ${field}: must be a non-empty https URL` };
  }
  if (raw !== raw.trim() || WHITESPACE_REGEX.test(raw)) {
    return { ok: false, reason: `Invalid ${field}: must not contain whitespace` };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: `Invalid ${field}: malformed URL` };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `Invalid ${field}: must use https:` };
  }
  if (!parsed.hostname) {
    return { ok: false, reason: `Invalid ${field}: missing hostname` };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: `Invalid ${field}: must not include credentials` };
  }

  return { ok: true, value: raw.replace(/\/+$/, '') };
}

/**
 * Validates and normalizes widget configuration inputs before crossing the
 * native bridge. Fails closed and never echoes secret token values in reasons.
 */
export function validateWidgetConfigInput(
  input: WidgetConfigInput,
): WidgetConfigValidationResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, reason: 'Invalid widget config input' };
  }

  const tsResult = normalizeAndValidateHttpsUrl(input.tsUrl, 'tsUrl');
  if (!tsResult.ok) {
    return tsResult;
  }

  let lanUrl: string | null = null;
  if (input.lanUrl !== undefined && input.lanUrl !== null) {
    const lanResult = normalizeAndValidateHttpsUrl(input.lanUrl, 'lanUrl');
    if (!lanResult.ok) {
      return lanResult;
    }
    lanUrl = lanResult.value;
  }

  if (typeof input.hostName !== 'string') {
    return { ok: false, reason: 'Invalid hostName: must be a non-empty string' };
  }
  const hostName = input.hostName.trim();
  if (hostName.length === 0 || hostName.length > MAX_WIDGET_HOST_NAME_LENGTH) {
    return {
      ok: false,
      reason: `Invalid hostName: must be 1-${MAX_WIDGET_HOST_NAME_LENGTH} characters`,
    };
  }

  if (typeof input.spkiFp !== 'string' || !SPKI_FINGERPRINT_REGEX.test(input.spkiFp)) {
    return {
      ok: false,
      reason: 'Invalid spkiFp: must match canonical sha256:<base64url>',
    };
  }

  if (
    typeof input.widgetToken !== 'string' ||
    input.widgetToken.length === 0 ||
    WHITESPACE_REGEX.test(input.widgetToken)
  ) {
    return {
      ok: false,
      reason: 'Invalid widgetToken: must be non-empty without whitespace',
    };
  }

  return {
    ok: true,
    value: {
      tsUrl: tsResult.value,
      lanUrl,
      hostName,
      spkiFp: input.spkiFp,
      widgetToken: input.widgetToken,
    },
  };
}

function isWidgetBridgeNative(value: unknown): value is WidgetBridgeNative {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.syncWidgetConfig === 'function' &&
    typeof candidate.clearWidgetConfig === 'function' &&
    typeof candidate.reloadWidgets === 'function'
  );
}

function extractNativeModule(expoMod: unknown): WidgetBridgeNative | null {
  const loader = expoMod as ExpoModuleLike | null | undefined;
  if (typeof loader?.requireNativeModule !== 'function') {
    return null;
  }
  const native = loader.requireNativeModule<unknown>(WIDGET_BRIDGE_MODULE_NAME);
  return isWidgetBridgeNative(native) ? native : null;
}

function defaultLoadNativeSync(): WidgetBridgeNative | null {
  try {
    if (typeof require === 'function') {
      return extractNativeModule(require('expo'));
    }
  } catch {
    // Native module or Expo runtime unavailable (tests/web/dev)
  }
  return null;
}

/**
 * Creates a fail-closed widget bridge wrapping the native `HextrailWidgetBridge`
 * Expo module. Falls back safely to a no-op adapter when the native module is
 * unavailable (e.g., tests, web, or non-prebuilt dev clients).
 */
export function createWidgetBridge(options?: CreateWidgetBridgeOptions): WidgetBridge {
  let native: WidgetBridgeNative | null = null;
  let canTryAsyncExpoImport = false;
  let asyncExpoImportAttempted = false;

  if (options && 'native' in options) {
    native = isWidgetBridgeNative(options.native) ? options.native : null;
  } else if (options?.loadNative) {
    try {
      const loaded = options.loadNative();
      native = isWidgetBridgeNative(loaded) ? loaded : null;
    } catch {
      native = null;
    }
  } else {
    native = defaultLoadNativeSync();
    canTryAsyncExpoImport = native === null && typeof require !== 'function';
  }

  async function resolveNative(): Promise<WidgetBridgeNative | null> {
    if (native !== null) {
      return native;
    }
    if (!canTryAsyncExpoImport || asyncExpoImportAttempted) {
      return null;
    }
    asyncExpoImportAttempted = true;
    try {
      const expoMod: unknown = await import('expo');
      native = extractNativeModule(expoMod);
    } catch {
      native = null;
    }
    return native;
  }

  return {
    get isAvailable(): boolean {
      return native !== null;
    },

    async syncFromCredentials(creds: PairedCredentials): Promise<WidgetBridgeSyncResult> {
      const validated = validateWidgetConfigInput({
        tsUrl: creds.tsUrl,
        lanUrl: creds.lanUrl ?? null,
        hostName: creds.hostName,
        spkiFp: creds.spkiFp,
        widgetToken: creds.widgetToken,
      });
      if (!validated.ok) {
        return { ok: false, reason: validated.reason };
      }

      const mod = await resolveNative();
      if (!mod) {
        return { ok: false, reason: 'Widget bridge unavailable' };
      }

      try {
        const { tsUrl, lanUrl, hostName, spkiFp, widgetToken } = validated.value;
        await mod.syncWidgetConfig(tsUrl, lanUrl, hostName, spkiFp, widgetToken);
      } catch {
        return { ok: false, reason: 'Native widget config sync failed' };
      }

      try {
        await mod.reloadWidgets();
      } catch {
        // Config sync succeeded; swallow widget timeline reload errors safely
      }

      return { ok: true };
    },

    async clear(): Promise<void> {
      const mod = await resolveNative();
      if (!mod) {
        return;
      }
      try {
        await mod.clearWidgetConfig();
      } catch {
        // Swallow native clear errors safely
      }
      try {
        await mod.reloadWidgets();
      } catch {
        // Swallow native reload errors safely
      }
    },

    async reload(): Promise<void> {
      const mod = await resolveNative();
      if (!mod) {
        return;
      }
      try {
        await mod.reloadWidgets();
      } catch {
        // Swallow native reload errors safely
      }
    },
  };
}
