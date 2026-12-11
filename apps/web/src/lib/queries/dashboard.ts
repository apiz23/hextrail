import "server-only";

import { getSession, type Session } from "@/lib/auth/session";
import {
  firstValue,
  parseLoopsOnly,
  parseModel,
  parseProjectId,
  parseProvider,
  parseQuery,
  parseRange,
  parseStatus,
  rangeSince,
} from "@/lib/queries/page-params";
import {
  getActivity,
  getOverviewAggregates,
  getProviderSeries,
  getSpanAnalytics,
  getTrace,
  listProjects,
  listTraces,
  ownedProject,
  type ListTracesParams,
  type ProviderSeriesPoint,
} from "@/lib/queries/traces";
import type {
  OverviewAnalytics,
  OverviewStats,
  ProjectSummary,
  QueryError,
  TraceDetail,
  TraceListItem,
} from "@/lib/queries/types";
import type { TimeRangeKey } from "@/lib/data/time-ranges";

/**
 * Shared data loading for the dashboard routes.
 */

export interface DashboardSearchParams {
  [key: string]: string | string[] | undefined;
}

export interface DashboardContext {
  session: Session;
  projects: ProjectSummary[];
  /** Authorized project id, or null for "all owned projects". */
  projectId: string | null;
  range: TimeRangeKey;
}

export type DashboardLoad =
  | { ok: true; context: DashboardContext }
  | { ok: false; reason: "unauthorized" | "database"; message: string };

export async function loadDashboardContext(
  searchParams: DashboardSearchParams,
): Promise<DashboardLoad> {
  const session = await getSession();
  if (!session) {
    return {
      ok: false,
      reason: "unauthorized",
      message: "Sign in to view the dashboard.",
    };
  }

  const projectResult = await listProjects(session.user);
  if (!projectResult.ok) {
    return {
      ok: false,
      reason: "database",
      message: projectResult.error.message,
    };
  }

  const requested = parseProjectId(firstValue(searchParams.project));

  let projectId: string | null = null;
  if (requested) {
    const owned = await ownedProject(session.user, requested);
    if (!owned.ok) {
      return { ok: false, reason: "database", message: owned.error.message };
    }
    projectId = owned.data?.id ?? null;
  }

  return {
    ok: true,
    context: {
      session,
      projects: projectResult.data,
      projectId,
      range: parseRange(firstValue(searchParams.range)),
    },
  };
}

export interface TraceListData {
  traces: TraceListItem[];
  shown: number;
  total: number | null;
  nextCursor: string | null;
  hasMore: boolean;
  error: QueryError | null;
}

export async function loadTraceList(
  context: DashboardContext,
  searchParams: DashboardSearchParams,
): Promise<TraceListData> {
  const params: ListTracesParams = {
    projectId: context.projectId,
    limit: Number(firstValue(searchParams.limit) ?? "") || undefined,
    cursor: firstValue(searchParams.cursor),
    status: parseStatus(firstValue(searchParams.status)),
    query: parseQuery(firstValue(searchParams.q)),
    provider: parseProvider(firstValue(searchParams.provider)),
    model: parseModel(firstValue(searchParams.model)),
    loopsOnly: parseLoopsOnly(firstValue(searchParams.loops)),
    since: rangeSince(context.range),
  };

  const result = await listTraces(context.session.user, params);

  if (!result.ok) {
    return {
      traces: [],
      shown: 0,
      total: null,
      nextCursor: null,
      hasMore: false,
      error: result.error,
    };
  }

  return {
    traces: result.data.items,
    shown: result.data.items.length,
    total: result.data.total,
    nextCursor: result.data.nextCursor,
    hasMore: result.data.hasMore,
    error: null,
  };
}

export type TraceDetailLoad =
  | { ok: true; trace: TraceDetail }
  | { ok: false; error: QueryError };

export async function loadTraceDetail(
  context: DashboardContext,
  searchParams: DashboardSearchParams,
): Promise<TraceDetailLoad | null> {
  const traceId = firstValue(searchParams.trace);
  if (!traceId) return null;

  const result = await getTrace(context.session.user, traceId);
  return result.ok
    ? { ok: true, trace: result.data }
    : { ok: false, error: result.error };
}

/** Activity series for the overview chart (full-window SQL aggregation). */
export async function loadActivity(
  context: DashboardContext,
): Promise<{
  points: { label: string; traces: number; errors: number }[];
  error: QueryError | null;
}> {
  const buckets =
    context.range === "1h" ? 12 : context.range === "24h" ? 12 : 14;
  const result = await getActivity(context.session.user, {
    projectId: context.projectId,
    since: rangeSince(context.range),
    buckets,
  });

  if (!result.ok) return { points: [], error: result.error };
  return { points: result.data, error: null };
}

