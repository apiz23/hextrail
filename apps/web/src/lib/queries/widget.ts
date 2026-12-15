import "server-only";

import type { SessionUser } from "@/lib/auth/session";
import { getAllSettings, getDb, sqlInPlaceholders } from "@/lib/db";
import { rangeSince } from "@/lib/queries/page-params";
import {
  getOverviewAggregates,
  getSpanAnalytics,
  ownedProjectIds,
} from "@/lib/queries/traces";
import type { QueryResult } from "@/lib/queries/types";

/**
 * Compact usage snapshot for thin clients (menu bar widgets, TUIs).
 *
 * The same contract is emitted by `GET /api/widget` and `hextrail stats --json`;
 * keep field names in sync with `packages/cli/bin/hextrail.mjs`.
 */

export type WidgetWindow = "1h" | "24h" | "7d" | "30d";

export interface WidgetComparison {
  prevCostUsd: number;
  costDeltaPct: number | null;
  prevTraces: number;
  tracesDeltaPct: number | null;
  prevTokens: number;
  tokensDeltaPct: number | null;
}

export interface WidgetSeriesPoint {
  label: string;
  costUsd: number;
  traces: number;
  tokens: number;
}

export interface WidgetBreakdownItem {
  name: string;
  costUsd: number;
  tokens: number;
  sharePct: number;
}

export interface WidgetSnapshot {
  generatedAt: string;
  window: WidgetWindow;
  /** Always null in v1: the snapshot covers every project the user owns. */
  projectId: string | null;
  currency: "USD";
  costUsd: number;
  todayCostUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** 0..100 cache hit ratio, rounded to 1 decimal. */
  cacheHitPct: number;
  /** `errorRate` is a 0..1 fraction, matching `OverviewStats.errorRate`. */
  traces: { total: number; ok: number; error: number; running: number; errorRate: number };
  burnUsdPerHour: number;
  budget: { dailyUsd: number; spentTodayUsd: number; remainingUsd: number; usedPct: number };
  topModel: { name: string; costUsd: number; sharePct: number } | null;
  topProvider: { name: string; costUsd: number; sharePct: number } | null;
  comparison: WidgetComparison;
  series: WidgetSeriesPoint[];
  providers: WidgetBreakdownItem[];
  models: WidgetBreakdownItem[];
  syncedAt: string | null;
  stale: boolean;
}

export const WIDGET_WINDOW_HOURS: Readonly<Record<WidgetWindow, number>> = {
  "1h": 1,
  "24h": 24,
  "7d": 168,
  "30d": 720,
};

export const DEFAULT_WIDGET_WINDOW: WidgetWindow = "24h";

export const WIDGET_SERIES_BUCKETS = 8;

/** A sync older than this marks the snapshot stale. */
export const WIDGET_STALE_AFTER_MS = 30 * 60_000;

export function isWidgetWindow(value: unknown): value is WidgetWindow {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(WIDGET_WINDOW_HOURS, value)
  );
}

