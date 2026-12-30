import "server-only";

import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";

import type { SessionUser } from "@/lib/auth/session";
import {
  estimateCostWithOverrides,
  readSyncedCost,
  getAllSettings,
  getDb,
  parseJsonSafe,
  sqlInPlaceholders,
} from "@/lib/db";
import {
  mapTraceDetail,
  mapTraceRow,
  type SpanRow,
  type TraceRow,
} from "@/lib/queries/mappers";
import type {
  ActivityPoint,
  AgentLatencyPoint,
  ModelUsagePoint,
  OverviewStats,
  Page,
  ProjectSummary,
  ProviderUsagePoint,
  QueryResult,
  SkillUsagePoint,
  SpanKind,
  SpanKindPoint,
  StatusBreakdownPoint,
  ToolLeaderboardPoint,
  TraceDetail,
  TraceListItem,
  TraceStatus,
} from "@/lib/queries/types";
import { TRACE_TOTAL_TOKENS_SQL } from "@/lib/tokens";

/**
 * Direct SQLite read/write queries for the dashboard.
 *
 * AUTHORIZATION MODEL
 *   Every function takes the authenticated `SessionUser` as its first argument
 *   and constrains all reads and writes to projects owned by `user.id`. A row
 *   belonging to another user matches zero rows and surfaces as `not_found`.
 */

/** Hard cap on rows per page, regardless of what the caller asks for. */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;

export function clampPageSize(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return DEFAULT_PAGE_SIZE;
  }
  const floored = Math.floor(requested);
  if (floored < 1) return 1;
  return Math.min(floored, MAX_PAGE_SIZE);
}

export interface Cursor {
  startedAt: string;
  id: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(
    JSON.stringify([cursor.startedAt, cursor.id]),
    "utf8",
  ).toString("base64url");
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [startedAt, id] = parsed as [unknown, unknown];
    if (typeof startedAt !== "string" || typeof id !== "string") return null;
    if (!startedAt || !id) return null;
    if (!Number.isFinite(Date.parse(startedAt))) return null;
    return { startedAt, id };
  } catch {
    return null;
  }
}

function databaseError(message: string) {
  return { ok: false as const, error: { kind: "database" as const, message } };
}

function unauthorizedError() {
  return {
    ok: false as const,
    error: { kind: "unauthorized" as const, message: "Not signed in." },
  };
}

function notFoundError(message: string) {
  return { ok: false as const, error: { kind: "not_found" as const, message } };
}

async function resolveScope(
  user: SessionUser,
  projectId: string | null | undefined,
): Promise<QueryResult<string[]>> {
  if (!user?.id) return unauthorizedError();

  if (projectId) {
    const owned = await ownedProject(user, projectId);
    if (!owned.ok) return owned;
    if (!owned.data) return { ok: true, data: [] };
    return { ok: true, data: [owned.data.id] };
  }

  return ownedProjectIds(user);
}

/** Project ids owned by this user. */
export async function ownedProjectIds(
  user: SessionUser,
): Promise<QueryResult<string[]>> {
  if (!user?.id) return unauthorizedError();

  try {
    const db = getDb();
    const rows = db
      .prepare(`SELECT id FROM hx_projects WHERE owner_id = ?`)
      .all(user.id) as { id: string }[];
    return { ok: true, data: rows.map((row) => row.id) };
  } catch {
    return databaseError("Could not load projects.");
  }
}

/** Resolves a project the user owns, or null. */
export async function ownedProject(
  user: SessionUser,
  projectId: string,
): Promise<QueryResult<{ id: string; name: string } | null>> {
  if (!user?.id) return unauthorizedError();

  try {
    const db = getDb();
    const row = db
      .prepare(`SELECT id, name FROM hx_projects WHERE owner_id = ? AND id = ?`)
      .get(user.id, projectId) as { id: string; name: string } | undefined;
    return { ok: true, data: row ?? null };
  } catch {
    return databaseError("Could not load the project.");
  }
}

