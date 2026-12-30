import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Token usage of one model within one session imported by the web dashboard. */
export interface ImportedUsageRow {
  /** Raw dashboard provider label, e.g. `claude` or `antigravity`. */
  provider: string;
  model: string | null;
  /** Session start. The dashboard also attributes a whole session to its start. */
  startedAt: number;
  /** Input tokens excluding cache reads and writes. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  turns: number;
  estimatedCostUsd: number;
}

export interface ImportedUsage {
  usage: ImportedUsageRow[];
  tools: Array<{ tool: string; calls: number; errors: number }>;
  toolCalls: number;
  errors: number;
}

export interface DashboardUsageReader {
  /**
   * Usage of sessions started at or after `sinceMs`. Sessions in
   * `excludeSessionIds` are skipped because `agentd` already counts them.
   */
  read(sinceMs: number, excludeSessionIds: ReadonlySet<string>): ImportedUsage;
}

interface TraceRow {
  id: string;
  external_trace_id: string;
  provider: string | null;
  status: string;
  started_at: string;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  model: unknown;
  turns: unknown;
  tool_calls: unknown;
  breakdown: string | null;
}

/** Same lookup as the web app, minus its working-directory candidate. */
export function defaultDashboardDbPath(): string {
  return (
    process.env['HEXTRAIL_DB_PATH']?.trim() ||
    process.env['HEXTRAIL_SQLITE_PATH']?.trim() ||
    path.join(os.homedir(), '.hextrail', 'hextrail.db')
  );
}

/**
 * Reads usage aggregates from the web dashboard's SQLite file.
 *
 * The file is opened read-only for each call, so a dashboard that starts later
 * is picked up. Only counts, costs, model names and tool names are selected;
 * trace names, workspaces and span content are never read.
 */
export class DashboardUsageSource implements DashboardUsageReader {
  private warned = false;

  constructor(private readonly dbPath: string) {}