function roundTo(value: number, places: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

const money = (value: number) => roundTo(value, 4);
const pct = (value: number) => roundTo(value, 1);

function share(part: number, whole: number): number {
  return whole > 0 ? pct((part / whole) * 100) : 0;
}

function deltaPct(curr: number, prev: number): number | null {
  if (prev <= 0) return curr > 0 ? null : 0;
  return pct(((curr - prev) / prev) * 100);
}

function computeCacheHitPct(
  input: number,
  cacheRead: number,
  cacheWrite: number,
): number {
  const denom = Math.max(input, cacheRead + cacheWrite);
  if (denom <= 0) return 0;
  return pct(Math.min(100, Math.max(0, (cacheRead / denom) * 100)));
}

function pickTop<T>(
  items: readonly T[],
  cost: (item: T) => number,
  name: (item: T) => string,
  totalCostUsd: number,
): WidgetSnapshot["topModel"] {
  let top: T | null = null;
  for (const item of items) {
    if (top === null || cost(item) > cost(top)) top = item;
  }
  if (top === null) return null;
  return {
    name: name(top),
    costUsd: money(cost(top)),
    sharePct: share(cost(top), totalCostUsd),
  };
}

function rankBreakdown<T>(
  items: readonly T[],
  name: (item: T) => string,
  cost: (item: T) => number,
  tokens: (item: T) => number,
  totalCostUsd: number,
  limit = 4,
): WidgetBreakdownItem[] {
  return [...items]
    .map((item) => ({
      name: name(item),
      rawCost: cost(item),
      tokens: tokens(item),
    }))
    .sort(
      (a, b) =>
        b.rawCost - a.rawCost ||
        b.tokens - a.tokens ||
        a.name.localeCompare(b.name),
    )
    .slice(0, limit)
    .map((item) => ({
      name: item.name,
      costUsd: money(item.rawCost),
      tokens: item.tokens,
      sharePct: share(item.rawCost, totalCostUsd),
    }));
}

function readPreviousWindowTotals(
  projectIds: readonly string[],
  prevSince: string,
  since: string,
): { costUsd: number; traces: number; tokens: number } {
  if (projectIds.length === 0) {
    return { costUsd: 0, traces: 0, tokens: 0 };
  }
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS traces,
         SUM(COALESCE(t.total_cost_usd, 0)) AS cost_usd,
         SUM(
           COALESCE(t.total_input_tokens, 0) +
           COALESCE(t.total_output_tokens, 0) +
           COALESCE(t.total_cache_read_tokens, 0) +
           COALESCE(t.total_cache_write_tokens, 0)
         ) AS tokens
       FROM hx_traces t
       WHERE t.project_id IN (${sqlInPlaceholders(projectIds)})
         AND t.started_at >= ?
         AND t.started_at < ?`,
    )
    .get(...projectIds, prevSince, since) as
    | { traces: number; cost_usd: number | null; tokens: number | null }
    | undefined;

  return {
    costUsd: Number(row?.cost_usd ?? 0),
    traces: Number(row?.traces ?? 0),
    tokens: Number(row?.tokens ?? 0),
  };
}

function readWindowSeries(
  projectIds: readonly string[],
  since: string,
  sinceMs: number,
  windowMs: number,
  buckets: number = WIDGET_SERIES_BUCKETS,
): WidgetSeriesPoint[] {
  const bucketMs = Math.max(Math.floor(windowMs / buckets), 1);
  const points: WidgetSeriesPoint[] = Array.from({ length: buckets }, (_, idx) => ({
    label: new Date(sinceMs + idx * bucketMs).toISOString(),
    costUsd: 0,
    traces: 0,
    tokens: 0,
  }));

  if (projectIds.length === 0) return points;

  const db = getDb();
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
         COUNT(*) AS traces,
         SUM(COALESCE(t.total_cost_usd, 0)) AS cost_usd,
         SUM(
           COALESCE(t.total_input_tokens, 0) +
           COALESCE(t.total_output_tokens, 0) +
           COALESCE(t.total_cache_read_tokens, 0) +
           COALESCE(t.total_cache_write_tokens, 0)
         ) AS tokens
       FROM hx_traces t
       WHERE t.project_id IN (${sqlInPlaceholders(projectIds)})
         AND t.started_at >= ?
       GROUP BY bucket_idx`,
    )
    .all(since, bucketMs, buckets - 1, ...projectIds, since) as {
    bucket_idx: number;
    traces: number;
    cost_usd: number | null;
    tokens: number | null;
  }[];

  for (const row of rows) {
    const idx = Number(row.bucket_idx);
    if (idx >= 0 && idx < points.length) {
      points[idx].costUsd = money(Number(row.cost_usd ?? 0));
      points[idx].traces = Number(row.traces ?? 0);
      points[idx].tokens = Number(row.tokens ?? 0);
    }
  }

  return points;
}

function readLastSyncedAt(): string | null {
  try {
    const row = getDb()
      .prepare(`SELECT MAX(last_synced_at) AS synced_at FROM hx_sync_state`)
      .get() as { synced_at: string | null } | undefined;
    return typeof row?.synced_at === "string" && row.synced_at
      ? row.synced_at
      : null;
  } catch {
    return null;
  }
}

export function isStale(syncedAt: string | null, now: number): boolean {
  if (!syncedAt) return true;
  const syncedMs = Date.parse(syncedAt);
  if (!Number.isFinite(syncedMs)) return true;
  return now - syncedMs >= WIDGET_STALE_AFTER_MS;
}

