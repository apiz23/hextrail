import "server-only";

import { getServiceClient } from "@/lib/supabase/service";
import type { SessionUser } from "@/lib/auth/session";
import {
  computeOverviewStats,
  mapTraceDetail,
  mapTraceRow,
  type SpanRow,
  type TraceRow,
} from "@/lib/queries/mappers";
import { estimateSpanCostUsd } from "@/lib/queries/pricing";
import type {
  ActivityPoint,
  ModelUsagePoint,
  OverviewStats,
  Page,
  ProjectSummary,
  QueryResult,
  SpanKind,
  SpanKindPoint,
  ToolLeaderboardPoint,
  TraceDetail,
  TraceListItem,
} from "@/lib/queries/types";

/**
 * Read queries for the dashboard.
 *
 * AUTHORIZATION MODEL
 *   Every function here takes the authenticated `SessionUser` as its first
 *   argument. That is not a convenience — it is the whole security model.
 *   RLS on the hx_ tables is default-deny with zero policies and
 *   `auth.uid()` is always NULL, so the database cannot scope a query for us.
 *   Isolation is enforced by these two rules, applied in every function:
 *
 *     1. Resolve the set of project ids owned by the session user.
 *     2. Constrain every trace/span query to that set.
 *
 *   A trace id from another user's project therefore matches zero rows and
 *   surfaces as `not_found` — not as a leak, and not as a 403 that would
 *   confirm the id exists.
 */

/** Hard cap on rows per page, regardless of what the caller asks for. */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;

/**
 * Clamps a requested page size into `[1, MAX_PAGE_SIZE]`.
 * Exported so the UI and tests can assert the same bound.
 */
export function clampPageSize(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return DEFAULT_PAGE_SIZE;
  }
  const floored = Math.floor(requested);
  if (floored < 1) return 1;
  return Math.min(floored, MAX_PAGE_SIZE);
}

export interface Cursor {
  /** ISO timestamp of the last row on the previous page. */
  startedAt: string;
  /** Trace id, the tiebreaker for identical timestamps. */
  id: string;
}

/** Matches the uuid column type, so a malformed id is rejected before the query. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Cursors are opaque base64url of a JSON tuple `[startedAt, id]`.
 *
 * Ordering is `(started_at DESC, id DESC)`, so the tuple is unique across the
 * result set even when two traces share a start time. That is what makes the
 * pagination stable rather than merely usually-correct.
 *
 * JSON rather than a `|`-joined string: a joined form is ambiguous if a field
 * ever contains the separator, and a mis-parsed cursor silently skips rows.
 */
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

/**
 * Project ids owned by this user.
 *
 * This is the single source of truth for isolation. Returns an empty array for
 * a user with no projects, which correctly makes every downstream query match
 * nothing.
 */
export async function ownedProjectIds(
  user: SessionUser,
): Promise<QueryResult<string[]>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from("hx_projects")
    .select("id")
    .eq("owner_id", user.id);

  if (error) return databaseError("Could not load projects.");
  return { ok: true, data: (data ?? []).map((row: { id: string }) => row.id) };
}

/** Resolves a project the user owns, or null. Used to guard every scoped read. */
export async function ownedProject(
  user: SessionUser,
  projectId: string,
): Promise<QueryResult<{ id: string; name: string } | null>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from("hx_projects")
    .select("id, name")
    // owner_id is the authorization predicate. Without it, any project id
    // supplied by the client would resolve.
    .eq("owner_id", user.id)
    .eq("id", projectId)
    .maybeSingle<{ id: string; name: string }>();

  if (error) return databaseError("Could not load the project.");
  return { ok: true, data: data ?? null };
}

