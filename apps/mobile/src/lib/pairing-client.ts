/**
 * Pairing HTTP client for `POST /api/pair/exchange` and `POST /api/pair/poll`.
 * Uses `@hextrail/protocol` DTO schemas and fails closed on auth, rate-limit, or
 * malformed response errors.
 */

import {
  pairExchangeRequestSchema,
  pairPollRequestSchema,
  parsePairExchangeResponse,
  parsePairPollResponse,
  type DevicePublicKey,
  type PairExchangeRequest,
  type PairExchangeResponse,
  type PairPollRequest,
  type PairPollResponse,
} from '@hextrail/protocol';

export type PairingClientErrorCode =
  | 'unauthorized'
  | 'rate_limited'
  | 'invalid_response'
  | 'http_error'
  | 'network_error'
  | 'aborted';

export class PairingClientError extends Error {
  readonly code: PairingClientErrorCode;
  readonly status?: number;

  constructor(code: PairingClientErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'PairingClientError';
    this.code = code;
    this.status = status;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function normalizeBaseUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new PairingClientError('http_error', 'Endpoint URL must use https: or http:');
  }
  return baseUrl.replace(/\/+$/, '');
}

async function postJson(
  url: string,
  body: unknown,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<{ status: number; json: unknown }> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new PairingClientError('aborted', 'Pairing request was cancelled');
    }
    throw new PairingClientError(
      'network_error',
      err instanceof Error ? err.message : 'Network error during pairing',
    );
  }

  if (response.status === 401) {
    throw new PairingClientError(
      'unauthorized',
      'Pairing token or poll credentials rejected (401)',
      401,
    );
  }
  if (response.status === 429) {
    throw new PairingClientError(
      'rate_limited',
      'Too many failed pairing attempts (429). Wait and generate a new QR code.',
      429,
    );
  }
  if (!response.ok) {
    throw new PairingClientError(
      'http_error',
      `Pairing endpoint returned HTTP ${response.status}`,
      response.status,
    );
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new PairingClientError(
      'invalid_response',
      'Pairing endpoint returned invalid JSON',
      response.status,
    );
  }

  return { status: response.status, json };
}

export interface ExchangePairingOptions {
  baseUrl: string;
  pairToken: string;
  deviceName: string;
  devicePubKey: DevicePublicKey;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

/**
 * `POST /api/pair/exchange` — exchanges a single-use QR `pairToken` and device
 * EC P-256 public key for a `pairingId`, `pollToken`, and 4-digit SAS code.
 */
export async function exchangePairingToken(
  options: ExchangePairingOptions,
): Promise<PairExchangeResponse> {
  const payload: PairExchangeRequest = pairExchangeRequestSchema.parse({
    pairToken: options.pairToken,
    deviceName: options.deviceName,
    devicePubKey: options.devicePubKey,
  });

  const url = `${normalizeBaseUrl(options.baseUrl)}/api/pair/exchange`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const { status, json } = await postJson(url, payload, fetchImpl, options.signal);

  try {
    return parsePairExchangeResponse(json);
  } catch {
    throw new PairingClientError(
      'invalid_response',
      'Invalid PairExchangeResponse payload from host',
      status,
    );
  }
}

export interface PollPairingOptions {
  baseUrl: string;
  pairingId: string;
  pollToken: string;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

/**
 * Single `POST /api/pair/poll` request.
 */
export async function pollPairingOnce(options: PollPairingOptions): Promise<PairPollResponse> {
  const payload: PairPollRequest = pairPollRequestSchema.parse({
    pairingId: options.pairingId,
    pollToken: options.pollToken,
  });

  const url = `${normalizeBaseUrl(options.baseUrl)}/api/pair/poll`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const { status, json } = await postJson(url, payload, fetchImpl, options.signal);

  try {
    return parsePairPollResponse(json);
  } catch {
    throw new PairingClientError(
      'invalid_response',
      'Invalid PairPollResponse payload from host',
      status,
    );
  }
}

export interface PollUntilPairedOptions extends PollPairingOptions {
  expiresAt: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onPoll?: (response: PairPollResponse) => void;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PairingClientError('aborted', 'Pairing poll cancelled'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new PairingClientError('aborted', 'Pairing poll cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Polls `POST /api/pair/poll` while `status === 'pending'` until `paired`,
 * `rejected`, `expired`, deadline expiry, or abort. Fails closed on 401/429.
 */
export async function pollUntilPaired(
  options: PollUntilPairedOptions,
): Promise<PairPollResponse> {
  const intervalMs = options.intervalMs ?? 1_500;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;

  while (true) {
    if (options.signal?.aborted) {
      throw new PairingClientError('aborted', 'Pairing poll cancelled');
    }
    if (now() >= options.expiresAt) {
      return { status: 'expired' };
    }

    const res = await pollPairingOnce(options);
    options.onPoll?.(res);

    if (res.status !== 'pending') {
      return res;
    }

    const remainingMs = options.expiresAt - now();
    if (remainingMs <= 0) {
      return { status: 'expired' };
    }

    await sleep(Math.min(intervalMs, remainingMs), options.signal);
  }
}
