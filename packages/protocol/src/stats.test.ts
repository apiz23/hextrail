import { describe, expect, it } from 'vitest';
import {
  isStatsResponse,
  parseStatsResponse,
  parseStatsResponseJson,
  ProtocolParseError,
  safeParseStatsResponse,
} from './index.js';
import type { StatsResponse } from './index.js';

const tokens = {
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 80,
  cacheWriteTokens: 10,
  totalTokens: 240,
  cacheHitRate: 80 / 180,
  turns: 2,
  reportedCostUsd: 0.01,
  estimatedCostUsd: 0.02,
  totalCostUsd: 0.03,
} as const;

const response: StatsResponse = {
  ts: 1797314701000,
  windowDays: 7,
  windowStart: 1797314701000 - 7 * 86_400_000,
  totals: {
    ...tokens,
    toolCalls: 4,
    approvalRequests: 1,
    errors: 0,
  },
  statusCounts: { waitingApproval: 1, running: 2, error: 0, idle: 3 },
  byProvider: [{ provider: 'claude_code', ...tokens }],
  byModel: [{ provider: 'codex', model: 'gpt-6-luna', ...tokens }],
  byTool: [{ tool: 'bash', calls: 3, errors: 1 }],
  daily: [{ day: '2026-12-16', ...tokens }],
  unpricedModels: ['custom-model'],
};

describe('StatsResponse schema', () => {
  it('accepts and parses a valid response', () => {
    expect(isStatsResponse(response)).toBe(true);
    expect(parseStatsResponse(response)).toEqual(response);
    expect(parseStatsResponseJson(JSON.stringify(response))).toEqual(response);
    expect(safeParseStatsResponse(response)).toEqual({ ok: true, data: response });
  });

  it('rejects malformed stats', () => {
    expect(isStatsResponse(null)).toBe(false);
    expect(isStatsResponse({ ...response, windowDays: 0 })).toBe(false);
    expect(isStatsResponse({ ...response, windowDays: 31 })).toBe(false);
    expect(isStatsResponse({ ...response, ts: -1 })).toBe(false);
    expect(isStatsResponse({ ...response, windowStart: -1 })).toBe(false);
    expect(isStatsResponse({ ...response, byProvider: [{ provider: 'nope', ...tokens }] })).toBe(
      false,
    );
    expect(
      isStatsResponse({
        ...response,
        totals: { ...response.totals, cacheHitRate: 1.2 },
      }),
    ).toBe(false);
    const split = (provider: string) => ({
      ...response,
      daily: [{ day: '2026-12-16', ...tokens, byProvider: [{ provider, totalTokens: 1 }] }],
    });
    expect(isStatsResponse(split('codex'))).toBe(true);
    expect(isStatsResponse(split('unknown-agent'))).toBe(false);
    expect(isStatsResponse({ ...response, daily: [{ day: '2026/12/16', ...tokens }] })).toBe(
      false,
    );
    expect(isStatsResponse({ ...response, unpricedModels: [''] })).toBe(false);
    expect(() => parseStatsResponse({ ...response, windowDays: 99 })).toThrow(ProtocolParseError);
    expect(safeParseStatsResponse({}).ok).toBe(false);
  });
});
