export interface PushWakeClient {
  wake(): Promise<boolean> | boolean;
}

export interface PushWakeNotifierOptions {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3000;
const WAKE_BODY = '{"wake":true}';

export function isValidPushWakeUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  }
  return false;
}

export class PushWakeNotifier implements PushWakeClient {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private inFlight: Promise<boolean> | null = null;

  constructor(options: PushWakeNotifierOptions) {
    if (!isValidPushWakeUrl(options.url)) {
      throw new Error(
        'Invalid push wake URL: must be https:// (or http://127.0.0.1, http://localhost, http://[::1] for local testing)',
      );
    }
    if (
      typeof options.token !== 'string' ||
      options.token.trim().length === 0 ||
      /[\r\n]/.test(options.token)
    ) {
      throw new Error('Invalid push wake token: must be a non-empty string');
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error('Invalid push wake timeoutMs: must be a positive number');
    }

    this.url = options.url;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = timeoutMs;
  }

  wake(): Promise<boolean> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const requestPromise = this.dispatchWake().finally(() => {
      if (this.inFlight === requestPromise) {
        this.inFlight = null;
      }
    });
    this.inFlight = requestPromise;
    return requestPromise;
  }

  private async dispatchWake(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.token}`,
        },
        body: WAKE_BODY,
        redirect: 'error',
        signal: controller.signal,
      });
      await response.body?.cancel().catch(() => {});
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
