/**
 * Concurrent dual-endpoint probe (Tailscale + LAN) with 1.5s default timeout
 * and out-of-band SPKI fingerprint verification.
 */

import { compareSpkiFingerprint, isValidSpkiFingerprint } from './pairing-uri.js';

export type TransportKind = 'tailscale' | 'lan';

export const DEFAULT_PROBE_TIMEOUT_MS = 1_500;

export interface ProbeResponse {
  ok: boolean;
  status?: number;
  spkiFp?: string;
  error?: string;
}

export type ProbeFetchFn = (
  url: string,
  options: {
    signal: AbortSignal;
    expectedSpkiFp: string;
    kind: TransportKind;
  },
) => Promise<ProbeResponse>;

export interface ProbeAttempt {
  kind: TransportKind;
  url: string;
  ok: boolean;
  verifiedSpki: boolean;
  latencyMs: number;
  status?: number;
  spkiFp?: string;
  error?: string;
}

export interface ProbeResult {
  kind: TransportKind;
  url: string;
  verifiedSpki: boolean;
  latencyMs: number;
  expectedSpkiFp: string;
  attempts: ProbeAttempt[];
}

export class ProbeError extends Error {
  readonly attempts: ProbeAttempt[];

  constructor(message: string, attempts: ProbeAttempt[]) {
    super(message);
    this.name = 'ProbeError';
    this.attempts = attempts;
  }
}

