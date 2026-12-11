import "server-only";

import type { SessionUser } from "@/lib/auth/session";
import { getAllSettings, getDb } from "@/lib/db";
import { rangeSince } from "@/lib/queries/page-params";
import {
  getOverviewAggregates,
  getSpanAnalytics,
} from "@/lib/queries/traces";
import type { QueryResult } from "@/lib/queries/types";

/**
 * Compact usage snapshot for thin clients (menu bar widgets, TUIs).
 *
 * The same contract is emitted by `GET /api/widget` and `hextrail stats --json`;
 * keep field names in sync with `packages/cli/bin/hextrail.mjs`.
 */

export type WidgetWindow = "1h" | "24h" | "7d" | "30d";

export interface WidgetSnapshot {
  generatedAt: string;
  window: WidgetWindow;
  /** Always null in v1: the snapshot covers every project the user owns. */
  projectId: string | null;
  currency: "USD";
  costUsd: number;
  todayCostUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** `errorRate` is a 0..1 fraction, matching `OverviewStats.errorRate`. */
  traces: { total: number; ok: number; error: number; running: number; errorRate: number };
  burnUsdPerHour: number;
  budget: { dailyUsd: number; spentTodayUsd: number; remainingUsd: number; usedPct: number };
  topModel: { name: string; costUsd: number; sharePct: number } | null;
  topProvider: { name: string; costUsd: number; sharePct: number } | null;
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
  const scope = { projectId: null, since };

  // `todayCostUsd` from span analytics only covers rows inside the window, so
  // a 1h window would undercount today's spend. Every other window starts at
  // or before local midnight.
  const [aggregates, analytics, todayAnalytics] = await Promise.all([
    getOverviewAggregates(user, scope),
    getSpanAnalytics(user, scope),
    window === "1h"
      ? getSpanAnalytics(user, { projectId: null, since: rangeSince("24h", now) })
      : null,
  ]);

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

  const span = analytics.data;
  const costUsd = span.totalCostUsd;
  const todayCostUsd = (todayAnalytics?.data ?? span).todayCostUsd;

  const statusCount = (status: "ok" | "error" | "running") =>
    aggregates.data.statusBreakdown.find((point) => point.status === status)
      ?.count ?? 0;

  const syncedAt = readLastSyncedAt();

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
      traces: {
        total: aggregates.data.stats.totalTraces,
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
      syncedAt,
      stale: isStale(syncedAt, now),
    },
  };
}