/** All projects owned by the user, with trace counts and last activity. */
export async function listProjects(
  user: SessionUser,
): Promise<QueryResult<ProjectSummary[]>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  const supabase = getServiceClient() as unknown as {
    rawDb?: {
      prepare: (sql: string) => {
        all: (...args: unknown[]) => unknown[];
      };
    };
    from: ReturnType<typeof getServiceClient>["from"];
  };

  // Fast SQLite path: single GROUP BY aggregate instead of loading every trace row.
  if (supabase.rawDb) {
    try {
      const rows = supabase.rawDb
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

  const client = getServiceClient();
  const { data, error } = await client
    .from("hx_projects")
    .select(
      "id, name, description, created_at, hx_traces(id, started_at)",
    )
    .eq("owner_id", user.id)
    .order("created_at", { ascending: true });

  if (error) return databaseError("Could not load projects.");

  interface ProjectRow {
    id: string;
    name: string;
    description: string | null;
    created_at: string;
    hx_traces: { started_at: string }[] | null;
  }

  const projects = (data ?? []) as unknown as ProjectRow[];

  return {
    ok: true,
    data: projects.map((project) => {
      const traces = project.hx_traces ?? [];
      const latest = traces.reduce<string | null>((newest, trace) => {
        if (!newest) return trace.started_at;
        return Date.parse(trace.started_at) > Date.parse(newest)
          ? trace.started_at
          : newest;
      }, null);

      return {
        id: project.id,
        name: project.name,
        description: project.description,
        createdAt: project.created_at,
        traceCount: traces.length,
        lastTraceAt: latest,
      };
    }),
  };
}

/** Creates a project owned by the signed-in user. */
export async function createProject(
  user: SessionUser,
  input: { name: string; description?: string | null },
): Promise<QueryResult<ProjectSummary>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from("hx_projects")
    .insert({
      owner_id: user.id,
      name: input.name.trim(),
      description: input.description?.trim() || null,
    })
    .select("id, name, description, created_at")
    .single<{
      id: string;
      name: string;
      description: string | null;
      created_at: string;
    }>();

  if (error || !data) return databaseError("Could not create project.");

  return {
    ok: true,
    data: {
      id: data.id,
      name: data.name,
      description: data.description,
      createdAt: data.created_at,
      traceCount: 0,
      lastTraceAt: null,
    },
  };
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
}

/**
 * Paginated trace list, newest first.
 *
 * Ordering is `(started_at DESC, id DESC)` — a total order, so a cursor can
 * never skip or repeat a row.
 *
 * When `projectId` is null the list spans every project the user owns. When it
 * is set, ownership is still verified first: passing someone else's project id
 * yields an empty page, not their data.
 */
export async function listTraces(
  user: SessionUser,
  params: ListTracesParams,
): Promise<QueryResult<Page<TraceListItem>>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  const limit = clampPageSize(params.limit);
  const cursor = decodeCursor(params.cursor);
  const supabase = getServiceClient();

  // --- Scope ---------------------------------------------------------------
  let scope: string[];
  if (params.projectId) {
    const owned = await ownedProject(user, params.projectId);
    if (!owned.ok) return owned;
    if (!owned.data) {
      // Not owned, or does not exist. Either way: no rows.
      return { ok: true, data: { items: [], nextCursor: null, hasMore: false } };
    }
    scope = [owned.data.id];
  } else {
    const ids = await ownedProjectIds(user);
    if (!ids.ok) return ids;
    if (ids.data.length === 0) {
      return { ok: true, data: { items: [], nextCursor: null, hasMore: false } };
    }
    scope = ids.data;
  }

  // --- Query ---------------------------------------------------------------
  // Fetch one extra row to determine `hasMore` without a second count query.
  let builder = supabase
    .from("hx_traces")
    .select(
      "id, project_id, external_trace_id, name, status, started_at, ended_at, environment, hx_projects(name), hx_spans(count)",
    )
    .in("project_id", scope)
    .order("started_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (params.status) builder = builder.eq("status", params.status);
  if (params.since) builder = builder.gte("started_at", params.since);
  if (cursor) {
    // Keyset pagination: the tuple comparison is written out because PostgREST
    // has no row-value syntax. `started_at < c` OR (`= c` AND `id < c.id`).
    builder = builder.or(
      `started_at.lt.${cursor.startedAt},and(started_at.eq.${cursor.startedAt},id.lt.${cursor.id})`,
    );
  }
  if (params.query) {
    // Comma and parenthesis are PostgREST filter metacharacters; strip them so
    // a search string cannot inject additional filter clauses.
    const needle = params.query.trim().replace(/[,()]/g, " ").slice(0, 100);
    if (needle) {
      builder = builder.or(
        `name.ilike.%${needle}%,external_trace_id.ilike.%${needle}%`,
      );
    }
  }

  const { data, error } = await builder;
  if (error) return databaseError("Could not load traces.");

  const rows = (data ?? []) as unknown as TraceRow[];
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const items = page.map(mapTraceRow);

  const last = items.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeCursor({ startedAt: last.startedAt, id: last.id })
      : null;

  return { ok: true, data: { items, nextCursor, hasMore } };
}

/**
 * A single trace with its spans.
 *
 * The trace id arrives from the URL, so it is untrusted. Ownership is checked
 * via the owning project; a trace belonging to another user is reported as
 * `not_found`, deliberately indistinguishable from a trace that does not exist.
 */