/** All projects owned by the user, with trace counts and last activity. */
export async function listProjects(
  user: SessionUser,
): Promise<QueryResult<ProjectSummary[]>> {
  if (!user?.id) return unauthorizedError();

  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT
           p.id,
           p.name,
           p.description,
           p.created_at,
           COUNT(t.id) AS trace_count,
           MAX(t.started_at) AS last_trace_at
         FROM hx_projects p
         LEFT JOIN hx_traces t ON t.project_id = p.id
         WHERE p.owner_id = ?
         GROUP BY p.id
         ORDER BY p.created_at ASC`,
      )
      .all(user.id) as {
        id: string;
        name: string;
        description: string | null;
        created_at: string;
        trace_count: number;
        last_trace_at: string | null;
      }[];

    return {
      ok: true,
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        createdAt: row.created_at,
        traceCount: Number(row.trace_count ?? 0),
        lastTraceAt: row.last_trace_at ?? null,
      })),
    };
  } catch {
    return databaseError("Could not load projects.");
  }
}

/** Creates a project owned by the signed-in user. */
export async function createProject(
  user: SessionUser,
  input: { name: string; description?: string | null },
): Promise<QueryResult<ProjectSummary>> {
  if (!user?.id) return unauthorizedError();

  try {
    const db = getDb();
    const id = randomUUID();
    const name = input.name.trim();
    const description = input.description?.trim() || null;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO hx_projects (
        id, owner_id, name, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, user.id, name, description, now, now);

    return {
      ok: true,
      data: {
        id,
        name,
        description,
        createdAt: now,
        traceCount: 0,
        lastTraceAt: null,
      },
    };
  } catch {
    return databaseError("Could not create project.");
  }
}

/** Renames (and optionally updates the description of) an owned project. */
export async function renameProject(
  user: SessionUser,
  projectId: string,
  input: { name: string; description?: string | null },
): Promise<QueryResult<ProjectSummary>> {
  if (!user?.id) return unauthorizedError();
  if (!isUuid(projectId)) return notFoundError("Project not found.");

  try {
    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id, description FROM hx_projects WHERE id = ? AND owner_id = ?`,
      )
      .get(projectId, user.id) as
      | { id: string; description: string | null }
      | undefined;

    if (!existing) return notFoundError("Project not found.");

    const nextName = input.name.trim();
    const nextDescription =
      input.description !== undefined
        ? input.description?.trim() || null
        : existing.description;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE hx_projects
       SET name = ?, description = ?, updated_at = ?
       WHERE id = ? AND owner_id = ?`,
    ).run(nextName, nextDescription, now, projectId, user.id);

    const row = db
      .prepare(
        `SELECT
           p.id,
           p.name,
           p.description,
           p.created_at,
           COUNT(t.id) AS trace_count,
           MAX(t.started_at) AS last_trace_at
         FROM hx_projects p
         LEFT JOIN hx_traces t ON t.project_id = p.id
         WHERE p.id = ? AND p.owner_id = ?
         GROUP BY p.id`,
      )
      .get(projectId, user.id) as {
      id: string;
      name: string;
      description: string | null;
      created_at: string;
      trace_count: number;
      last_trace_at: string | null;
    };

    return {
      ok: true,
      data: {
        id: row.id,
        name: row.name,
        description: row.description,
        createdAt: row.created_at,
        traceCount: Number(row.trace_count ?? 0),
        lastTraceAt: row.last_trace_at ?? null,
      },
    };
  } catch {
    return databaseError("Could not update project.");
  }
}

/** Deletes an owned project (cascading traces, spans, and API keys). */
export async function deleteProject(
  user: SessionUser,
  projectId: string,
): Promise<QueryResult<{ id: string }>> {
  if (!user?.id) return unauthorizedError();
  if (!isUuid(projectId)) return notFoundError("Project not found.");

  try {
    const db = getDb();
    const result = db
      .prepare(`DELETE FROM hx_projects WHERE id = ? AND owner_id = ?`)
      .run(projectId, user.id);

    if (Number(result.changes ?? 0) === 0) {
      return notFoundError("Project not found.");
    }
    return { ok: true, data: { id: projectId } };
  } catch {
    return databaseError("Could not delete project.");
  }
}

export interface ListTracesParams {
  projectId: string | null;
  limit?: number;
  cursor?: string;
  status?: "ok" | "error" | "running";
  /** Case-insensitive substring match against name and external trace id. */
  query?: string;
  /** Only traces started at or after this ISO timestamp. */
  since?: string;
  /** Optional provider filter (e.g. "claude", "codex", "antigravity"). */
  provider?: string;
  /** Optional model substring filter against span attributes. */
  model?: string;
  /** When true, only return traces with >= 20 spans. */
  loopsOnly?: boolean;
}

function buildTraceFilterWhere(
  scope: readonly string[],
  params: {
    status?: TraceStatus;
    since?: string;
    query?: string;
    provider?: string;
    model?: string;
    loopsOnly?: boolean;
  },
): { whereSql: string; sqlParams: SQLInputValue[] } {
  const clauses: string[] = [`t.project_id IN (${sqlInPlaceholders(scope)})`];
  const sqlParams: SQLInputValue[] = [...scope];

  if (params.status) {
    clauses.push(`t.status = ?`);
    sqlParams.push(params.status);
  }
  if (params.since) {
    clauses.push(`t.started_at >= ?`);
    sqlParams.push(params.since);
  }
  if (params.query) {
    const needle = params.query.trim().slice(0, 100);
    if (needle) {
      const pattern = `%${needle.toLowerCase()}%`;
      clauses.push(
        `(LOWER(t.name) LIKE ? OR LOWER(t.external_trace_id) LIKE ?)`,
      );
      sqlParams.push(pattern, pattern);
    }
  }
  if (params.provider) {
    const provider = params.provider.trim().toLowerCase();
    const resolvedProviderExpr = `LOWER(COALESCE(NULLIF(TRIM(t.provider), ''), NULLIF(TRIM(json_extract(t.metadata, '$.provider')), ''), ''))`;
    if (provider === "sdk") {
      clauses.push(
        `${resolvedProviderExpr} IN ('sdk', 'otlp', 'custom', '')`,
      );
    } else if (provider === "claude" || provider === "claude-code") {
      clauses.push(
        `${resolvedProviderExpr} IN ('claude', 'claude-code')`,
      );
    } else if (provider) {
      clauses.push(
        `(LOWER(COALESCE(t.provider, '')) = ? OR LOWER(COALESCE(json_extract(t.metadata, '$.provider'), '')) = ?)`,
      );
      sqlParams.push(provider, provider);
    }
  }
  if (params.model) {
    const model = params.model.trim().toLowerCase();
    if (model) {
      clauses.push(
        `EXISTS (
           SELECT 1 FROM hx_spans s
           WHERE s.trace_id = t.id
             AND LOWER(COALESCE(json_extract(s.attributes, '$.model'), '')) LIKE ?
         )`,
      );
      sqlParams.push(`%${model}%`);
    }
  }
  if (params.loopsOnly) {
    clauses.push(
      `(SELECT COUNT(*) FROM hx_spans s WHERE s.trace_id = t.id) >= 20`,
    );
  }

  return { whereSql: clauses.join(" AND "), sqlParams };
}

/**
 * Paginated trace list, newest first, with exact SQL total count.
 */
export async function listTraces(
  user: SessionUser,
  params: ListTracesParams,
): Promise<QueryResult<Page<TraceListItem>>> {
  if (!user?.id) return unauthorizedError();

  const limit = clampPageSize(params.limit);
  const cursor = decodeCursor(params.cursor);

  const scopeResult = await resolveScope(user, params.projectId);
  if (!scopeResult.ok) return scopeResult;
  const scope = scopeResult.data;

  if (scope.length === 0) {
    return {
      ok: true,
      data: { items: [], total: 0, nextCursor: null, hasMore: false },
    };
  }

  try {
    const db = getDb();
    const { whereSql, sqlParams } = buildTraceFilterWhere(scope, params);

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM hx_traces t WHERE ${whereSql}`)
      .get(...sqlParams) as { total: number } | undefined;
    const total = Number(countRow?.total ?? 0);

    const pageClauses = [whereSql];
    const pageParams: SQLInputValue[] = [...sqlParams];

    if (cursor) {
      pageClauses.push(
        `(t.started_at < ? OR (t.started_at = ? AND t.id < ?))`,
      );
      pageParams.push(cursor.startedAt, cursor.startedAt, cursor.id);
    }

    const rows = db
      .prepare(
        `SELECT
           t.id,
           t.project_id,
           t.external_trace_id,
           t.name,
           t.status,
           t.started_at,
           t.ended_at,
           t.environment,
           t.provider,
           t.total_input_tokens,
           t.total_output_tokens,
           t.total_cache_read_tokens,
           t.total_cache_write_tokens,
           t.total_cost_usd,
           t.skills_used,
           p.name AS project_name,
           (SELECT COUNT(*) FROM hx_spans s WHERE s.trace_id = t.id) AS span_count
         FROM hx_traces t
         LEFT JOIN hx_projects p ON p.id = t.project_id
         WHERE ${pageClauses.join(" AND ")}
         ORDER BY t.started_at DESC, t.id DESC
         LIMIT ?`,
      )
      .all(...pageParams, limit + 1) as unknown as TraceRow[];

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = page.map(mapTraceRow);

    const last = items.at(-1);
    const nextCursor =
      hasMore && last
        ? encodeCursor({ startedAt: last.startedAt, id: last.id })
        : null;

    return { ok: true, data: { items, total, nextCursor, hasMore } };
  } catch {
    return databaseError("Could not load traces.");
  }
}

