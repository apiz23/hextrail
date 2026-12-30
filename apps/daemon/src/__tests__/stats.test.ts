import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateDeviceKeyPair, signDpopProof } from '@hextrail/crypto';
import {
  parseStatsResponse,
  parseSummaryResponse,
  type EventKind,
  type Provider,
  type ThreadStatus,
} from '@hextrail/protocol';
import { DaemonServer } from '../server.js';
import {
  MAX_BY_MODEL_ROWS,
  MAX_BY_TOOL_ROWS,
  MS_PER_DAY,
  buildStatsResponse,
  estimateCostUsd,
  extractUsageFromEvent,
  findModelPricing,
  type StatsEventInput,
} from '../stats.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function makeEvent(
  overrides: Partial<StatsEventInput> & {
    id: number;
    kind: EventKind;
    payload?: Record<string, unknown>;
    created_at: number;
  },
): StatsEventInput {
  const { payload, ...rest } = overrides;
  return {
    thread_id: 'thr_1',
    provider: 'claude_code',
    model: 'claude-sonnet-4-5',
    payload_json: payload ? JSON.stringify(payload) : '{}',
    ...rest,
  };
}

function setupStatsServer(initialNow: number) {
  const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'agentd-stats-test-'));
  const store = new DaemonStore(':memory:');
  const supervisor = new Supervisor({
    store,
    workspaceRoots: [workspaceRoot],
  });
  let currentNow = initialNow;
  const server = new DaemonServer({
    store,
    supervisor,
    host: '127.0.0.1',
    port: 0,
    hostName: 'stats-host',
    now: () => currentNow,
  });

  cleanups.push(async () => {
    supervisor.stopAll();
    await server.stop();
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  return {
    workspaceRoot,
    store,
    supervisor,
    server,
    setNow: (ts: number) => {
      currentNow = ts;
    },
    getNow: () => currentNow,
  };
}

function pairKeyedDevice(store: DaemonStore, _now: number) {
  const kp = generateDeviceKeyPair();
  const added = store.addDevice({
    name: 'Paired iPhone',
    publicKeyJwk: JSON.stringify(kp.publicJwk),
  });
  return {
    deviceId: added.device.id,
    bearerToken: added.token,
    widgetToken: added.widgetToken,
    keyPair: kp,
  };
}

function makeDpop(opts: {
  privateKeyJwk: ReturnType<typeof generateDeviceKeyPair>['privateJwk'];
  publicKeyJwk: ReturnType<typeof generateDeviceKeyPair>['publicJwk'];
  method: string;
  path: string;
  accessToken: string;
  now: number;
}): string {
  return signDpopProof({
    privateJwk: opts.privateKeyJwk,
    publicJwk: opts.publicKeyJwk,
    htm: opts.method,
    htu: opts.path,
    accessToken: opts.accessToken,
    iat: opts.now,
  });
}

describe('stats unit tests', () => {
  const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

  it('extracts Claude snake_case and camelCase usage and respects reported cost without double-estimating', () => {
    const snake = extractUsageFromEvent({
      kind: 'status_change',
      data: {
        status: 'idle',
        numTurns: 5,
        total_cost_usd: 0.042,
        usage: {
          input_tokens: 1000,
          output_tokens: 250,
          cache_read_input_tokens: 3000,
          cache_creation_input_tokens: 500,
        },
      },
    });
    expect(snake).toEqual({
      inputTokens: 1000,
      outputTokens: 250,
      cacheReadTokens: 3000,
      cacheWriteTokens: 500,
      turns: 1,
      reportedCostUsd: 0.042,
      model: null,
    });

    const camel = extractUsageFromEvent({
      kind: 'status_change',
      data: {
        status: 'idle',
        model: 'claude-opus-4-6',
        totalCostUsd: 0.15,
        usage: {
          inputTokens: 400,
          outputTokens: 100,
          cacheReadTokens: 600,
          cacheWriteTokens: 200,
        },
      },
    });
    expect(camel).toEqual({
      inputTokens: 400,
      outputTokens: 100,
      cacheReadTokens: 600,
      cacheWriteTokens: 200,
      turns: 1,
      reportedCostUsd: 0.15,
      model: 'claude-opus-4-6',
    });

    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [{ status: 'idle' }],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: NOW - 10_000,
          provider: 'claude_code',
          model: 'claude-sonnet-4-5',
          payload: {
            status: 'idle',
            numTurns: 4,
            totalCostUsd: 0.05,
            usage: {
              input_tokens: 1000,
              output_tokens: 500,
              cache_read_input_tokens: 3000,
              cache_creation_input_tokens: 500,
            },
          },
        }),
        makeEvent({
          id: 2,
          kind: 'status_change',
          created_at: NOW - 5_000,
          provider: 'claude_code',
          model: 'claude-sonnet-4-5',
          payload: {
            status: 'idle',
            usage: {
              inputTokens: 1_000_000,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
          },
        }),
      ],
    });

    // Event 1 uses reported cost 0.05 (NOT estimated); Event 2 estimates 1M sonnet input = $3.00
    expect(stats.totals.turns).toBe(2);
    expect(stats.totals.reportedCostUsd).toBe(0.05);
    expect(stats.totals.estimatedCostUsd).toBe(3);
    expect(stats.totals.totalCostUsd).toBe(3.05);
    expect(stats.totals.totalTokens).toBe(1_005_000);
    expect(parseStatsResponse(stats)).toEqual(stats);
  });

  it('extracts Codex tokenUsage.last preferring last over total, and falls back to total when last is absent', () => {
    const withLast = extractUsageFromEvent({
      kind: 'status_change',
      data: {
        status: 'idle',
        tokenUsage: {
          last: {
            inputTokens: 200,
            outputTokens: 80,
            cachedInputTokens: 800,
            cacheWriteInputTokens: 50,
          },
          total: {
            inputTokens: 9999,
            outputTokens: 9999,
            cachedInputTokens: 9999,
          },
        },
      },
    });
    expect(withLast).toEqual({
      inputTokens: 200,
      outputTokens: 80,
      cacheReadTokens: 800,
      cacheWriteTokens: 50,
      turns: 1,
      reportedCostUsd: null,
      model: null,
    });

    const totalFallback = extractUsageFromEvent({
      kind: 'status_change',
      data: {
        status: 'idle',
        tokenUsage: {
          total: {
            inputTokens: 300,
            outputTokens: 120,
            cachedInputTokens: 700,
            cacheWriteInputTokens: 40,
          },
        },
      },
    });
    expect(totalFallback).toEqual({
      inputTokens: 300,
      outputTokens: 120,
      cacheReadTokens: 700,
      cacheWriteTokens: 40,
      turns: 1,
      reportedCostUsd: null,
      model: null,
    });

    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: NOW - 2_000,
          provider: 'codex',
          model: 'gpt-5-codex',
          payload: {
            status: 'idle',
            tokenUsage: {
              last: {
                inputTokens: 200,
                outputTokens: 80,
                cachedInputTokens: 800,
                cacheWriteInputTokens: 50,
              },
              total: { inputTokens: 5000, outputTokens: 2000 },
            },
          },
        }),
        makeEvent({
          id: 2,
          kind: 'status_change',
          created_at: NOW - 1_000,
          provider: 'codex',
          model: 'gpt-5-codex',
          payload: {
            status: 'idle',
            tokenUsage: {
              total: {
                inputTokens: 300,
                outputTokens: 120,
                cachedInputTokens: 700,
                cacheWriteInputTokens: 40,
              },
            },
          },
        }),
      ],
    });

    expect(stats.totals.inputTokens).toBe(500);
    expect(stats.totals.outputTokens).toBe(200);
    expect(stats.totals.cacheReadTokens).toBe(1500);
    expect(stats.totals.cacheWriteTokens).toBe(90);
    expect(stats.totals.totalTokens).toBe(2290);
    // cacheHitRate = 1500 / (500 + 1500) = 0.75
    expect(stats.totals.cacheHitRate).toBe(0.75);
    expect(stats.totals.turns).toBe(2);
    expect(stats.totals.reportedCostUsd).toBe(0);
    expect(stats.totals.estimatedCostUsd).toBeGreaterThan(0);
    expect(stats.unpricedModels).toEqual([]);
  });

  it('computes cacheHitRate safely (0 when denominator is 0, clamped 0..1)', () => {
    const empty = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events: [],
    });
    expect(empty.totals.cacheHitRate).toBe(0);
    expect(empty.totals.totalTokens).toBe(0);
    expect(parseStatsResponse(empty)).toEqual(empty);

    const allCacheRead = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: NOW - 1000,
          payload: {
            status: 'idle',
            usage: { input_tokens: 0, output_tokens: 50, cache_read_input_tokens: 500 },
          },
        }),
      ],
    });
    expect(allCacheRead.totals.cacheHitRate).toBe(1);
  });

  it('matches documented pricing catalog models and tracks unknown models in unpricedModels', () => {
    const pricedSamples = [
      'claude-opus-4-6',
      'claude-sonnet-4-5',
      'claude-haiku-4-5',
      'gpt-5-codex',
      'gpt-5-mini',
      'gpt-6',
      'luna-1',
      'o3',
      'o3-mini',
      'o4-mini',
      'deepseek-r1',
      'deepseek-chat',
      'qwen-2.5-coder',
    ];
    for (const model of pricedSamples) {
      const pricing = findModelPricing(model);
      expect(pricing, `Expected pricing match for ${model}`).not.toBeNull();
      expect(
        estimateCostUsd(
          { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 1000, cacheWriteTokens: 1000 },
          pricing!,
        ),
      ).toBeGreaterThan(0);
    }

    const rates = (model: string) => {
      const p = findModelPricing(model);
      return p && [p.inputPer1M, p.outputPer1M, p.cacheReadPer1M, p.cacheWritePer1M];
    };
    expect(rates('claude-fable-5-2')).toEqual([8, 40, 0.2, 10]);
    expect(rates('claude-opus-5-6')).toEqual([4, 20, 0.2, 5]);
    expect(rates('claude-opus-5')).toEqual([5, 25, 0.5, 6.25]);
    expect(rates('claude-opus-4-20250514')).toEqual([15, 75, 1.5, 18.75]);
    expect(rates('claude-sonnet-5-6')).toEqual([2, 10, 0.1, 2.5]);
    expect(rates('claude-haiku-5-5')).toEqual([0.1, 0.5, 0.01, 0.125]);
    expect(rates('gpt-6-luna')).toEqual([0.1, 0.5, 0.01, 0.125]);
    expect(rates('gpt-6.2-sol')).toEqual([2, 10, 0.1, 2.5]);

    expect(findModelPricing('unknown')).toBeNull();
    expect(findModelPricing('local-custom-llm-7b')).toBeNull();

    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: NOW - 3000,
          provider: 'codex',
          model: 'zeta-local-llm',
          payload: {
            status: 'idle',
            tokenUsage: { last: { inputTokens: 1000, outputTokens: 500 } },
          },
        }),
        makeEvent({
          id: 2,
          kind: 'status_change',
          created_at: NOW - 2000,
          provider: 'codex',
          model: 'alpha-local-llm',
          payload: {
            status: 'idle',
            tokenUsage: { last: { inputTokens: 200, outputTokens: 100 } },
          },
        }),
        // Unknown model WITH reported cost should NOT be listed as unpriced
        makeEvent({
          id: 3,
          kind: 'status_change',
          created_at: NOW - 1000,
          provider: 'claude_code',
          model: 'reported-only-custom',
          payload: {
            status: 'idle',
            totalCostUsd: 0.01,
            usage: { input_tokens: 100, output_tokens: 50 },
          },
        }),
      ],
    });

    expect(stats.totals.totalTokens).toBe(1950);
    expect(stats.totals.estimatedCostUsd).toBe(0);
    expect(stats.totals.reportedCostUsd).toBe(0.01);
    expect(stats.totals.totalCostUsd).toBe(0.01);
    expect(stats.unpricedModels).toEqual(['alpha-local-llm', 'zeta-local-llm']);
  });

  it('counts totals, statusCounts, tool calls/errors (including correlated toolUseId), and filters by windowStart', () => {
    const windowStart = NOW - MS_PER_DAY;
    const threads: Array<{ status: ThreadStatus }> = [
      { status: 'waiting_approval' },
      { status: 'running' },
      { status: 'running' },
      { status: 'error' },
      { status: 'idle' },
      { status: 'interrupted' },
      { status: 'archived' },
    ];

    const events: StatsEventInput[] = [
      // Outside window -> MUST be ignored
      makeEvent({
        id: 1,
        kind: 'status_change',
        created_at: windowStart - 1,
        payload: { status: 'error', usage: { input_tokens: 99_999, output_tokens: 1 } },
      }),
      makeEvent({
        id: 2,
        kind: 'tool_call',
        created_at: windowStart - 500,
        payload: { tool: 'old_tool' },
      }),
      // Exactly at windowStart -> MUST be included
      makeEvent({
        id: 3,
        kind: 'tool_call',
        created_at: windowStart,
        payload: { tool: 'bash', toolUseId: 'tu_1' },
      }),
      // Claude-style tool_result failure correlated by toolUseId
      makeEvent({
        id: 4,
        kind: 'tool_result',
        created_at: windowStart + 100,
        payload: { toolUseId: 'tu_1', ok: false, output: 'exit 1' },
      }),
      // Direct tool_result with isError: true
      makeEvent({
        id: 5,
        kind: 'tool_call',
        created_at: windowStart + 200,
        payload: { toolName: 'edit_file' },
      }),
      makeEvent({
        id: 6,
        kind: 'tool_result',
        created_at: windowStart + 300,
        payload: { tool: 'edit_file', isError: true },
      }),
      // Approval request
      makeEvent({
        id: 7,
        kind: 'approval_requested',
        created_at: windowStart + 400,
        payload: { tool: 'bash' },
      }),
      // Error event with tool
      makeEvent({
        id: 8,
        kind: 'error',
        created_at: windowStart + 500,
        payload: { tool: 'bash', message: 'boom' },
      }),
      // status_change with status: 'error' also counts toward totals.errors
      makeEvent({
        id: 9,
        kind: 'status_change',
        created_at: windowStart + 600,
        payload: { status: 'error' },
      }),
    ];

    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads,
      events,
    });

    expect(stats.windowStart).toBe(windowStart);
    expect(stats.statusCounts).toEqual({
      waitingApproval: 1,
      running: 2,
      error: 1,
      idle: 1,
    });
    expect(stats.totals.toolCalls).toBe(2);
    expect(stats.totals.approvalRequests).toBe(1);
    expect(stats.totals.errors).toBe(2); // 1 error event + 1 status_change(status='error')
    expect(stats.totals.totalTokens).toBe(0);
    expect(stats.byTool).toEqual([
      { tool: 'bash', calls: 1, errors: 2 },
      { tool: 'edit_file', calls: 1, errors: 1 },
    ]);
  });

  it('enforces deterministic sorting and caps byModel and byTool to 20 rows', () => {
    const events: StatsEventInput[] = [];
    let id = 1;

    // 25 models with varying tokens (including ties to verify deterministic tie-break)
    for (let i = 0; i < 25; i++) {
      const tokens = i < 5 ? 500 : (25 - i) * 10;
      events.push(
        makeEvent({
          id: id++,
          kind: 'status_change',
          created_at: NOW - 10_000 + i,
          provider: (i % 2 === 0 ? 'claude_code' : 'codex') as Provider,
          model: `model-${String(i).padStart(2, '0')}`,
          payload: {
            status: 'idle',
            usage: { input_tokens: tokens, output_tokens: 0 },
          },
        }),
      );
    }

    // 25 distinct tools
    for (let i = 0; i < 25; i++) {
      const calls = i < 3 ? 5 : 1;
      for (let c = 0; c < calls; c++) {
        events.push(
          makeEvent({
            id: id++,
            kind: 'tool_call',
            created_at: NOW - 5_000 + id,
            payload: { tool: `tool-${String(i).padStart(2, '0')}` },
          }),
        );
      }
    }

    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events,
    });

    expect(stats.byModel).toHaveLength(MAX_BY_MODEL_ROWS);
    expect(stats.byTool).toHaveLength(MAX_BY_TOOL_ROWS);
    expect(stats.byProvider).toHaveLength(2);

    // Top 5 models all have 500 tokens -> sorted by provider asc then model asc
    const topFive = stats.byModel.slice(0, 5);
    expect(topFive.map((m) => `${m.provider}:${m.model}`)).toEqual([
      'claude_code:model-00',
      'claude_code:model-02',
      'claude_code:model-04',
      'codex:model-01',
      'codex:model-03',
    ]);

    // Top 3 tools have 5 calls -> sorted by tool asc
    expect(stats.byTool.slice(0, 3).map((t) => t.tool)).toEqual([
      'tool-00',
      'tool-01',
      'tool-02',
    ]);
    expect(parseStatsResponse(stats)).toEqual(stats);
  });

  it('zero-fills UTC daily rows in ascending order and respects the 30-row cap', () => {
    // 7-day window
    const stats7 = buildStatsResponse({
      now: NOW,
      windowDays: 7,
      threads: [],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: Date.UTC(2026, 11, 11, 8, 0, 0),
          payload: { status: 'idle', usage: { input_tokens: 100, output_tokens: 50 } },
        }),
        makeEvent({
          id: 2,
          kind: 'status_change',
          created_at: Date.UTC(2026, 11, 16, 11, 0, 0),
          payload: { status: 'idle', usage: { input_tokens: 300, output_tokens: 100 } },
        }),
      ],
    });

    expect(stats7.daily.map((d) => d.day)).toEqual([
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(stats7.daily.find((d) => d.day === '2026-12-11')?.totalTokens).toBe(150);
    expect(stats7.daily.find((d) => d.day === '2026-12-12')?.totalTokens).toBe(0);
    expect(stats7.daily.find((d) => d.day === '2026-12-12')?.byProvider).toEqual([]);
    for (const row of stats7.daily) {
      expect((row.byProvider ?? []).reduce((sum, p) => sum + p.totalTokens, 0)).toBe(
        row.totalTokens,
      );
    }
    expect(stats7.daily.find((d) => d.day === '2026-12-16')?.totalTokens).toBe(400);

    // 30-day window must never exceed 30 rows
    const stats30 = buildStatsResponse({
      now: NOW,
      windowDays: 30,
      threads: [],
      events: [],
    });
    expect(stats30.daily.length).toBeLessThanOrEqual(30);
    expect(stats30.daily.length).toBe(30);
    expect(stats30.daily[0]?.day).toBe('2026-11-17');
    expect(stats30.daily[stats30.daily.length - 1]?.day).toBe('2026-12-16');
    expect(parseStatsResponse(stats30)).toEqual(stats30);
  });

  it('redacts secrets in model and tool labels', () => {
    const secret = 'sk-ant-api03-verysecretvalue1234567890';
    const stats = buildStatsResponse({
      now: NOW,
      windowDays: 1,
      threads: [],
      events: [
        makeEvent({
          id: 1,
          kind: 'status_change',
          created_at: NOW - 1000,
          model: `custom-${secret}`,
          payload: {
            status: 'idle',
            usage: { input_tokens: 100, output_tokens: 50 },
          },
        }),
        makeEvent({
          id: 2,
          kind: 'tool_call',
          created_at: NOW - 500,
          payload: { tool: `tool-${secret}` },
        }),
      ],
    });

    const serialized = JSON.stringify(stats);
    expect(serialized).not.toContain(secret);
    expect(stats.byModel[0]?.model).toContain('[REDACTED:anthropic-key]');
    expect(stats.unpricedModels[0]).toContain('[REDACTED:anthropic-key]');
    expect(stats.byTool[0]?.tool).toContain('[REDACTED:anthropic-key]');
  });

  it('DaemonStore.listStatsEvents returns joined provider/model without paths and filters by sinceMs', () => {
    const store = new DaemonStore(':memory:');
    cleanups.push(() => store.close());

    const t = store.insertThread({
      title: 'Secret Title',
      provider: 'claude_code',
      cwd: '/Users/alice/private-repo',
      model: 'claude-sonnet-4-5',
      createdAt: NOW - 2 * MS_PER_DAY,
    });
    store.appendEvent(t.id, 'tool_call', { tool: 'bash' }, NOW - 2 * MS_PER_DAY);
    store.appendEvent(
      t.id,
      'status_change',
      { status: 'idle', usage: { input_tokens: 10, output_tokens: 5 } },
      NOW - 1000,
    );

    const rows = store.listStatsEvents(NOW - MS_PER_DAY);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      thread_id: t.id,
      kind: 'status_change',
      provider: 'claude_code',
      model: 'claude-sonnet-4-5',
    });
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'created_at',
      'id',
      'kind',
      'model',
      'payload_json',
      'provider',
      'thread_id',
    ]);
    expect(JSON.stringify(rows)).not.toContain('/Users/alice/private-repo');
  });
});