export async function getTrace(
  user: SessionUser,
  traceId: string,
): Promise<QueryResult<TraceDetail>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  // A malformed id cannot match any row. Rejecting it here keeps Postgres from
  // raising a type error that would surface as a 500 — a bad id is a client
  // error, and reporting it as a server failure would be both wrong and
  // noisy in logs.
  if (!isUuid(traceId)) {
    return { ok: false, error: { kind: "not_found", message: "Trace not found." } };
  }

  const supabase = getServiceClient();

  const { data: trace, error } = await supabase
    .from("hx_traces")
    .select(
      "id, project_id, external_trace_id, name, status, started_at, ended_at, environment, metadata, hx_projects(name, owner_id), hx_spans(count)",
    )
    .eq("id", traceId)
    .maybeSingle<TraceRow & { hx_projects: { name: string; owner_id: string } | null }>();

  if (error) return databaseError("Could not load the trace.");
  if (!trace) {
    return { ok: false, error: { kind: "not_found", message: "Trace not found." } };
  }

  // The authorization step. The trace row exists — but only the owner may see
  // it. Reported as not_found so the response cannot confirm the id exists.
  if (trace.hx_projects?.owner_id !== user.id) {
    return { ok: false, error: { kind: "not_found", message: "Trace not found." } };
  }

  const { data: spans, error: spanError } = await supabase
    .from("hx_spans")
    .select(
      "id, external_span_id, parent_external_span_id, name, kind, status, started_at, ended_at, attributes, error",
    )
    .eq("trace_id", trace.id)
    // Stable ordering for the timeline: start time, then id as tiebreaker.
    .order("started_at", { ascending: true })
    .order("id", { ascending: true });

  if (spanError) return databaseError("Could not load the trace spans.");

  return { ok: true, data: mapTraceDetail(trace, (spans ?? []) as SpanRow[]) };
}

/**
 * Overview metrics for a window.
 *
 * Deliberately capped: the metrics aggregate over at most `MAX_PAGE_SIZE * 4`
 * rows rather than unbounded history. Documented in the README as a known
 * limitation — an exact figure needs a SQL aggregate.
 */
export async function getOverviewStats(
  user: SessionUser,
  params: { projectId: string | null; since?: string },
): Promise<QueryResult<{ stats: OverviewStats; traces: TraceListItem[] }>> {
  const sample = await listTraces(user, {
    projectId: params.projectId,
    since: params.since,
    limit: MAX_PAGE_SIZE,
  });

  if (!sample.ok) return sample;

  return {
    ok: true,
    data: {
      stats: computeOverviewStats(sample.data.items),
      traces: sample.data.items,
    },
  };
}

/** Bucketed trace/error counts for the activity chart. */
export async function getActivity(
  user: SessionUser,
  params: { projectId: string | null; since: string; buckets: number },
): Promise<QueryResult<ActivityPoint[]>> {
  const result = await listTraces(user, {
    projectId: params.projectId,
    since: params.since,
    limit: MAX_PAGE_SIZE,
  });

  if (!result.ok) return result;

  const windowMs = Date.now() - Date.parse(params.since);
  const bucketMs = Math.max(Math.floor(windowMs / params.buckets), 1);

  const points: ActivityPoint[] = Array.from(
    { length: params.buckets },
    (_, index) => ({
      label: new Date(
        Date.parse(params.since) + index * bucketMs,
      ).toISOString(),
      traces: 0,
      errors: 0,
    }),
  );

  for (const trace of result.data.items) {
    const offset = Date.parse(trace.startedAt) - Date.parse(params.since);
    const index = Math.min(
      Math.max(Math.floor(offset / bucketMs), 0),
      points.length - 1,
    );
    points[index].traces += 1;
    if (trace.status === "error") points[index].errors += 1;
  }

  return { ok: true, data: points };
}

function readNumber(obj: Record<string, unknown>, keys: readonly string[]): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  return 0;
}

export interface SpanAnalyticsResult {
  spanKinds: SpanKindPoint[];
  modelUsage: ModelUsagePoint[];
  toolLeaderboard: ToolLeaderboardPoint[];
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  todayCostUsd: number;
}