/** A single trace with its spans. */
export async function getTrace(
  user: SessionUser,
  traceId: string,
): Promise<QueryResult<TraceDetail>> {
  if (!user?.id) return unauthorizedError();
  if (!isUuid(traceId)) return notFoundError("Trace not found.");

  try {
    const db = getDb();
    const trace = db
      .prepare(
        `SELECT
           t.id,
           t.project_id,
           t.external_trace_id,
           t.name,
           t.status,
           t.started_at,
           t.ended_at,
           t.environment,
           t.metadata,
           t.provider,
           t.total_input_tokens,
           t.total_output_tokens,
           t.total_cache_read_tokens,
           t.total_cache_write_tokens,
           t.total_cost_usd,
           t.skills_used,
           p.name AS project_name,
           p.owner_id AS project_owner_id
         FROM hx_traces t
         LEFT JOIN hx_projects p ON p.id = t.project_id
         WHERE t.id = ?`,
      )
      .get(traceId) as (TraceRow & { project_owner_id: string | null }) | undefined;

    if (!trace || trace.project_owner_id !== user.id) {
      return notFoundError("Trace not found.");
    }

    const spans = db
      .prepare(
        `SELECT
           id, external_span_id, parent_external_span_id, name, kind, status,
           started_at, ended_at, attributes, error
         FROM hx_spans
         WHERE trace_id = ?
         ORDER BY started_at ASC, id ASC`,
      )
      .all(trace.id) as unknown as SpanRow[];

    return { ok: true, data: mapTraceDetail(trace, spans) };
  } catch {
    return databaseError("Could not load the trace.");
  }
}

export interface OverviewAggregates {
  stats: OverviewStats;
  p95LatencyMs: number;
  totalSpans: number;
  loopingTraceCount: number;
  statusBreakdown: StatusBreakdownPoint[];
  agentLatency: AgentLatencyPoint[];
}

/**
 * Full-window SQL aggregates across ALL matching traces (no 100-trace cap).
 */
