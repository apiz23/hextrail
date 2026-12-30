import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateDeviceKeyPair, signDpopProof } from '@hextrail/crypto';
import { parseStatsResponse, parseSummaryResponse } from '@hextrail/protocol';
import { DashboardUsageSource } from '../dashboard-usage.js';
import { DaemonServer } from '../server.js';
import { buildStatsResponse } from '../stats.js';
import { DaemonStore } from '../store.js';
import { Supervisor } from '../supervisor.js';

const NOW = Date.UTC(2026, 11, 30, 12);
const HOUR = 3_600_000;
const NONE = new Set<string>();

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'agentd-dashboard-test-'));
  dbPath = path.join(dir, 'hextrail.db');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function seed(): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE hx_traces (
      id TEXT PRIMARY KEY, external_trace_id TEXT, name TEXT, provider TEXT, status TEXT,
      started_at TEXT, metadata TEXT, total_input_tokens INTEGER, total_output_tokens INTEGER,
      total_cache_read_tokens INTEGER, total_cache_write_tokens INTEGER, total_cost_usd REAL);
    CREATE TABLE hx_spans (id TEXT, trace_id TEXT, kind TEXT, status TEXT, attributes TEXT);
  `);
  const trace = db.prepare('INSERT INTO hx_traces VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();
  const breakdown = {
    'claude-opus-5-6': {
      calls: 3, inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 100, costUsd: 1.5,
    },
    'claude-haiku-5-5': {
      calls: 1, inputTokens: 200, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5,
    },
  };
  trace.run('t1', 'local_claude_sess-1', 'SECRET TITLE', 'claude', 'ok', at(1),
    JSON.stringify({ workspace: '/secret/path', toolCalls: 9, modelBreakdown: JSON.stringify(breakdown) }),
    1200, 60, 800, 100, 2);
  trace.run('t2', 'sdk-trace', 'n', 'antigravity', 'error', at(2),
    JSON.stringify({ model: 'gemini-4' }), 500, 5, 0, 0, 0);
  trace.run('t3', 'local_claude_old', 'n', 'claude', 'ok', at(72), '{}', 7000, 0, 0, 0, 7);
  const span = db.prepare('INSERT INTO hx_spans VALUES (?,?,?,?,?)');
  span.run('s1', 't1', 'tool', 'ok', '{"tool":"Bash"}');
  span.run('s2', 't1', 'tool', 'error', '{"tool":"Bash"}');
  span.run('s3', 't2', 'tool', 'ok', '{"tool":"Read"}');
  span.run('s4', 't2', 'llm', 'ok', '{}');
  db.close();
}

describe('DashboardUsageSource', () => {
  it('reads per-model usage inside the window and removes cache from input', () => {
    seed();
    const result = new DashboardUsageSource(dbPath).read(NOW - 24 * HOUR, NONE);

    expect(result.usage).toHaveLength(3);
    expect(result.usage[0]).toMatchObject({
      provider: 'claude', model: 'claude-opus-5-6', inputTokens: 100, outputTokens: 50,
      cacheReadTokens: 800, cacheWriteTokens: 100, turns: 3, estimatedCostUsd: 1.5,
    });
    expect(result.toolCalls).toBe(10);
    expect(result.errors).toBe(1);
    expect(result.tools).toContainEqual({ tool: 'Bash', calls: 2, errors: 1 });
    expect(JSON.stringify(result)).not.toMatch(/secret/i);
  });

  it('skips sessions that agentd already counts', () => {
    seed();
    const result = new DashboardUsageSource(dbPath).read(NOW - 24 * HOUR, new Set(['sess-1']));
    expect(result.usage.map((r) => r.model)).toEqual(['gemini-4']);
    expect(result.toolCalls).toBe(1);
  });

  it('adds nothing for a missing or invalid file, and warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = new DashboardUsageSource(dbPath);
    expect(source.read(0, NONE).usage).toEqual([]);
    expect(warn).not.toHaveBeenCalled();

    writeFileSync(dbPath, 'not a database, just some text that is long enough to be read');
    expect(source.read(0, NONE).usage).toEqual([]);
    expect(source.read(0, NONE).usage).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('merges into a protocol-valid stats response', () => {
    seed();
    const imported = new DashboardUsageSource(dbPath).read(NOW - 24 * HOUR, NONE);
    const stats = parseStatsResponse(
      buildStatsResponse({ events: [], threads: [], now: NOW, windowDays: 1, imported }),
    );
    // Equal to the dashboard: input (cache included) + output.
    expect(stats.totals.totalTokens).toBe(1200 + 60 + 500 + 5);
    expect(stats.totals.totalCostUsd).toBe(2);
    expect(stats.byProvider.map((r) => r.provider)).toEqual(['claude_code', 'shell']);
    expect(stats.unpricedModels).toEqual(['gemini-4']);
    expect(stats.daily.at(-1)?.totalTokens).toBe(1765);
  });
});

it('serves imported usage from /api/stats and /api/summary', async () => {
  seed();
  const store = new DaemonStore(':memory:');
  const supervisor = new Supervisor({ store, workspaceRoots: [dir] });
  const server = new DaemonServer({
    store, supervisor, host: '127.0.0.1', port: 0, now: () => NOW,
    dashboardUsage: new DashboardUsageSource(dbPath),
  });
  try {
    const { port } = await server.start();
    const kp = generateDeviceKeyPair();
    const { token, widgetToken } = store.addDevice({
      name: 'Phone', publicKeyJwk: JSON.stringify(kp.publicJwk),
    });
    const get = async (route: string, accessToken: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          DPoP: signDpopProof({
            privateJwk: kp.privateJwk, publicJwk: kp.publicJwk,
            htm: 'GET', htu: route.split('?')[0]!, accessToken, iat: NOW,
          }),
        },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as unknown;
    };
    const stats = parseStatsResponse(await get('/api/stats?days=7', token));
    expect(stats.totals.totalTokens).toBe(8765);
    const summary = parseSummaryResponse(await get('/api/summary', widgetToken));
    expect(summary.stats?.totalTokens).toBe(1765);
    expect(summary.tokensByDay?.totals.reduce((a, b) => a + b, 0)).toBe(8765);
    expect(summary.counts.running).toBe(0);
  } finally {
    supervisor.stopAll();
    await server.stop();
    store.close();
  }
});