export async function buildWidgetSnapshot(
  user: SessionUser,
  opts: { window?: WidgetWindow } = {},
): Promise<QueryResult<WidgetSnapshot>> {
  if (!user?.id) {
    return {
      ok: false,
      error: { kind: "unauthorized", message: "Not signed in." },
    };
  }

  const window = opts.window ?? DEFAULT_WIDGET_WINDOW;
  const now = Date.now();
  const since = rangeSince(window, now);
  const sinceMs = Date.parse(since);
  const windowMs = Math.max(now - sinceMs, 1);
  const prevSince = new Date(sinceMs - windowMs).toISOString();
  const scope = { projectId: null, since };

  // `todayCostUsd` from span analytics only covers rows inside the window, so
  // a 1h window would undercount today's spend. Every other window starts at
  // or before local midnight.
  const [projectIdsResult, aggregates, analytics, todayAnalytics] =
    await Promise.all([
      ownedProjectIds(user),
      getOverviewAggregates(user, scope),
      getSpanAnalytics(user, scope),
      window === "1h"
        ? getSpanAnalytics(user, { projectId: null, since: rangeSince("24h", now) })
        : null,
    ]);

  if (!projectIdsResult.ok) return projectIdsResult;
  if (!aggregates.ok) return aggregates;
  if (!analytics.ok) return analytics;
  if (todayAnalytics && !todayAnalytics.ok) return todayAnalytics;

  let dailyUsd: number;
  try {
    dailyUsd = getAllSettings().dailyBudgetUsd;
  } catch {
    return {
      ok: false,
      error: { kind: "database", message: "Could not load settings." },
    };
  }

  let prevTotals: { costUsd: number; traces: number; tokens: number };
  let series: WidgetSeriesPoint[];
  try {
    prevTotals = readPreviousWindowTotals(projectIdsResult.data, prevSince, since);
    series = readWindowSeries(projectIdsResult.data, since, sinceMs, windowMs);
  } catch {
    return {
      ok: false,
      error: { kind: "database", message: "Could not load widget trends." },
    };
  }

  const span = analytics.data;
  const costUsd = span.totalCostUsd;
  const todayCostUsd = (todayAnalytics?.data ?? span).todayCostUsd;
  const totalTokens =
    span.totalInputTokens +
    span.totalOutputTokens +
    span.totalCacheReadTokens +
    span.totalCacheWriteTokens;
  const totalTraces = aggregates.data.stats.totalTraces;

  const statusCount = (status: "ok" | "error" | "running") =>
    aggregates.data.statusBreakdown.find((point) => point.status === status)
      ?.count ?? 0;

  const syncedAt = readLastSyncedAt();

  const providers = rankBreakdown(
    span.providerUsage,
    (point) => point.provider,
    (point) => point.costUsd,
    (point) =>
      point.inputTokens +
      point.outputTokens +
      point.cacheReadTokens +
      point.cacheWriteTokens,
    costUsd,
  );

  const models = rankBreakdown(
    span.modelUsage,
    (point) => point.model,
    (point) => point.costUsd,
    (point) =>
      point.inputTokens +
      point.outputTokens +
      (point.cacheReadTokens ?? 0) +
      (point.cacheWriteTokens ?? 0),
    costUsd,
  );

  return {
    ok: true,
    data: {
      generatedAt: new Date(now).toISOString(),
      window,
      projectId: null,
      currency: "USD",
      costUsd: money(costUsd),
      todayCostUsd: money(todayCostUsd),
      tokens: {
        input: span.totalInputTokens,
        output: span.totalOutputTokens,
        cacheRead: span.totalCacheReadTokens,
        cacheWrite: span.totalCacheWriteTokens,
      },
      cacheHitPct: computeCacheHitPct(
        span.totalInputTokens,
        span.totalCacheReadTokens,
        span.totalCacheWriteTokens,
      ),
      traces: {
        total: totalTraces,
        ok: statusCount("ok"),
        error: statusCount("error"),
        running: statusCount("running"),
        errorRate: roundTo(aggregates.data.stats.errorRate, 4),
      },
      burnUsdPerHour: money(costUsd / WIDGET_WINDOW_HOURS[window]),
      budget: {
        dailyUsd: money(dailyUsd),
        spentTodayUsd: money(todayCostUsd),
        remainingUsd: money(Math.max(0, dailyUsd - todayCostUsd)),
        usedPct: share(todayCostUsd, dailyUsd),
      },
      topModel: pickTop(
        span.modelUsage,
        (point) => point.costUsd,
        (point) => point.model,
        costUsd,
      ),
      topProvider: pickTop(
        span.providerUsage,
        (point) => point.costUsd,
        (point) => point.provider,
        costUsd,
      ),
      comparison: {
        prevCostUsd: money(prevTotals.costUsd),
        costDeltaPct: deltaPct(costUsd, prevTotals.costUsd),
        prevTraces: prevTotals.traces,
        tracesDeltaPct: deltaPct(totalTraces, prevTotals.traces),
        prevTokens: prevTotals.tokens,
        tokensDeltaPct: deltaPct(totalTokens, prevTotals.tokens),
      },
      series,
      providers,
      models,
      syncedAt,
      stale: isStale(syncedAt, now),
    },
  };
}