export async function getOverviewAggregates(
  user: SessionUser,
  params: { projectId: string | null; since?: string },
): Promise<QueryResult<OverviewAggregates>> {
  if (!user?.id) return unauthorizedError();

  const scopeResult = await resolveScope(user, params.projectId);
  if (!scopeResult.ok) return scopeResult;
  const scope = scopeResult.data;

  if (scope.length === 0) {
    return {
      ok: true,
      data: {
        stats: {
          totalTraces: 0,
          errorCount: 0,
          errorRate: 0,
          avgLatencyMs: 0,
          activeProjects: 0,
        },
        p95LatencyMs: 0,
        totalSpans: 0,
        loopingTraceCount: 0,
        statusBreakdown: [
          { status: "ok", count: 0 },
          { status: "error", count: 0 },
          { status: "running", count: 0 },
        ],
        agentLatency: [],
      },
    };
  }

  try {
    const db = getDb();
    const { whereSql, sqlParams } = buildTraceFilterWhere(scope, {
      since: params.since,
    });

    const agg = db
      .prepare(
        `SELECT
           COUNT(*) AS total_traces,
           SUM(CASE WHEN t.status = 'error' THEN 1 ELSE 0 END) AS error_count,
           SUM(CASE WHEN t.status = 'ok' THEN 1 ELSE 0 END) AS ok_count,
           SUM(CASE WHEN t.status = 'running' THEN 1 ELSE 0 END) AS running_count,
           COUNT(DISTINCT t.project_id) AS active_projects,
           AVG(
             CASE
               WHEN t.ended_at IS NOT NULL
                 AND julianday(t.ended_at) >= julianday(t.started_at)
               THEN (julianday(t.ended_at) - julianday(t.started_at)) * 86400000.0
               ELSE NULL
             END
           ) AS avg_latency_ms
         FROM hx_traces t
         WHERE ${whereSql}`,
      )
      .get(...sqlParams) as {
      total_traces: number;
      error_count: number | null;
      ok_count: number | null;
      running_count: number | null;
      active_projects: number;
      avg_latency_ms: number | null;
    };

    const totalTraces = Number(agg?.total_traces ?? 0);
    const errorCount = Number(agg?.error_count ?? 0);
    const okCount = Number(agg?.ok_count ?? 0);
    const runningCount = Number(agg?.running_count ?? 0);
    const activeProjects = Number(agg?.active_projects ?? 0);
    const avgLatencyMs =
      agg?.avg_latency_ms !== null && agg?.avg_latency_ms !== undefined
        ? Math.round(Number(agg.avg_latency_ms))
        : 0;

    // Exact P95 latency over all ended traces in the window.
    const endedDurations = db
      .prepare(
        `SELECT
           (julianday(t.ended_at) - julianday(t.started_at)) * 86400000.0 AS dur_ms
         FROM hx_traces t
         WHERE ${whereSql}
           AND t.ended_at IS NOT NULL
           AND julianday(t.ended_at) >= julianday(t.started_at)
         ORDER BY dur_ms ASC`,
      )
      .all(...sqlParams) as { dur_ms: number }[];

    let p95LatencyMs = 0;
    if (endedDurations.length > 0) {
      const idx = Math.min(
        Math.floor(endedDurations.length * 0.95),
        endedDurations.length - 1,
      );
      p95LatencyMs = Math.max(0, Math.round(Number(endedDurations[idx].dur_ms)));
    }

    // Total spans & runaway loop count (>= 20 spans) across full window.
    const spanCountRow = db
      .prepare(
        `SELECT COUNT(*) AS total_spans
         FROM hx_spans s
         INNER JOIN hx_traces t ON t.id = s.trace_id
         WHERE ${whereSql}`,
      )
      .get(...sqlParams) as { total_spans: number } | undefined;
    const totalSpans = Number(spanCountRow?.total_spans ?? 0);

    const loopRow = db
      .prepare(
        `SELECT COUNT(*) AS loop_count
         FROM (
           SELECT s.trace_id
           FROM hx_spans s
           INNER JOIN hx_traces t ON t.id = s.trace_id
           WHERE ${whereSql}
           GROUP BY s.trace_id
           HAVING COUNT(*) >= 20
         )`,
      )
      .get(...sqlParams) as { loop_count: number } | undefined;
    const loopingTraceCount = Number(loopRow?.loop_count ?? 0);

    // Top 6 agents by average latency across full window.
    const agentRows = db
      .prepare(
        `SELECT
           t.name,
           COUNT(*) AS count,
           SUM(CASE WHEN t.status = 'error' THEN 1 ELSE 0 END) AS errors,
           AVG(
             CASE
               WHEN t.ended_at IS NOT NULL
                 AND julianday(t.ended_at) >= julianday(t.started_at)
               THEN (julianday(t.ended_at) - julianday(t.started_at)) * 86400000.0
               ELSE 0
             END
           ) AS avg_ms
         FROM hx_traces t
         WHERE ${whereSql}
         GROUP BY t.name
         ORDER BY avg_ms DESC
         LIMIT 6`,
      )
      .all(...sqlParams) as {
      name: string;
      count: number;
      errors: number | null;
      avg_ms: number | null;
    }[];

    const agentLatency: AgentLatencyPoint[] = agentRows.map((row) => ({
      name: row.name,
      avgMs: Math.round(Number(row.avg_ms ?? 0)),
      count: Number(row.count ?? 0),
      errors: Number(row.errors ?? 0),
    }));

    return {
      ok: true,
      data: {
        stats: {
          totalTraces,
          errorCount,
          errorRate: totalTraces > 0 ? errorCount / totalTraces : 0,
          avgLatencyMs,
          activeProjects,
        },
        p95LatencyMs,
        totalSpans,
        loopingTraceCount,
        statusBreakdown: [
          { status: "ok", count: okCount },
          { status: "error", count: errorCount },
          { status: "running", count: runningCount },
        ],
        agentLatency,
      },
    };
  } catch {
    return databaseError("Could not compute overview statistics.");
  }
}

/**
 * Overview metrics for a window using real SQL aggregates across ALL matching
 * traces (no 100-trace cap), paired with the most recent trace page.
 */
export async function getOverviewStats(
  user: SessionUser,
  params: { projectId: string | null; since?: string },
): Promise<QueryResult<{ stats: OverviewStats; traces: TraceListItem[] }>> {
  const [agg, recent] = await Promise.all([
    getOverviewAggregates(user, params),
    listTraces(user, {
      projectId: params.projectId,
      since: params.since,
      limit: MAX_PAGE_SIZE,
    }),
  ]);

  if (!agg.ok) return agg;
  if (!recent.ok) return recent;

  return {
    ok: true,
    data: {
      stats: agg.data.stats,
      traces: recent.data.items,
    },
  };
}