/** Span kind + LLM token/cost + tool/skill breakdown across authorized trace ids. */
export async function getSpanAnalytics(
  traceIds: readonly string[],
): Promise<QueryResult<SpanAnalyticsResult>> {
  if (traceIds.length === 0) {
    return {
      ok: true,
      data: {
        spanKinds: [],
        modelUsage: [],
        toolLeaderboard: [],
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        todayCostUsd: 0,
      },
    };
  }

  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from("hx_spans")
    .select("name, kind, status, started_at, ended_at, attributes")
    .in("trace_id", [...traceIds]);

  if (error) return databaseError("Could not load span analytics.");

  const kindBuckets = new Map<SpanKind, { count: number; totalMs: number; timed: number }>();
  const modelBuckets = new Map<
    string,
    { calls: number; inputTokens: number; outputTokens: number; costUsd: number }
  >();
  const toolBuckets = new Map<
    string,
    { calls: number; errors: number; totalMs: number; timed: number }
  >();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let todayCostUsd = 0;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayStartMs = startOfToday.getTime();

  for (const row of (data ?? []) as {
    name?: string;
    kind: SpanKind;
    status?: string;
    started_at: string;
    ended_at: string | null;
    attributes: Record<string, unknown> | null;
  }[]) {
    const entry = kindBuckets.get(row.kind) ?? { count: 0, totalMs: 0, timed: 0 };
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

    const attrs =
      row.attributes && typeof row.attributes === "object" ? row.attributes : {};

    // Tool & skill leaderboard (tracks tool/retriever spans or explicit skill/tool tags).
    const explicitSkill = typeof attrs.skill === "string" && attrs.skill.trim() ? attrs.skill.trim() : null;
    const explicitTool = typeof attrs.tool === "string" && attrs.tool.trim() ? attrs.tool.trim() : null;
    if (explicitSkill || explicitTool || row.kind === "tool" || row.kind === "retriever") {
      const label =
        explicitSkill
          ? `skill:${explicitSkill}`
          : explicitTool ?? (row.name ? row.name.replace(/^tool\./, "") : "tool");
      const tb = toolBuckets.get(label) ?? { calls: 0, errors: 0, totalMs: 0, timed: 0 };
      tb.calls += 1;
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
    const explicitCost =
      typeof attrs.costUsd === "number"
        ? attrs.costUsd
        : typeof attrs.cost_usd === "number"
          ? attrs.cost_usd
          : null;

    if (model || inputTokens > 0 || outputTokens > 0 || explicitCost !== null) {
      const cost = estimateSpanCostUsd(model, inputTokens, outputTokens, explicitCost);
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCostUsd += cost;
      if (Date.parse(row.started_at) >= todayStartMs) {
        todayCostUsd += cost;
      }

      const label = model ?? "unknown";
      const m = modelBuckets.get(label) ?? {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      };
      m.calls += 1;
      m.inputTokens += inputTokens;
      m.outputTokens += outputTokens;
      m.costUsd += cost;
      modelBuckets.set(label, m);
    }
  }

  const spanKinds: SpanKindPoint[] = Array.from(kindBuckets.entries())
    .map(([kind, b]) => ({
      kind,
      count: b.count,
      avgMs: b.timed > 0 ? Math.round(b.totalMs / b.timed) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const modelUsage: ModelUsagePoint[] = Array.from(modelBuckets.entries())
    .map(([model, m]) => ({
      model,
      calls: m.calls,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      totalTokens: m.inputTokens + m.outputTokens,
      costUsd: m.costUsd,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 6);

  const toolLeaderboard: ToolLeaderboardPoint[] = Array.from(toolBuckets.entries())
    .map(([name, t]) => ({
      name,
      calls: t.calls,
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
      toolLeaderboard,
      totalInputTokens,
      totalOutputTokens,
      totalCostUsd,
      todayCostUsd,
    },
  };
}

/** Deletes a single trace owned by the user (cascades to spans). */
export async function deleteTrace(
  user: SessionUser,
  traceId: string,
): Promise<QueryResult<{ id: string }>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }
  if (!isUuid(traceId)) {
    return { ok: false, error: { kind: "not_found", message: "Trace not found." } };
  }

  const supabase = getServiceClient();
  const { data: trace, error } = await supabase
    .from("hx_traces")
    .select("id, hx_projects(owner_id)")
    .eq("id", traceId)
    .maybeSingle<{ id: string; hx_projects: { owner_id: string } | null }>();

  if (error) return databaseError("Could not delete trace.");
  if (!trace || trace.hx_projects?.owner_id !== user.id) {
    return { ok: false, error: { kind: "not_found", message: "Trace not found." } };
  }

  const { error: deleteError } = await supabase
    .from("hx_traces")
    .delete()
    .eq("id", trace.id);

  if (deleteError) return databaseError("Could not delete trace.");
  return { ok: true, data: { id: trace.id } };
}

/** Clears all traces in an owned project (or across all owned projects). */
export async function clearProjectTraces(
  user: SessionUser,
  projectId: string | null,
): Promise<QueryResult<{ cleared: boolean }>> {
  if (!user?.id) {
    return { ok: false, error: { kind: "unauthorized", message: "Not signed in." } };
  }

  let scope: string[];
  if (projectId) {
    const owned = await ownedProject(user, projectId);
    if (!owned.ok) return owned;
    if (!owned.data) {
      return { ok: false, error: { kind: "not_found", message: "Project not found." } };
    }
    scope = [owned.data.id];
  } else {
    const ids = await ownedProjectIds(user);
    if (!ids.ok) return ids;
    scope = ids.data;
  }

  if (scope.length === 0) return { ok: true, data: { cleared: true } };

  const supabase = getServiceClient();
  const { error } = await supabase
    .from("hx_traces")
    .delete()
    .in("project_id", scope);

  if (error) return databaseError("Could not clear traces.");
  return { ok: true, data: { cleared: true } };
}
