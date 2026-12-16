import type { StatsResponse } from '@hextrail/protocol';
import { describe, expect, it } from 'vitest';
import { generateDeviceKeyPair, parseDpopHeader, verifyRequestSignature } from './dpop.js';
import {
  buildStatsPath,
  computeProviderShares,
  createStatsRequestHeaders,
  fetchStats,
  formatCompactTokens,
  formatPercent,
  formatProviderLabel,
  formatUsd,
  getTopModels,
  getTopTools,
  hasAnyStatsActivity,
  StatsClientError,
  type FetchLike,
  type StatsCredentials,
} from './stats.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeCredentials(bearerToken = 'secret_bearer_token_xyz'): {
  credentials: StatsCredentials;
  kp: ReturnType<typeof generateDeviceKeyPair>;
} {
  const kp = generateDeviceKeyPair();
  return {
    kp,
    credentials: {
      deviceId: 'dev_stats_01',
      bearerToken,
      privateKeyJwk: kp.privateKeyJwk,
    },
  };
}

function makeSampleStatsResponse(overrides: Partial<StatsResponse> = {}): StatsResponse {
  return {
    ts: 1_730_000_100_000,
    windowDays: 7,
    windowStart: 1_729_395_300_000,
    totals: {
      inputTokens: 400_000,
      outputTokens: 120_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 80_000,
      totalTokens: 1_200_000,
      cacheHitRate: 0.6,
      turns: 42,
      reportedCostUsd: 0.25,
      estimatedCostUsd: 0.17,
      totalCostUsd: 0.42,
      toolCalls: 118,
      approvalRequests: 3,
      errors: 1,
    },
    statusCounts: {
      waitingApproval: 1,
      running: 2,
      error: 0,
      idle: 4,
    },
    byProvider: [
      {
        provider: 'claude_code',
        inputTokens: 300_000,
        outputTokens: 90_000,
        cacheReadTokens: 500_000,
        cacheWriteTokens: 60_000,
        totalTokens: 950_000,
        cacheHitRate: 0.625,
        turns: 30,
        reportedCostUsd: 0.25,
        estimatedCostUsd: 0,
        totalCostUsd: 0.25,
      },
      {
        provider: 'codex',
        inputTokens: 100_000,
        outputTokens: 30_000,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 20_000,
        totalTokens: 250_000,
        cacheHitRate: 0.5,
        turns: 12,
        reportedCostUsd: 0,
        estimatedCostUsd: 0.17,
        totalCostUsd: 0.17,
      },
    ],
    byModel: [
      {
        provider: 'claude_code',
        model: 'claude-sonnet-4-5',
        inputTokens: 300_000,
        outputTokens: 90_000,
        cacheReadTokens: 500_000,
        cacheWriteTokens: 60_000,
        totalTokens: 950_000,
        cacheHitRate: 0.625,
        turns: 30,
        reportedCostUsd: 0.25,
        estimatedCostUsd: 0,
        totalCostUsd: 0.25,
      },
      {
        provider: 'codex',
        model: 'custom-unpriced-model',
        inputTokens: 100_000,
        outputTokens: 30_000,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 20_000,
        totalTokens: 250_000,
        cacheHitRate: 0.5,
        turns: 12,
        reportedCostUsd: 0,
        estimatedCostUsd: 0,
        totalCostUsd: 0,
      },
    ],
    byTool: [
      { tool: 'Bash', calls: 70, errors: 1 },
      { tool: 'Read', calls: 48, errors: 0 },
    ],
    daily: [
      {
        day: '2026-12-10',
        inputTokens: 100_000,
        outputTokens: 30_000,
        cacheReadTokens: 150_000,
        cacheWriteTokens: 20_000,
        totalTokens: 300_000,
        cacheHitRate: 0.6,
        turns: 10,
        reportedCostUsd: 0.1,
        estimatedCostUsd: 0.05,
        totalCostUsd: 0.15,
      },
    ],
    unpricedModels: ['custom-unpriced-model'],
    ...overrides,
  };
}