/** Bucketed trace/error counts across the FULL window via direct SQL aggregation. */
export async function getActivity(
  user: SessionUser,
  params: { projectId: string | null; since: string; buckets: number },
): Promise<QueryResult<ActivityPoint[]>> {
  if (!user?.id) return unauthorizedError();

  const buckets = Math.max(1, Math.floor(params.buckets));
  const sinceMs = Date.parse(params.since);
  const windowMs = Math.max(Date.now() - sinceMs, 1);
  const bucketMs = Math.max(Math.floor(windowMs / buckets), 1);

  const points: ActivityPoint[] = Array.from({ length: buckets }, (_, index) => ({
    label: new Date(sinceMs + index * bucketMs).toISOString(),
    traces: 0,
    errors: 0,
    byProvider: {},
  }));

  const scopeResult = await resolveScope(user, params.projectId);
  if (!scopeResult.ok) return scopeResult;
  const scope = scopeResult.data;
  if (scope.length === 0) return { ok: true, data: points };

  try {
    const db = getDb();
    const { whereSql, sqlParams } = buildTraceFilterWhere(scope, {
      since: params.since,
    });

    const rows = db
      .prepare(
        `SELECT
           MIN(
             MAX(
               CAST(((julianday(t.started_at) - julianday(?)) * 86400000.0) / ? AS INTEGER),
               0
             ),
             ?
           ) AS bucket_idx,
           COALESCE(NULLIF(TRIM(t.provider), ''), 'unknown') AS provider,
           COUNT(*) AS traces,
           SUM(CASE WHEN t.status = 'error' THEN 1 ELSE 0 END) AS errors
         FROM hx_traces t
         WHERE ${whereSql}
         GROUP BY bucket_idx, 2`,
      )
      .all(params.since, bucketMs, buckets - 1, ...sqlParams) as {
      bucket_idx: number;
      provider: string;
      traces: number;
      errors: number | null;
    }[];

    for (const row of rows) {
      const idx = Number(row.bucket_idx);
      if (idx >= 0 && idx < points.length) {
        const traces = Number(row.traces ?? 0);
        points[idx].traces += traces;
        points[idx].errors += Number(row.errors ?? 0);
        points[idx].byProvider[row.provider] = traces;
      }
    }

    return { ok: true, data: points };
  } catch {
    return databaseError("Could not load activity series.");
  }
}

export interface ProviderSeriesPoint {
  label: string;
  provider: string;
  traces: number;
  tokens: number;
  costUsd: number;
}

/** Bucketed per-provider usage series across the FULL window via direct SQL aggregation. */
export async function getProviderSeries(
  user: SessionUser,
  params: { projectId: string | null; since: string; buckets: number },
): Promise<QueryResult<ProviderSeriesPoint[]>> {
  if (!user?.id) return unauthorizedError();

  const buckets = Math.max(1, Math.floor(params.buckets));
  const sinceMs = Date.parse(params.since);
  const windowMs = Math.max(Date.now() - sinceMs, 1);
  const bucketMs = Math.max(Math.floor(windowMs / buckets), 1);

  const scopeResult = await resolveScope(user, params.projectId);
  if (!scopeResult.ok) return scopeResult;
  const scope = scopeResult.data;
  if (scope.length === 0) return { ok: true, data: [] };

  try {
    const db = getDb();
    const { whereSql, sqlParams } = buildTraceFilterWhere(scope, {
      since: params.since,
    });

    const rows = db
      .prepare(
        `SELECT
           MIN(
             MAX(
               CAST(((julianday(t.started_at) - julianday(?)) * 86400000.0) / ? AS INTEGER),
               0
             ),
             ?
           ) AS bucket_idx,
           COALESCE(NULLIF(TRIM(t.provider), ''), 'unknown') AS provider,
           COUNT(*) AS traces,
           SUM(
             ${TRACE_TOTAL_TOKENS_SQL}
           ) AS tokens,
           SUM(COALESCE(t.total_cost_usd, 0)) AS cost_usd
         FROM hx_traces t
         WHERE ${whereSql}
         GROUP BY bucket_idx, provider
         ORDER BY bucket_idx ASC, provider ASC`,
      )
      .all(params.since, bucketMs, buckets - 1, ...sqlParams) as {
      bucket_idx: number;
      provider: string;
      traces: number;
      tokens: number | null;
      cost_usd: number | null;
    }[];

    const byBucketProvider = new Map<
      string,
      { traces: number; tokens: number; costUsd: number }
    >();
    const providers = new Set<string>();

    for (const row of rows) {
      const idx = Number(row.bucket_idx);
      if (idx < 0 || idx >= buckets) continue;
      const traces = Number(row.traces ?? 0);
      const tokens = Number(row.tokens ?? 0);
      const costUsd = Number(row.cost_usd ?? 0);
      if (traces <= 0 && tokens <= 0 && costUsd <= 0) continue;

      const provider = row.provider || "unknown";
      providers.add(provider);
      byBucketProvider.set(`${idx}\u0000${provider}`, {
        traces,
        tokens,
        costUsd,
      });
    }

    // Emit a dense grid so empty buckets stay on the time axis (a sparse
    // series draws a misleading ramp between active buckets).
    const points: ProviderSeriesPoint[] = [];
    for (let idx = 0; idx < buckets; idx += 1) {
      const label = new Date(sinceMs + idx * bucketMs).toISOString();
      for (const provider of providers) {
        const value = byBucketProvider.get(`${idx}\u0000${provider}`);
        points.push({
          label,
          provider,
          traces: value?.traces ?? 0,
          tokens: value?.tokens ?? 0,
          costUsd: value?.costUsd ?? 0,
        });
      }
    }

    return { ok: true, data: points };
  } catch {
    return databaseError("Could not load provider series.");
  }
}

function readNumber(
  obj: Record<string, unknown>,
  keys: readonly string[],
): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  return 0;
}