/** Bucketed per-provider usage series for the /usage comparison chart. */
export async function loadProviderSeries(
  context: DashboardContext,
): Promise<{
  points: ProviderSeriesPoint[];
  error: QueryError | null;
}> {
  const buckets =
    context.range === "1h" ? 12 : context.range === "24h" ? 12 : 14;
  const result = await getProviderSeries(context.session.user, {
    projectId: context.projectId,
    since: rangeSince(context.range),
    buckets,
  });

  if (!result.ok) return { points: [], error: result.error };
  return { points: result.data, error: null };
}

/** Full-window overview stats + analytics computed via direct SQLite aggregates. */
export async function loadOverviewSummary(
  context: DashboardContext,
): Promise<{ stats: OverviewStats; analytics: OverviewAnalytics }> {
  const since = rangeSince(context.range);

  const [aggResult, spanResult] = await Promise.all([
    getOverviewAggregates(context.session.user, {
      projectId: context.projectId,
      since,
    }),
    getSpanAnalytics(context.session.user, {
      projectId: context.projectId,
      since,
    }),
  ]);

  const agg = aggResult.ok
    ? aggResult.data
    : {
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
          { status: "ok" as const, count: 0 },
          { status: "error" as const, count: 0 },
          { status: "running" as const, count: 0 },
        ],
        agentLatency: [],
      };

  const spanData = spanResult.ok
    ? spanResult.data
    : {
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

  return {
    stats: agg.stats,
    analytics: {
      p95LatencyMs: agg.p95LatencyMs,
      totalSpans: agg.totalSpans,
      totalInputTokens: spanData.totalInputTokens,
      totalOutputTokens: spanData.totalOutputTokens,
      totalCacheReadTokens: spanData.totalCacheReadTokens,
      totalCacheWriteTokens: spanData.totalCacheWriteTokens,
      totalCostUsd: spanData.totalCostUsd,
      todayCostUsd: spanData.todayCostUsd,
      loopingTraceCount: agg.loopingTraceCount,
      statusBreakdown: agg.statusBreakdown,
      agentLatency: agg.agentLatency,
      spanKinds: spanData.spanKinds,
      modelUsage: spanData.modelUsage,
      providerUsage: spanData.providerUsage,
      toolLeaderboard: spanData.toolLeaderboard,
    },
  };
}

/**
 * Rich chart analytics.
 *
 * Prefer passing `context` (full-window SQL aggregates). Passing a trace array
 * directly remains supported for backward compatibility.
 */
export async function loadOverviewAnalytics(
  tracesOrContext: readonly TraceListItem[] | DashboardContext,
): Promise<OverviewAnalytics> {
  if (!Array.isArray(tracesOrContext)) {
    const summary = await loadOverviewSummary(
      tracesOrContext as DashboardContext,
    );
    return summary.analytics;
  }

  const traces = tracesOrContext as readonly TraceListItem[];
  const statusCounts = { ok: 0, error: 0, running: 0 };
  const byAgent = new Map<
    string,
    { totalMs: number; count: number; errors: number }
  >();
  const durations: number[] = [];
  let totalSpans = 0;
  let loopingTraceCount = 0;

  for (const t of traces) {
    statusCounts[t.status] += 1;
    totalSpans += t.spanCount;
    if (t.spanCount >= 20) loopingTraceCount += 1;
    if (t.durationMs > 0) durations.push(t.durationMs);

    const existing = byAgent.get(t.name) ?? { totalMs: 0, count: 0, errors: 0 };
    existing.count += 1;
    existing.totalMs += t.durationMs;
    if (t.status === "error") existing.errors += 1;
    byAgent.set(t.name, existing);
  }

  durations.sort((a, b) => a - b);
  const p95Index =
    durations.length > 0
      ? Math.min(Math.floor(durations.length * 0.95), durations.length - 1)
      : -1;
  const p95LatencyMs = p95Index >= 0 ? Math.round(durations[p95Index]) : 0;

  const agentLatency = Array.from(byAgent.entries())
    .map(([name, agg]) => ({
      name,
      avgMs: agg.count > 0 ? Math.round(agg.totalMs / agg.count) : 0,
      count: agg.count,
      errors: agg.errors,
    }))
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, 6);

  const spanResult = await getSpanAnalytics(traces.map((t) => t.id));
  const spanData = spanResult.ok
    ? spanResult.data
    : {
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

  return {
    p95LatencyMs,
    totalSpans,
    totalInputTokens: spanData.totalInputTokens,
    totalOutputTokens: spanData.totalOutputTokens,
    totalCacheReadTokens: spanData.totalCacheReadTokens,
    totalCacheWriteTokens: spanData.totalCacheWriteTokens,
    totalCostUsd: spanData.totalCostUsd,
    todayCostUsd: spanData.todayCostUsd,
    loopingTraceCount,
    statusBreakdown: [
      { status: "ok", count: statusCounts.ok },
      { status: "error", count: statusCounts.error },
      { status: "running", count: statusCounts.running },
    ],
    agentLatency,
    spanKinds: spanData.spanKinds,
    modelUsage: spanData.modelUsage,
    providerUsage: spanData.providerUsage,
    toolLeaderboard: spanData.toolLeaderboard,
  };
}