  read(sinceMs: number, excludeSessionIds: ReadonlySet<string>): ImportedUsage {
    if (!existsSync(this.dbPath)) return emptyUsage();

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(this.dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 1000');
      return readUsage(db, sinceMs, excludeSessionIds);
    } catch (err) {
      // Stats must keep working without the dashboard, so report once and go on.
      if (!this.warned) {
        this.warned = true;
        console.warn(
          `Dashboard usage unavailable (${this.dbPath}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return emptyUsage();
    } finally {
      db?.close();
    }
  }
}

function readUsage(
  db: DatabaseSync,
  sinceMs: number,
  excludeSessionIds: ReadonlySet<string>,
): ImportedUsage {
  const since = new Date(Math.max(0, sinceMs)).toISOString();
  const traces = db
    .prepare(
      `SELECT
         id, external_trace_id, provider, status, started_at,
         total_input_tokens AS input,
         total_output_tokens AS output,
         total_cache_read_tokens AS cache_read,
         total_cache_write_tokens AS cache_write,
         total_cost_usd AS cost,
         json_extract(metadata, '$.model') AS model,
         json_extract(metadata, '$.llmTurns') AS turns,
         json_extract(metadata, '$.toolCalls') AS tool_calls,
         json_extract(metadata, '$.modelBreakdown') AS breakdown
       FROM hx_traces
       WHERE started_at >= ?`,
    )
    .all(since) as unknown as TraceRow[];
  const toolRows = db
    .prepare(
      `SELECT
         s.trace_id AS trace_id,
         COALESCE(json_extract(s.attributes, '$.tool'), 'unknown') AS tool,
         COUNT(*) AS calls,
         SUM(s.status = 'error') AS errors
       FROM hx_traces t
       JOIN hx_spans s ON s.trace_id = t.id
       WHERE t.started_at >= ? AND s.kind = 'tool'
       GROUP BY 1, 2`,
    )
    .all(since) as unknown as Array<{
    trace_id: string;
    tool: unknown;
    calls: number;
    errors: number;
  }>;

  const result = emptyUsage();
  const spanToolCalls = new Map<string, number>();
  for (const row of toolRows) {
    spanToolCalls.set(row.trace_id, (spanToolCalls.get(row.trace_id) ?? 0) + row.calls);
  }

  const included = new Set<string>();
  for (const trace of traces) {
    // Imported sessions are named `local_<provider>_<session id>`.
    const sessionId = trace.external_trace_id.replace(/^local_[^_]+_/, '');
    const startedAt = Date.parse(trace.started_at);
    if (excludeSessionIds.has(sessionId) || !Number.isFinite(startedAt)) continue;

    included.add(trace.id);
    result.usage.push(...usageRows(trace, startedAt));
    // Long sessions store only some tool spans, so prefer the recorded total.
    result.toolCalls +=
      typeof trace.tool_calls === 'number'
        ? count(trace.tool_calls)
        : (spanToolCalls.get(trace.id) ?? 0);
    if (trace.status === 'error') result.errors += 1;
  }

  const tools = new Map<string, { calls: number; errors: number }>();
  for (const row of toolRows) {
    if (!included.has(row.trace_id)) continue;
    const name = String(row.tool);
    const entry = tools.get(name) ?? { calls: 0, errors: 0 };
    entry.calls += row.calls;
    entry.errors += row.errors;
    tools.set(name, entry);
  }
  result.tools = Array.from(tools, ([tool, counts]) => ({ tool, ...counts }));
  return result;
}

/** One row per model when the stored breakdown is complete, else one per session. */
function usageRows(trace: TraceRow, startedAt: number): ImportedUsageRow[] {
  const provider = trace.provider ?? 'unknown';
  const buckets = parseBreakdown(trace.breakdown);
  const complete =
    buckets.length > 0 &&
    buckets.reduce((sum, [, b]) => sum + count(b['inputTokens']), 0) === count(trace.input) &&
    buckets.reduce((sum, [, b]) => sum + count(b['outputTokens']), 0) === count(trace.output);

  const rows = complete
    ? buckets.map(([model, b]) =>
        toRow(provider, model, startedAt, {
          input: b['inputTokens'],
          output: b['outputTokens'],
          cacheRead: b['cacheReadTokens'],
          cacheWrite: b['cacheWriteTokens'],
          turns: b['calls'],
          cost: b['costUsd'],
        }),
      )
    : [
        toRow(provider, typeof trace.model === 'string' ? trace.model : null, startedAt, {
          input: trace.input,
          output: trace.output,
          cacheRead: trace.cache_read,
          cacheWrite: trace.cache_write,
          turns: trace.turns ?? 1,
          cost: trace.cost,
        }),
      ];

  return rows.filter(
    (r) =>
      r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens > 0 ||
      r.estimatedCostUsd > 0,
  );
}

function toRow(
  provider: string,
  model: string | null,
  startedAt: number,
  raw: Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'turns' | 'cost', unknown>,
): ImportedUsageRow {
  const cacheReadTokens = count(raw.cacheRead);
  const cacheWriteTokens = count(raw.cacheWrite);
  return {
    provider,
    model,
    startedAt,
    // The dashboard stores input tokens with cache reads and writes included.
    inputTokens: Math.max(0, count(raw.input) - cacheReadTokens - cacheWriteTokens),
    outputTokens: count(raw.output),
    cacheReadTokens,
    cacheWriteTokens,
    turns: count(raw.turns),
    estimatedCostUsd: nonNegative(raw.cost),
  };
}

function parseBreakdown(raw: string | null): Array<[string, Record<string, unknown>]> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    return Object.entries(parsed).filter(
      (entry): entry is [string, Record<string, unknown>] =>
        entry[1] !== null && typeof entry[1] === 'object',
    );
  } catch {
    return [];
  }
}

function emptyUsage(): ImportedUsage {
  return { usage: [], tools: [], toolCalls: 0, errors: 0 };
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function count(value: unknown): number {
  return Math.floor(nonNegative(value));
}