export interface SpanAnalyticsResult {
  spanKinds: SpanKindPoint[];
  modelUsage: ModelUsagePoint[];
  providerUsage: ProviderUsagePoint[];
  toolLeaderboard: ToolLeaderboardPoint[];
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCostUsd: number;
  todayCostUsd: number;
}

function emptySpanAnalytics(): SpanAnalyticsResult {
  return {
    spanKinds: [],
    modelUsage: [],
    providerUsage: [],
    toolLeaderboard: [],
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalCostUsd: 0,
    todayCostUsd: 0,
  };
}

interface RawSpanAnalyticsRow {
  trace_id: string;
  trace_provider: string | null;
  trace_metadata: string | null;
  name: string;
  kind: SpanKind;
  status: string;
  started_at: string;
  ended_at: string | null;
  attributes: string | null;
}

/**
 * Full-window span analytics (span kinds, models, providers, cache tokens,
 * costs, today's cost, and tool leaderboard) via direct SQLite.
 *
 * Accepts either `(user, { projectId, since })` (full SQL window, recommended)
 * or `(traceIds)` for explicit trace-set fallback.
 */
export async function getSpanAnalytics(
  user: SessionUser,
  params: { projectId: string | null; since?: string },
): Promise<QueryResult<SpanAnalyticsResult>>;
export async function getSpanAnalytics(
  traceIds: readonly string[],
): Promise<QueryResult<SpanAnalyticsResult>>;
export async function getSpanAnalytics(
  userOrTraceIds: SessionUser | readonly string[],
  params?: { projectId: string | null; since?: string },
): Promise<QueryResult<SpanAnalyticsResult>> {
  let rows: RawSpanAnalyticsRow[];
  let customPricing: ReturnType<typeof getAllSettings>["customPricing"];

  try {
    const db = getDb();
    customPricing = getAllSettings(db).customPricing;

    if (Array.isArray(userOrTraceIds)) {
      if (userOrTraceIds.length === 0) {
        return { ok: true, data: emptySpanAnalytics() };
      }
      const placeholders = sqlInPlaceholders(userOrTraceIds);
      rows = db
        .prepare(
          `SELECT
             s.trace_id,
             t.provider AS trace_provider,
             t.metadata AS trace_metadata,
             s.name,
             s.kind,
             s.status,
             s.started_at,
             s.ended_at,
             s.attributes
           FROM hx_spans s
           INNER JOIN hx_traces t ON t.id = s.trace_id
           WHERE s.trace_id IN (${placeholders})`,
        )
        .all(...userOrTraceIds) as unknown as RawSpanAnalyticsRow[];
    } else {
      const user = userOrTraceIds as SessionUser;
      const scopeResult = await resolveScope(user, params?.projectId ?? null);
      if (!scopeResult.ok) return scopeResult;
      const scope = scopeResult.data;
      if (scope.length === 0) {
        return { ok: true, data: emptySpanAnalytics() };
      }

      const { whereSql, sqlParams } = buildTraceFilterWhere(scope, {
        since: params?.since,
      });

      rows = db
        .prepare(
          `SELECT
             s.trace_id,
             t.provider AS trace_provider,
             t.metadata AS trace_metadata,
             s.name,
             s.kind,
             s.status,
             s.started_at,
             s.ended_at,
             s.attributes
           FROM hx_spans s
           INNER JOIN hx_traces t ON t.id = s.trace_id
           WHERE ${whereSql}`,
        )
        .all(...sqlParams) as unknown as RawSpanAnalyticsRow[];
    }
  } catch {
    return databaseError("Could not load span analytics.");
  }

  const kindBuckets = new Map<
    SpanKind,
    {
      count: number;
      totalMs: number;
      timed: number;
      byProvider: Record<string, number>;
    }
  >();
  const modelBuckets = new Map<
    string,
    {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
      tokensByProvider: Map<string, number>;
    }
  >();
  const providerBuckets = new Map<
    string,
    {
      traceIds: Set<string>;
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
    }
  >();
  const toolBuckets = new Map<
    string,
    {
      calls: number;
      errors: number;
      totalMs: number;
      timed: number;
      byProvider: Record<string, number>;
    }
  >();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;
  let todayCostUsd = 0;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayStartMs = startOfToday.getTime();

  for (const row of rows) {
    const entry = kindBuckets.get(row.kind) ?? {
      count: 0,
      totalMs: 0,
      timed: 0,
      byProvider: {},
    };
    entry.count += 1;
    let durMs = -1;
    if (row.ended_at) {
      const dur = Date.parse(row.ended_at) - Date.parse(row.started_at);
      if (Number.isFinite(dur) && dur >= 0) {
        durMs = dur;
        entry.totalMs += dur;
        entry.timed += 1;
      }
    }
    kindBuckets.set(row.kind, entry);

    const attrs = parseJsonSafe<Record<string, unknown>>(row.attributes, {});
    const traceMeta = parseJsonSafe<Record<string, unknown>>(
      row.trace_metadata,
      {},
    );

    const providerLabel =
      (typeof row.trace_provider === "string" && row.trace_provider.trim()
        ? row.trace_provider.trim()
        : null) ??
      (typeof attrs.provider === "string" && attrs.provider.trim()
        ? attrs.provider.trim()
        : null) ??
      (typeof traceMeta.provider === "string" && traceMeta.provider.trim()
        ? traceMeta.provider.trim()
        : null) ??
      "custom";
    entry.byProvider[providerLabel] = (entry.byProvider[providerLabel] ?? 0) + 1;

    const explicitSkill =
      typeof attrs.skill === "string" && attrs.skill.trim()
        ? attrs.skill.trim()
        : null;
    const explicitTool =
      typeof attrs.tool === "string" && attrs.tool.trim()
        ? attrs.tool.trim()
        : null;

    if (
      explicitSkill ||
      explicitTool ||
      row.kind === "tool" ||
      row.kind === "retriever"
    ) {
      const label = explicitSkill
        ? `skill:${explicitSkill}`
        : explicitTool ?? (row.name ? row.name.replace(/^tool\./, "") : "tool");
      const tb = toolBuckets.get(label) ?? {
        calls: 0,
        errors: 0,
        totalMs: 0,
        timed: 0,
        byProvider: {},
      };
      tb.calls += 1;
      tb.byProvider[providerLabel] = (tb.byProvider[providerLabel] ?? 0) + 1;
      if (row.status === "error") tb.errors += 1;
      if (durMs >= 0) {
        tb.totalMs += durMs;
        tb.timed += 1;
      }
      toolBuckets.set(label, tb);
    }

    const rawModel = attrs.model;
    const model =
      typeof rawModel === "string" && rawModel.trim() ? rawModel.trim() : null;
    const inputTokens = readNumber(attrs, [
      "inputTokens",
      "input_tokens",
      "promptTokens",
      "prompt_tokens",
    ]);
    const outputTokens = readNumber(attrs, [
      "outputTokens",
      "output_tokens",
      "completionTokens",
      "completion_tokens",
    ]);
    const cacheReadTokens = readNumber(attrs, [
      "cacheReadTokens",
      "cache_read_tokens",
      "cache_read_input_tokens",
      "cachedTokens",
      "cached_tokens",
    ]);
    const cacheWriteTokens = readNumber(attrs, [
      "cacheWriteTokens",
      "cache_write_tokens",
      "cache_creation_input_tokens",
      "cache_creation_tokens",
    ]);
    const explicitCost =
      typeof attrs.costUsd === "number"
        ? attrs.costUsd
        : typeof attrs.cost_usd === "number"
          ? attrs.cost_usd
          : traceMeta.source === "local-sync"
            ? readSyncedCost(attrs, model, customPricing)
            : null;

    const hasUsage =
      model !== null ||
      inputTokens > 0 ||
      outputTokens > 0 ||
      cacheReadTokens > 0 ||
      cacheWriteTokens > 0 ||
      explicitCost !== null;

    const cost = hasUsage
      ? estimateCostWithOverrides(
          model,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          explicitCost,
          customPricing,
        )
      : 0;

    if (hasUsage) {
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalCacheWriteTokens += cacheWriteTokens;
      totalCostUsd += cost;
      if (Date.parse(row.started_at) >= todayStartMs) {
        todayCostUsd += cost;
      }

      const label = model ?? "unknown";
      const m = modelBuckets.get(label) ?? {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        tokensByProvider: new Map<string, number>(),
      };
      m.calls += 1;
      m.tokensByProvider.set(
        providerLabel,
        (m.tokensByProvider.get(providerLabel) ?? 0) + inputTokens + outputTokens,
      );
      m.inputTokens += inputTokens;
      m.outputTokens += outputTokens;
      m.cacheReadTokens += cacheReadTokens;
      m.cacheWriteTokens += cacheWriteTokens;
      m.costUsd += cost;
      modelBuckets.set(label, m);
    }

    const p = providerBuckets.get(providerLabel) ?? {
      traceIds: new Set<string>(),
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
    };
    p.traceIds.add(row.trace_id);
    p.calls += 1;
    p.inputTokens += inputTokens;
    p.outputTokens += outputTokens;
    p.cacheReadTokens += cacheReadTokens;
    p.cacheWriteTokens += cacheWriteTokens;
    p.costUsd += cost;
    providerBuckets.set(providerLabel, p);
  }

  const spanKinds: SpanKindPoint[] = Array.from(kindBuckets.entries())
    .map(([kind, b]) => ({
      kind,
      count: b.count,
      byProvider: b.byProvider,
      avgMs: b.timed > 0 ? Math.round(b.totalMs / b.timed) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const modelUsage: ModelUsagePoint[] = Array.from(modelBuckets.entries())
    .map(([model, m]) => ({
      model,
      provider:
        [...m.tokensByProvider].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "custom",
      calls: m.calls,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cacheReadTokens: m.cacheReadTokens,
      cacheWriteTokens: m.cacheWriteTokens,
      totalTokens: m.inputTokens + m.outputTokens,
      costUsd: m.costUsd,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 6);

  const providerUsage: ProviderUsagePoint[] = Array.from(
    providerBuckets.entries(),
  )
    .map(([provider, p]) => ({
      provider,
      traces: p.traceIds.size,
      calls: p.calls,
      inputTokens: p.inputTokens,
      outputTokens: p.outputTokens,
      cacheReadTokens: p.cacheReadTokens,
      cacheWriteTokens: p.cacheWriteTokens,
      totalTokens: p.inputTokens + p.outputTokens,
      costUsd: p.costUsd,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.traces - a.traces);

  const toolLeaderboard: ToolLeaderboardPoint[] = Array.from(
    toolBuckets.entries(),
  )
    .map(([name, t]) => ({
      name,
      calls: t.calls,
      byProvider: t.byProvider,
      errors: t.errors,
      avgMs: t.timed > 0 ? Math.round(t.totalMs / t.timed) : 0,
    }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 8);

  return {
    ok: true,
    data: {
      spanKinds,
      modelUsage,
      providerUsage,
      toolLeaderboard,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      totalCostUsd,
      todayCostUsd,
    },
  };
}

/** Skill usage telemetry across all authorized traces/spans in the window. */
export async function getSkillUsageStats(
  user: SessionUser,
  params?: { projectId?: string | null; since?: string },
): Promise<QueryResult<SkillUsagePoint[]>> {
  if (!user?.id) return unauthorizedError();

  const scopeResult = await resolveScope(user, params?.projectId ?? null);
  if (!scopeResult.ok) return scopeResult;
  const scope = scopeResult.data;
  if (scope.length === 0) return { ok: true, data: [] };

  try {
    const db = getDb();
    const { whereSql, sqlParams } = buildTraceFilterWhere(scope, {
      since: params?.since,
    });

    const buckets = new Map<
      string,
      { calls: number; traceIds: Set<string>; errors: number; lastUsedAt: string | null }
    >();

    const recordSkill = (
      skill: string,
      traceId: string,
      startedAt: string,
      isError: boolean,
      countCall: boolean,
    ) => {
      const key = skill.trim();
      if (!key) return;
      const entry = buckets.get(key) ?? {
        calls: 0,
        traceIds: new Set<string>(),
        errors: 0,
        lastUsedAt: null,
      };
      if (countCall) entry.calls += 1;
      entry.traceIds.add(traceId);
      if (isError) entry.errors += 1;
      if (
        !entry.lastUsedAt ||
        Date.parse(startedAt) > Date.parse(entry.lastUsedAt)
      ) {
        entry.lastUsedAt = startedAt;
      }
      buckets.set(key, entry);
    };

    const spanRows = db
      .prepare(
        `SELECT s.trace_id, s.status, s.started_at, s.attributes
         FROM hx_spans s
         INNER JOIN hx_traces t ON t.id = s.trace_id
         WHERE ${whereSql}`,
      )
      .all(...sqlParams) as {
      trace_id: string;
      status: string;
      started_at: string;
      attributes: string | null;
    }[];

    for (const row of spanRows) {
      const attrs = parseJsonSafe<Record<string, unknown>>(row.attributes, {});
      if (typeof attrs.skill === "string" && attrs.skill.trim()) {
        recordSkill(
          attrs.skill,
          row.trace_id,
          row.started_at,
          row.status === "error",
          true,
        );
      }
      if (Array.isArray(attrs.skills)) {
        for (const s of attrs.skills) {
          if (typeof s === "string" && s.trim()) {
            recordSkill(
              s,
              row.trace_id,
              row.started_at,
              row.status === "error",
              true,
            );
          }
        }
      }
    }

    const traceRows = db
      .prepare(
        `SELECT t.id, t.status, t.started_at, t.skills_used
         FROM hx_traces t
         WHERE ${whereSql} AND t.skills_used != '[]'`,
      )
      .all(...sqlParams) as {
      id: string;
      status: string;
      started_at: string;
      skills_used: string | null;
    }[];

    for (const row of traceRows) {
      const list = parseJsonSafe<unknown[]>(row.skills_used, []);
      if (!Array.isArray(list)) continue;
      for (const s of list) {
        if (typeof s === "string" && s.trim()) {
          const existing = buckets.get(s.trim());
          const alreadyTracked = existing?.traceIds.has(row.id) ?? false;
          recordSkill(
            s,
            row.id,
            row.started_at,
            !alreadyTracked && row.status === "error",
            !alreadyTracked,
          );
        }
      }
    }

    const stats: SkillUsagePoint[] = Array.from(buckets.entries())
      .map(([skill, b]) => ({
        skill,
        calls: b.calls,
        traces: b.traceIds.size,
        errors: b.errors,
        lastUsedAt: b.lastUsedAt,
      }))
      .sort((a, b) => b.calls - a.calls || b.traces - a.traces);

    return { ok: true, data: stats };
  } catch {
    return databaseError("Could not load skill usage stats.");
  }
}

/** Deletes a single trace owned by the user (cascades to spans). */
export async function deleteTrace(
  user: SessionUser,
  traceId: string,
): Promise<QueryResult<{ id: string }>> {
  if (!user?.id) return unauthorizedError();
  if (!isUuid(traceId)) return notFoundError("Trace not found.");

  try {
    const db = getDb();
    const trace = db
      .prepare(
        `SELECT t.id, p.owner_id
         FROM hx_traces t
         LEFT JOIN hx_projects p ON p.id = t.project_id
         WHERE t.id = ?`,
      )
      .get(traceId) as { id: string; owner_id: string | null } | undefined;

    if (!trace || trace.owner_id !== user.id) {
      return notFoundError("Trace not found.");
    }

    db.prepare(`DELETE FROM hx_traces WHERE id = ?`).run(trace.id);
    return { ok: true, data: { id: trace.id } };
  } catch {
    return databaseError("Could not delete trace.");
  }
}

/** Clears all traces in an owned project (or across all owned projects). */
export async function clearProjectTraces(
  user: SessionUser,
  projectId: string | null,
): Promise<QueryResult<{ cleared: boolean }>> {
  if (!user?.id) return unauthorizedError();

  let scope: string[];
  if (projectId) {
    const owned = await ownedProject(user, projectId);
    if (!owned.ok) return owned;
    if (!owned.data) return notFoundError("Project not found.");
    scope = [owned.data.id];
  } else {
    const ids = await ownedProjectIds(user);
    if (!ids.ok) return ids;
    scope = ids.data;
  }

  if (scope.length === 0) return { ok: true, data: { cleared: true } };

  try {
    const db = getDb();
    db.prepare(
      `DELETE FROM hx_traces WHERE project_id IN (${sqlInPlaceholders(scope)})`,
    ).run(...scope);
    return { ok: true, data: { cleared: true } };
  } catch {
    return databaseError("Could not clear traces.");
  }
}