describe('stats client & formatters', () => {
  it('validates days 1..30 and builds /api/stats path', () => {
    expect(buildStatsPath(1)).toBe('/api/stats?days=1');
    expect(buildStatsPath(7)).toBe('/api/stats?days=7');
    expect(buildStatsPath(30)).toBe('/api/stats?days=30');

    for (const bad of [0, -1, 31, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildStatsPath(bad)).toThrow(StatsClientError);
    }
  });

  it('builds Bearer + verifiable ECDSA P-256 DPoP headers for GET /api/stats', () => {
    const { credentials, kp } = makeCredentials('bearer_tok_123');
    const headers = createStatsRequestHeaders({
      credentials,
      days: 7,
      timestampMs: 1_730_000_055_555,
      nonce: 'stats_nonce_1',
    });

    expect(headers.Authorization).toBe('Bearer bearer_tok_123');
    expect(headers.Accept).toBe('application/json');
    const parsedDpop = parseDpopHeader(headers.DPoP);
    expect(parsedDpop).not.toBeNull();
    expect(parsedDpop?.deviceId).toBe('dev_stats_01');
    expect(parsedDpop?.timestampMs).toBe(1_730_000_055_555);
    expect(parsedDpop?.nonce).toBe('stats_nonce_1');
    expect(
      verifyRequestSignature({
        method: 'GET',
        path: '/api/stats?days=7',
        timestampMs: parsedDpop!.timestampMs,
        nonce: parsedDpop!.nonce,
        body: '',
        signature: parsedDpop!.signature,
        publicKey: kp.publicKey,
      }),
    ).toBe(true);
  });

  it('strips trailing slashes, sends signed GET, and parses valid StatsResponse', async () => {
    const { credentials, kp } = makeCredentials('bearer_live_abc');
    const sample = makeSampleStatsResponse();
    let capturedUrl = '';
    let capturedMethod = '';
    let capturedAuth = '';
    let capturedDpop = '';

    const fetchImpl: FetchLike = async (url, init) => {
      capturedUrl = url;
      capturedMethod = init?.method ?? '';
      const hdrs = init?.headers as Record<string, string>;
      capturedAuth = hdrs.Authorization ?? '';
      capturedDpop = hdrs.DPoP ?? '';
      return jsonResponse(200, sample);
    };

    const result = await fetchStats({
      baseUrl: 'https://100.88.12.4:8443///',
      credentials,
      days: 7,
      fetchImpl,
    });

    expect(capturedUrl).toBe('https://100.88.12.4:8443/api/stats?days=7');
    expect(capturedMethod).toBe('GET');
    expect(capturedAuth).toBe('Bearer bearer_live_abc');
    const dpop = parseDpopHeader(capturedDpop);
    expect(dpop).not.toBeNull();
    expect(
      verifyRequestSignature({
        method: 'GET',
        path: '/api/stats?days=7',
        timestampMs: dpop!.timestampMs,
        nonce: dpop!.nonce,
        body: '',
        signature: dpop!.signature,
        publicKey: kp.publicKey,
      }),
    ).toBe(true);
    expect(result).toEqual(sample);
  });

  it('fails closed on 401, 403, 429, 500, invalid JSON, and schema-invalid payloads', async () => {
    const { credentials } = makeCredentials('super_secret_token');

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => jsonResponse(401, { error: 'unauthorized' }),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized', status: 401 });

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => jsonResponse(403, { error: 'forbidden' }),
      }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => jsonResponse(429, { error: 'rate_limited' }),
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 429 });

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => jsonResponse(502, { error: 'bad_gateway' }),
      }),
    ).rejects.toMatchObject({ code: 'http_error', status: 502 });

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => new Response('not-json{{{', { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response', status: 200 });

    const invalidPayload = makeSampleStatsResponse({
      windowDays: 99,
    });
    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => jsonResponse(200, invalidPayload),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response', status: 200 });
  });

  it('handles network errors without leaking bearer token and handles aborts', async () => {
    const { credentials } = makeCredentials('secret_tok_do_not_leak');

    try {
      await fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl: async () => {
          throw new Error('Failed request with Bearer secret_tok_do_not_leak');
        },
      });
      expect.unreachable('Expected network_error');
    } catch (err) {
      expect(err).toBeInstanceOf(StatsClientError);
      const statsErr = err as StatsClientError;
      expect(statsErr.code).toBe('network_error');
      expect(statsErr.message).not.toContain('secret_tok_do_not_leak');
      expect(statsErr.message).toContain('[REDACTED]');
    }

    const ac = new AbortController();
    ac.abort();
    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        signal: ac.signal,
        fetchImpl: async () => {
          throw new Error('Should not be called when already aborted');
        },
      }),
    ).rejects.toMatchObject({ code: 'aborted' });

    const acDuring = new AbortController();
    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 1,
        signal: acDuring.signal,
        fetchImpl: async () => {
          acDuring.abort();
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        },
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
  });

  it('rejects invalid days or invalid baseUrl before calling fetchImpl', async () => {
    const { credentials } = makeCredentials();
    let called = false;
    const fetchImpl: FetchLike = async () => {
      called = true;
      return jsonResponse(200, makeSampleStatsResponse());
    };

    await expect(
      fetchStats({
        baseUrl: 'https://100.88.12.4:8443',
        credentials,
        days: 0,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(
      fetchStats({
        baseUrl: 'ftp://100.88.12.4:8443',
        credentials,
        days: 1,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });

    expect(called).toBe(false);
  });

  it('formats compact tokens, USD amounts, and percentages with clamping', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(-50)).toBe('0');
    expect(formatCompactTokens(Number.NaN)).toBe('0');
    expect(formatCompactTokens(Number.POSITIVE_INFINITY)).toBe('0');
    expect(formatCompactTokens(950)).toBe('950');
    expect(formatCompactTokens(1_000)).toBe('1K');
    expect(formatCompactTokens(12_340)).toBe('12.3K');
    expect(formatCompactTokens(1_200_000)).toBe('1.2M');
    expect(formatCompactTokens(2_400_000_000)).toBe('2.4B');

    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(-1)).toBe('$0.00');
    expect(formatUsd(Number.NaN)).toBe('$0.00');
    expect(formatUsd(0.00004)).toBe('<$0.0001');
    expect(formatUsd(0.0001)).toBe('$0.0001');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(0.42)).toBe('$0.42');
    expect(formatUsd(1)).toBe('$1.00');
    expect(formatUsd(12.345)).toBe('$12.35');

    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(-0.2)).toBe('0%');
    expect(formatPercent(Number.NaN)).toBe('0%');
    expect(formatPercent(0.684)).toBe('68%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(1.5)).toBe('100%');
  });

  it('computes normalized 0..100 provider shares and top models/tools', () => {
    const sample = makeSampleStatsResponse();
    const shares = computeProviderShares(sample.byProvider);
    expect(shares).toHaveLength(2);
    expect(shares[0]?.provider).toBe('claude_code');
    expect(shares[0]?.sharePercent).toBeCloseTo(79.1667, 2);
    expect(shares[1]?.provider).toBe('codex');
    expect(shares[1]?.sharePercent).toBeCloseTo(20.8333, 2);
    const totalShare = shares.reduce((sum, s) => sum + s.sharePercent, 0);
    expect(totalShare).toBeCloseTo(100, 6);

    const zeroShares = computeProviderShares([
      { ...sample.byProvider[0]!, totalTokens: 0 },
      { ...sample.byProvider[1]!, totalTokens: 0 },
    ]);
    expect(zeroShares.every((s) => s.sharePercent === 0)).toBe(true);

    const topModels = getTopModels(sample.byModel, 1);
    expect(topModels).toHaveLength(1);
    expect(topModels[0]?.model).toBe('claude-sonnet-4-5');

    const topTools = getTopTools(
      [
        { tool: 'Read', calls: 10, errors: 0 },
        { tool: 'Bash', calls: 50, errors: 2 },
        { tool: 'Edit', calls: 50, errors: 5 },
      ],
      2,
    );
    expect(topTools.map((t) => t.tool)).toEqual(['Edit', 'Bash']);

    expect(formatProviderLabel('claude_code')).toBe('Claude Code');
    expect(hasAnyStatsActivity(sample)).toBe(true);
    expect(
      hasAnyStatsActivity({
        ...sample,
        totals: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          cacheHitRate: 0,
          turns: 0,
          reportedCostUsd: 0,
          estimatedCostUsd: 0,
          totalCostUsd: 0,
          toolCalls: 0,
          approvalRequests: 0,
          errors: 0,
        },
      }),
    ).toBe(false);
  });
});