export interface DualProbeOptions {
  tsUrl: string;
  lanUrl?: string;
  expectedSpkiFp: string;
  timeoutMs?: number;
  probeFn?: ProbeFetchFn;
  now?: () => number;
  /**
   * When true, only endpoints whose TLS leaf SPKI fingerprint was explicitly
   * surfaced and verified against `expectedSpkiFp` may succeed.
   */
  requireVerifiedSpki?: boolean;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function isHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Default HTTPS reachability probe using Fetch API.
 * Any HTTP response `< 500` (including 401 from `/api/summary`) confirms the
 * daemon is listening on HTTPS. This does not verify the SPKI fingerprint by
 * itself; the pinned transport (`pinned-transport.ts`) does so natively.
 */
export async function defaultProbeFetch(
  baseUrl: string,
  options: {
    signal: AbortSignal;
    expectedSpkiFp: string;
    kind: TransportKind;
  },
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<ProbeResponse> {
  const probeUrl = `${normalizeBaseUrl(baseUrl)}/api/summary`;
  const res = await fetchImpl(probeUrl, {
    method: 'GET',
    signal: options.signal,
    headers: {
      Accept: 'application/json',
    },
  });
  return {
    ok: res.status > 0 && res.status < 500,
    status: res.status,
  };
}

async function runSingleProbe(
  target: { kind: TransportKind; url: string },
  expectedSpkiFp: string,
  timeoutMs: number,
  probeFn: ProbeFetchFn,
  now: () => number,
  requireVerifiedSpki: boolean,
): Promise<ProbeAttempt> {
  const startedAt = now();
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await probeFn(target.url, {
      signal: controller.signal,
      expectedSpkiFp,
      kind: target.kind,
    });
    const latencyMs = Math.max(0, Math.round(now() - startedAt));

    if (response.spkiFp !== undefined) {
      const matched = compareSpkiFingerprint(response.spkiFp, expectedSpkiFp);
      if (!matched) {
        return {
          kind: target.kind,
          url: target.url,
          ok: false,
          verifiedSpki: false,
          latencyMs,
          status: response.status,
          spkiFp: response.spkiFp,
          error: 'SPKI fingerprint mismatch',
        };
      }
      if (!response.ok) {
        return {
          kind: target.kind,
          url: target.url,
          ok: false,
          verifiedSpki: true,
          latencyMs,
          status: response.status,
          spkiFp: response.spkiFp,
          error: response.error ?? `HTTP ${response.status ?? 'error'}`,
        };
      }
      return {
        kind: target.kind,
        url: target.url,
        ok: true,
        verifiedSpki: true,
        latencyMs,
        status: response.status,
        spkiFp: response.spkiFp,
      };
    }

    if (requireVerifiedSpki) {
      return {
        kind: target.kind,
        url: target.url,
        ok: false,
        verifiedSpki: false,
        latencyMs,
        status: response.status,
        error: 'TLS SPKI fingerprint could not be verified',
      };
    }

    if (!response.ok) {
      return {
        kind: target.kind,
        url: target.url,
        ok: false,
        verifiedSpki: false,
        latencyMs,
        status: response.status,
        error: response.error ?? `HTTP ${response.status ?? 'error'}`,
      };
    }

    return {
      kind: target.kind,
      url: target.url,
      ok: true,
      verifiedSpki: false,
      latencyMs,
      status: response.status,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(now() - startedAt));
    const message = timedOut
      ? `Timed out after ${timeoutMs}ms`
      : err instanceof Error
        ? err.message
        : 'Probe failed';
    return {
      kind: target.kind,
      url: target.url,
      ok: false,
      verifiedSpki: false,
      latencyMs,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Concurrently probes Tailscale and (optional) LAN URLs with a 1.5s default timeout.
 * Fails closed on SPKI mismatch. Prefers verified endpoints first, then lower latency,
 * breaking ties in favor of LAN.
 */
export async function probeDaemonEndpoints(options: DualProbeOptions): Promise<ProbeResult> {
  if (!isValidSpkiFingerprint(options.expectedSpkiFp)) {
    throw new ProbeError('Invalid expected SPKI fingerprint', []);
  }
  if (!isHttpsUrl(options.tsUrl)) {
    throw new ProbeError('Tailscale URL must be a valid https: URL', []);
  }
  if (options.lanUrl !== undefined && !isHttpsUrl(options.lanUrl)) {
    throw new ProbeError('LAN URL must be a valid https: URL', []);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const probeFn = options.probeFn ?? defaultProbeFetch;
  const now = options.now ?? (() => Date.now());
  const requireVerifiedSpki = options.requireVerifiedSpki ?? false;

  // `agentd pair --lan-url` alone fills both fields with the LAN address.
  const lanOnly =
    options.lanUrl !== undefined &&
    normalizeBaseUrl(options.lanUrl) === normalizeBaseUrl(options.tsUrl);
  const targets: Array<{ kind: TransportKind; url: string }> = lanOnly
    ? []
    : [{ kind: 'tailscale', url: options.tsUrl }];
  if (options.lanUrl) {
    targets.push({ kind: 'lan', url: options.lanUrl });
  }

  const attempts = await Promise.all(
    targets.map((target) =>
      runSingleProbe(
        target,
        options.expectedSpkiFp,
        timeoutMs,
        probeFn,
        now,
        requireVerifiedSpki,
      ),
    ),
  );

  const eligible = attempts.filter((attempt) => attempt.ok);
  if (eligible.length === 0) {
    const summary = attempts.map((a) => `${a.kind}: ${a.error ?? 'failed'}`).join('; ');
    throw new ProbeError(`No reachable daemon endpoint (${summary})`, attempts);
  }

  eligible.sort((a, b) => {
    if (a.verifiedSpki !== b.verifiedSpki) {
      return a.verifiedSpki ? -1 : 1;
    }
    if (a.latencyMs !== b.latencyMs) {
      return a.latencyMs - b.latencyMs;
    }
    if (a.kind !== b.kind) {
      return a.kind === 'lan' ? -1 : 1;
    }
    return 0;
  });

  const winner = eligible[0]!;
  return {
    kind: winner.kind,
    url: winner.url,
    verifiedSpki: winner.verifiedSpki,
    latencyMs: winner.latencyMs,
    expectedSpkiFp: options.expectedSpkiFp,
    attempts,
  };
}
