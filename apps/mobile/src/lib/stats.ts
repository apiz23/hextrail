/**
 * Pure TypeScript client & formatting helpers for `GET /api/stats?days=<1..30>`.
 *
 * Zero React Native imports so all auth header signing, response validation,
 * fail-closed error handling, and number formatting are unit-tested in Vitest.
 * Monitor-only: performs strictly read-only GET requests.
 */

import {
  safeParseStatsResponse,
  type Provider,
  type StatsModelRow,
  type StatsProviderRow,
  type StatsResponse,
  type StatsToolRow,
} from '@hextrail/protocol';
import { createDpopHeader } from './dpop.js';
import type { PairedCredentials } from './storage.js';

export type StatsWindowDays = 1 | 7 | 30;

export const STATS_WINDOWS: readonly { days: StatsWindowDays; label: string }[] = [
  { days: 1, label: 'Today' },
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
];

export type StatsCredentials = Pick<
  PairedCredentials,
  'deviceId' | 'bearerToken' | 'privateKeyJwk'
>;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type StatsClientErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'http_error'
  | 'invalid_response'
  | 'network_error'
  | 'aborted';

export class StatsClientError extends Error {
  readonly code: StatsClientErrorCode;
  readonly status?: number;

  constructor(code: StatsClientErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'StatsClientError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Validates `days` as an integer in `1..30` and returns `/api/stats?days=N`.
 */
export function buildStatsPath(days: number): string {
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new StatsClientError(
      'invalid_request',
      'Stats window days must be an integer between 1 and 30',
    );
  }
  return `/api/stats?days=${days}`;
}

function normalizeBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new StatsClientError('invalid_request', 'Invalid host endpoint URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new StatsClientError('invalid_request', 'Host endpoint URL must use https: or http:');
  }
  return baseUrl.replace(/\/+$/, '');
}

function sanitizeErrorMessage(message: string, bearerToken: string): string {
  if (!bearerToken) return message;
  return message.split(bearerToken).join('[REDACTED]');
}

export interface CreateStatsRequestHeadersInput {
  credentials: StatsCredentials;
  days: number;
  timestampMs?: number;
  nonce?: string;
}

/**
 * Builds `Authorization: Bearer` + Ed25519 `DPoP` headers for `GET /api/stats?days=N`.
 */
export function createStatsRequestHeaders(
  input: CreateStatsRequestHeadersInput,
): { Authorization: string; DPoP: string; Accept: string } {
  // Validate days (buildStatsPath throws outside 1..30); DPoP htu is pathname-only.
  buildStatsPath(input.days);
  const dpop = createDpopHeader({
    method: 'GET',
    path: '/api/stats',
    accessToken: input.credentials.bearerToken,
    privateKey: input.credentials.privateKeyJwk,
    timestampMs: input.timestampMs,
    nonce: input.nonce,
  });

  return {
    Authorization: `Bearer ${input.credentials.bearerToken}`,
    DPoP: dpop,
    Accept: 'application/json',
  };
}

export interface FetchStatsOptions {
  baseUrl: string;
  credentials: StatsCredentials;
  days: number;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  timestampMs?: number;
  nonce?: string;
}

/**
 * Fetches `GET /api/stats?days=N`, fails closed on any non-2xx status or invalid
 * payload, and validates the JSON body with `@hextrail/protocol` `safeParseStatsResponse`.
 */
