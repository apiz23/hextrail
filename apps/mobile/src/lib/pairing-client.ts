/**
 * Pairing HTTP client for `POST /api/pair/exchange` and
 * `GET /api/pair/requests/:requestId` (with `X-Pair-Token`).
 * Uses `@hextrail/protocol` DTO schemas and fails closed on auth, rate-limit, or
 * malformed response errors.
 */

import {
  pairExchangeRequestSchema,
  parsePairExchangePending,
  parsePairPollResponse,
  type Ed25519PublicJwk,
  type PairExchangePending,
  type PairExchangeRequest,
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

function mapTransportError(err: unknown, signal?: AbortSignal): PairingClientError {
  if (signal?.aborted) {
    return new PairingClientError('aborted', 'Pairing request was cancelled');
  }
  return new PairingClientError(
    'network_error',
    err instanceof Error ? err.message : 'Network error during pairing',
  );
}

async function readJsonResponse(
  response: Response,
  method: 'POST' | 'GET',
  signal?: AbortSignal,
): Promise<{ status: number; json: unknown }> {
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
    if (signal?.aborted) {
      throw new PairingClientError('aborted', 'Pairing request was cancelled');
    }
    throw new PairingClientError(
      'invalid_response',
      `Pairing ${method} endpoint returned invalid JSON`,
      response.status,
    );
  }
  return { status: response.status, json };
}

export interface ExchangePairingOptions {
  baseUrl: string;
  pairToken: string;
  deviceName: string;
  devicePubKey: Ed25519PublicJwk;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

/**
 * `POST /api/pair/exchange` — exchanges a single-use QR `pairToken` and Ed25519
 * device public JWK for a pending `requestId`, `sasCode`, and `expiresAt`.
 */
export async function exchangePairingToken(
  options: ExchangePairingOptions,
): Promise<PairExchangePending> {
  const payload: PairExchangeRequest = pairExchangeRequestSchema.parse({
    pairToken: options.pairToken,
    deviceName: options.deviceName,
    devicePubKey: options.devicePubKey,
  });

  const url = `${normalizeBaseUrl(options.baseUrl)}/api/pair/exchange`;
  const fetchImpl = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
  } catch (err) {
    throw mapTransportError(err, options.signal);
  }

  const { status, json } = await readJsonResponse(response, 'POST', options.signal);
  try {
    return parsePairExchangePending(json);
  } catch {
    throw new PairingClientError(
      'invalid_response',
      'Invalid PairExchangePending payload from host',
      status,
    );
  }
}

export interface PollPairingOptions {
  baseUrl: string;
  requestId: string;
  pairToken: string;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

/**
 * Single `GET /api/pair/requests/:requestId` poll with `X-Pair-Token`.
 * Recognizes 202 pending, 200 approved, 403 rejected, and 408 expired bodies.
 */
export async function pollPairingOnce(options: PollPairingOptions): Promise<PairPollResponse> {
  const url = `${normalizeBaseUrl(options.baseUrl)}/api/pair/requests/${encodeURIComponent(
    options.requestId,
  )}`;
  const fetchImpl = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Pair-Token': options.pairToken,
      },
      signal: options.signal,
    });
  } catch (err) {
    throw mapTransportError(err, options.signal);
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
  if (response.status !== 200 && response.status !== 202 && response.status !== 403 && response.status !== 408) {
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
    if (options.signal?.aborted) {
      throw new PairingClientError('aborted', 'Pairing poll cancelled');
    }
    throw new PairingClientError(
      'invalid_response',
      'Pairing endpoint returned invalid JSON',
      response.status,
    );
  }

  try {
    return parsePairPollResponse(json);
  } catch {
    throw new PairingClientError(
      'invalid_response',
      'Invalid PairPollResponse payload from host',
      response.status,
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
 * Polls `GET /api/pair/requests/:requestId` while `status === 'pending'` until
 * `approved`, `rejected`, `expired`, deadline expiry, or abort. Fails closed on 401/429.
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