describe('HTTP /api/stats and /api/summary stats tests', () => {
  const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

  it('enforces auth, widget 403, legacy bearer 200, keyed DPoP 200, invalid days 400, no-store, and no paths on /api/stats', async () => {
    const { workspaceRoot, store, server } = setupStatsServer(NOW);
    const bound = await server.start();
    const baseUrl = `http://${bound.host}:${bound.port}`;

    // Seed thread + usage event (with workspace path & secret in thread title to ensure no leakage)
    const thread = store.insertThread({
      title: 'Inspect sk-ant-secretvalue1234567890',
      provider: 'claude_code',
      cwd: workspaceRoot,
      model: 'claude-sonnet-4-5',
      status: 'running',
      createdAt: NOW - 60_000,
    });
    store.appendEvent(
      thread.id,
      'status_change',
      {
        status: 'idle',
        totalCostUsd: 0.0125,
        usage: {
          input_tokens: 500,
          output_tokens: 200,
          cache_read_input_tokens: 1500,
          cache_creation_input_tokens: 100,
        },
      },
      NOW - 30_000,
    );
    store.appendEvent(thread.id, 'tool_call', { tool: 'bash' }, NOW - 20_000);

    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/stats`);
    expect(unauth.status).toBe(401);

    // 2. Bad bearer token -> 401
    const badBearer = await fetch(`${baseUrl}/api/stats`, {
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(badBearer.status).toBe(401);

    // 3. Widget token -> 403
    const widgetOnly = store.addDevice({ name: 'Widget', widgetOnly: true });
    const widgetRes = await fetch(`${baseUrl}/api/stats`, {
      headers: { Authorization: `Bearer ${widgetOnly.token}` },
    });
    expect(widgetRes.status).toBe(403);

    // 4. Legacy `{}` device -> bearer-only 200
    const legacy = store.addDevice({ name: 'Legacy CLI' });
    const legacyRes = await fetch(`${baseUrl}/api/stats`, {
      headers: { Authorization: `Bearer ${legacy.token}` },
    });
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.headers.get('cache-control')).toBe('no-store');
    const legacyText = await legacyRes.text();
    expect(legacyText).not.toContain(workspaceRoot);
    expect(legacyText).not.toContain('sk-ant-secretvalue1234567890');
    const parsedLegacy = parseStatsResponse(JSON.parse(legacyText));
    expect(parsedLegacy.windowDays).toBe(1);
    expect(parsedLegacy.totals.totalTokens).toBe(2300);
    expect(parsedLegacy.totals.reportedCostUsd).toBe(0.0125);
    expect(parsedLegacy.totals.estimatedCostUsd).toBe(0);
    expect(parsedLegacy.totals.toolCalls).toBe(1);

    // 5. Invalid `days` query params -> 400 bad_request
    for (const badQuery of [
      '?days=0',
      '?days=-1',
      '?days=31',
      '?days=abc',
      '?days=1.5',
      '?days=',
      '?days=1&days=7',
    ]) {
      const badRes = await fetch(`${baseUrl}/api/stats${badQuery}`, {
        headers: { Authorization: `Bearer ${legacy.token}` },
      });
      expect(badRes.status, `Expected 400 for ${badQuery}`).toBe(400);
      const errBody = (await badRes.json()) as { error: string };
      expect(errBody.error).toBe('bad_request');
    }

    // 6. Keyed paired device requires DPoP
    const paired = pairKeyedDevice(store, NOW - 10_000);

    // Widget token from paired device -> 401 without DPoP, 403 with valid DPoP
    const pairedWidgetNoDpop = await fetch(`${baseUrl}/api/stats`, {
      headers: { Authorization: `Bearer ${paired.widgetToken}` },
    });
    expect(pairedWidgetNoDpop.status).toBe(401);
    const pairedWidgetRes = await fetch(`${baseUrl}/api/stats`, {
      headers: {
        Authorization: `Bearer ${paired.widgetToken}`,
        DPoP: makeDpop({
          privateKeyJwk: paired.keyPair.privateJwk,
          publicKeyJwk: paired.keyPair.publicJwk,
          method: 'GET',
          path: '/api/stats',
          accessToken: paired.widgetToken,
          now: NOW,
        }),
      },
    });
    expect(pairedWidgetRes.status).toBe(403);

    // Missing DPoP header -> 401
    const missingDpop = await fetch(`${baseUrl}/api/stats?days=7`, {
      headers: { Authorization: `Bearer ${paired.bearerToken}` },
    });
    expect(missingDpop.status).toBe(401);

    // Wrong path in DPoP signature -> 401
    const wrongPathDpop = makeDpop({
      privateKeyJwk: paired.keyPair.privateJwk,
      publicKeyJwk: paired.keyPair.publicJwk,
      method: 'GET',
      path: '/api/threads',
      accessToken: paired.bearerToken,
      now: NOW,
    });
    const badDpopRes = await fetch(`${baseUrl}/api/stats?days=7`, {
      headers: {
        Authorization: `Bearer ${paired.bearerToken}`,
        DPoP: wrongPathDpop,
      },
    });
    expect(badDpopRes.status).toBe(401);

    // Valid DPoP over `/api/stats?days=7` -> 200
    const validDpop = makeDpop({
      privateKeyJwk: paired.keyPair.privateJwk,
      publicKeyJwk: paired.keyPair.publicJwk,
      method: 'GET',
      path: '/api/stats',
      accessToken: paired.bearerToken,
      now: NOW,
    });
    const okDpopRes = await fetch(`${baseUrl}/api/stats?days=7`, {
      headers: {
        Authorization: `Bearer ${paired.bearerToken}`,
        DPoP: validDpop,
      },
    });
    expect(okDpopRes.status).toBe(200);
    expect(okDpopRes.headers.get('cache-control')).toBe('no-store');
    const parsed7 = parseStatsResponse(await okDpopRes.json());
    expect(parsed7.windowDays).toBe(7);
    expect(parsed7.totals.totalTokens).toBe(2300);
  });

  it('includes today stats in /api/summary for widget token, keeps payload < 1536 bytes, and updates ETag on new usage events', async () => {
    const { workspaceRoot, store, server } = setupStatsServer(NOW);
    const bound = await server.start();
    const baseUrl = `http://${bound.host}:${bound.port}`;

    const paired = pairKeyedDevice(store, NOW - 10_000);

    // Seed many threads (including secrets) to exercise the < 1536 byte item-trimming loop
    const primaryThread = store.insertThread({
      title: 'Main task sk-ant-secretvalue9876543210',
      provider: 'claude_code',
      cwd: workspaceRoot,
      model: 'claude-sonnet-4-5',
      status: 'running',
      createdAt: NOW - 5_000,
    });
    for (let i = 0; i < 20; i++) {
      store.insertThread({
        title: `Background worker thread number ${i} with a reasonably descriptive title`,
        provider: 'codex',
        cwd: workspaceRoot,
        model: 'gpt-5-codex',
        status: 'idle',
        createdAt: NOW - 60_000 - i * 1000,
      });
    }

    store.appendEvent(
      primaryThread.id,
      'status_change',
      {
        status: 'running',
        totalCostUsd: 0.02,
        usage: {
          input_tokens: 1000,
          output_tokens: 500,
          cache_read_input_tokens: 1000,
        },
      },
      NOW - 2_000,
    );

    // Widget token accesses /api/summary with DPoP (keyed device still requires proof)
    const widgetDpop = () =>
      makeDpop({
        privateKeyJwk: paired.keyPair.privateJwk,
        publicKeyJwk: paired.keyPair.publicJwk,
        method: 'GET',
        path: '/api/summary',
        accessToken: paired.widgetToken,
        now: NOW,
      });
    const res1 = await fetch(`${baseUrl}/api/summary`, {
      headers: { Authorization: `Bearer ${paired.widgetToken}`, DPoP: widgetDpop() },
    });
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('no-store');
    const etag1 = res1.headers.get('etag');
    expect(etag1).toBeTruthy();

    const text1 = await res1.text();
    expect(Buffer.byteLength(text1, 'utf8')).toBeLessThan(1536);
    expect(text1).not.toContain(workspaceRoot);
    expect(text1).not.toContain('sk-ant-secretvalue9876543210');

    const summary1 = parseSummaryResponse(JSON.parse(text1));
    expect(summary1.stats).toBeDefined();
    expect(summary1.stats?.totalTokens).toBe(2500);
    expect(summary1.stats?.cacheHitRate).toBe(0.5);
    expect(summary1.stats?.totalCostUsd).toBe(0.02);
    expect(summary1.stats?.turns).toBe(1);
    expect(summary1.tokensByDay?.lastDay).toBe(new Date(NOW).toISOString().slice(0, 10));
    expect(summary1.tokensByDay?.totals).toHaveLength(7);
    expect(summary1.tokensByDay?.totals.reduce((a, b) => a + b, 0)).toBe(2500);
    const split = summary1.tokensByDay?.byProvider ?? [];
    expect(split.length).toBeGreaterThan(0);
    summary1.tokensByDay?.totals.forEach((total, day) => {
      expect(split.reduce((sum, row) => sum + row.totals[day]!, 0)).toBe(total);
    });
    // Items were trimmed to stay under 1536 bytes while preserving stats
    expect(summary1.items.length).toBeLessThan(21);
    // No provider/model/tool breakdown keys in summary
    expect('byProvider' in summary1).toBe(false);
    expect('byModel' in summary1).toBe(false);
    expect('byTool' in summary1).toBe(false);

    // Unchanged state -> 304 Not Modified
    const res304 = await fetch(`${baseUrl}/api/summary`, {
      headers: {
        Authorization: `Bearer ${paired.widgetToken}`,
        DPoP: widgetDpop(),
        'If-None-Match': etag1!,
      },
    });
    expect(res304.status).toBe(304);

    // Append a new usage event -> ETag MUST change and return updated totals
    store.appendEvent(
      primaryThread.id,
      'status_change',
      {
        status: 'running',
        totalCostUsd: 0.03,
        usage: {
          input_tokens: 500,
          output_tokens: 250,
          cache_read_input_tokens: 1500,
        },
      },
      NOW - 1_000,
    );

    const res2 = await fetch(`${baseUrl}/api/summary`, {
      headers: {
        Authorization: `Bearer ${paired.widgetToken}`,
        DPoP: widgetDpop(),
        'If-None-Match': etag1!,
      },
    });
    expect(res2.status).toBe(200);
    const etag2 = res2.headers.get('etag');
    expect(etag2).toBeTruthy();
    expect(etag2).not.toBe(etag1);

    const text2 = await res2.text();
    expect(Buffer.byteLength(text2, 'utf8')).toBeLessThan(1536);
    const summary2 = parseSummaryResponse(JSON.parse(text2));
    expect(summary2.stats?.totalTokens).toBe(4750);
    expect(summary2.stats?.totalCostUsd).toBe(0.05);
    expect(summary2.stats?.turns).toBe(2);
  });
});