export async function fetchStats(options: FetchStatsOptions): Promise<StatsResponse> {
  const path = buildStatsPath(options.days);
  const cleanBase = normalizeBaseUrl(options.baseUrl);
  const headers = createStatsRequestHeaders({
    credentials: options.credentials,
    days: options.days,
    timestampMs: options.timestampMs,
    nonce: options.nonce,
  });

  if (options.signal?.aborted) {
    throw new StatsClientError('aborted', 'Stats request was cancelled');
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${cleanBase}${path}`, {
      method: 'GET',
      headers,
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new StatsClientError('aborted', 'Stats request was cancelled');
    }
    const rawMsg = err instanceof Error ? err.message : 'Network error loading stats';
    throw new StatsClientError(
      'network_error',
      sanitizeErrorMessage(rawMsg, options.credentials.bearerToken),
    );
  }

  if (response.status === 401) {
    throw new StatsClientError(
      'unauthorized',
      'Device authentication rejected (401). Reconnect or re-pair this device.',
      401,
    );
  }
  if (response.status === 403) {
    throw new StatsClientError(
      'forbidden',
      'Stats access forbidden (403). Full-scope paired device token required.',
      403,
    );
  }
  if (response.status === 429) {
    throw new StatsClientError(
      'rate_limited',
      'Stats endpoint rate-limited (429). Wait briefly and try again.',
      429,
    );
  }
  if (!response.ok) {
    throw new StatsClientError(
      'http_error',
      `Host returned HTTP ${response.status} while loading stats`,
      response.status,
    );
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new StatsClientError(
      'invalid_response',
      'Host returned invalid JSON for stats',
      response.status,
    );
  }

  const parsed = safeParseStatsResponse(json);
  if (!parsed.ok) {
    throw new StatsClientError(
      'invalid_response',
      'Host returned malformed stats payload',
      response.status,
    );
  }

  return parsed.data;
}

/* ------------------------------------------------------------------ */
/* Pure formatting & aggregation helpers                               */
/* ------------------------------------------------------------------ */

function clampNonNegativeFinite(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function formatScaledUnit(value: number, divisor: number, suffix: string): string {
  const scaled = (value / divisor).toFixed(1).replace(/\.0$/, '');
  return `${scaled}${suffix}`;
}

/**
 * Formats token counts compactly (`0`, `950`, `12.3K`, `1.2M`, `2.4B`),
 * clamping non-finite or negative inputs to `0`.
 */
export function formatCompactTokens(value: number): string {
  const clamped = clampNonNegativeFinite(value);
  const rounded = Math.round(clamped);
  if (rounded < 1_000) {
    return String(rounded);
  }
  if (clamped < 1_000_000) {
    return formatScaledUnit(clamped, 1_000, 'K');
  }
  if (clamped < 1_000_000_000) {
    return formatScaledUnit(clamped, 1_000_000, 'M');
  }
  return formatScaledUnit(clamped, 1_000_000_000, 'B');
}

/**
 * Formats USD spend: `$0.00` for zero/invalid, `<$0.0001` for tiny positive amounts,
 * four decimals below `$0.01`, and two decimals for `$0.01` and above.
 */
export function formatUsd(value: number): string {
  const clamped = clampNonNegativeFinite(value);
  if (clamped === 0) {
    return '$0.00';
  }
  if (clamped < 0.0001) {
    return '<$0.0001';
  }
  if (clamped < 0.01) {
    return `$${clamped.toFixed(4)}`;
  }
  return `$${clamped.toFixed(2)}`;
}

/**
 * Formats a `0..1` rate as a clamped integer percentage (`0%`..`100%`).
 */
export function formatPercent(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) {
    return '0%';
  }
  const clamped = Math.min(1, rate);
  return `${Math.round(clamped * 100)}%`;
}

export interface ProviderShare {
  provider: Provider;
  totalTokens: number;
  totalCostUsd: number;
  turns: number;
  sharePercent: number;
}

/**
 * Normalizes provider rows to `0..100` percentage shares based on `totalTokens`,
 * sorted deterministically by `totalTokens` descending then `provider` ascending.
 */
export function computeProviderShares(rows: readonly StatsProviderRow[]): ProviderShare[] {
  const sorted = [...rows].sort((a, b) => {
    const tokenDiff = clampNonNegativeFinite(b.totalTokens) - clampNonNegativeFinite(a.totalTokens);
    if (tokenDiff !== 0) return tokenDiff;
    return a.provider.localeCompare(b.provider);
  });

  const totalTokens = sorted.reduce(
    (sum, row) => sum + clampNonNegativeFinite(row.totalTokens),
    0,
  );

  return sorted.map((row) => {
    const tokens = clampNonNegativeFinite(row.totalTokens);
    const sharePercent =
      totalTokens > 0 ? Math.min(100, Math.max(0, (tokens / totalTokens) * 100)) : 0;
    return {
      provider: row.provider,
      totalTokens: tokens,
      totalCostUsd: clampNonNegativeFinite(row.totalCostUsd),
      turns: Math.max(0, Math.round(clampNonNegativeFinite(row.turns))),
      sharePercent,
    };
  });
}

/**
 * Returns top N model rows sorted deterministically by `totalTokens` desc,
 * `totalCostUsd` desc, `model` asc, then `provider` asc.
 */
export function getTopModels(rows: readonly StatsModelRow[], limit = 8): StatsModelRow[] {
  if (!Number.isFinite(limit) || limit <= 0) {
    return [];
  }
  return [...rows]
    .sort((a, b) => {
      const tokenDiff = clampNonNegativeFinite(b.totalTokens) - clampNonNegativeFinite(a.totalTokens);
      if (tokenDiff !== 0) return tokenDiff;
      const costDiff = clampNonNegativeFinite(b.totalCostUsd) - clampNonNegativeFinite(a.totalCostUsd);
      if (costDiff !== 0) return costDiff;
      const modelDiff = a.model.localeCompare(b.model);
      if (modelDiff !== 0) return modelDiff;
      return a.provider.localeCompare(b.provider);
    })
    .slice(0, Math.floor(limit));
}

/**
 * Returns top N tool rows sorted deterministically by `calls` desc,
 * `errors` desc, then `tool` asc.
 */
export function getTopTools(rows: readonly StatsToolRow[], limit = 8): StatsToolRow[] {
  if (!Number.isFinite(limit) || limit <= 0) {
    return [];
  }
  return [...rows]
    .sort((a, b) => {
      const callsDiff = clampNonNegativeFinite(b.calls) - clampNonNegativeFinite(a.calls);
      if (callsDiff !== 0) return callsDiff;
      const errDiff = clampNonNegativeFinite(b.errors) - clampNonNegativeFinite(a.errors);
      if (errDiff !== 0) return errDiff;
      return a.tool.localeCompare(b.tool);
    })
    .slice(0, Math.floor(limit));
}

const PROVIDER_LABELS: Record<Provider, string> = {
  claude_code: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pty: 'PTY',
  // The daemon reports agents without a protocol provider as `shell`.
  shell: 'Antigravity, other',
  demo: 'Demo',
};

export function formatProviderLabel(provider: Provider | string): string {
  return PROVIDER_LABELS[provider as Provider] ?? provider;
}

export function hasAnyStatsActivity(stats: StatsResponse): boolean {
  const { totals } = stats;
  return (
    totals.totalTokens > 0 ||
    totals.turns > 0 ||
    totals.toolCalls > 0 ||
    totals.approvalRequests > 0 ||
    totals.errors > 0 ||
    totals.totalCostUsd > 0
  );
}
