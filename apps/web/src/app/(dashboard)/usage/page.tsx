import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { StatePanel } from "@/components/states/state-panel";
import { UsageView } from "@/components/usage/usage-view";
import type { WindowTotals } from "@/components/usage/window-totals";
import { TIME_RANGES } from "@/lib/data/time-ranges";
import { getAllSettings } from "@/lib/db";
import {
  loadDashboardContext,
  loadOverviewSummary,
  loadProviderSeries,
  type DashboardSearchParams,
} from "@/lib/queries/dashboard";
import {
  readClaudeQuota,
  readCodexQuota,
  readOpenCodeUsage,
  type ProviderQuota,
} from "@/lib/queries/provider-quota";
import {
  getSpanAnalytics,
  type SpanAnalyticsResult,
} from "@/lib/queries/traces";
import type { QueryResult } from "@/lib/queries/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Usage",
};

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function toWindowTotals(
  key: WindowTotals["key"],
  label: string,
  result: QueryResult<SpanAnalyticsResult>,
): WindowTotals {
  if (!result.ok) {
    return {
      key,
      label,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      calls: 0,
      sessions: 0,
    };
  }

  const { data } = result;
  return {
    key,
    label,
    costUsd: data.totalCostUsd,
    inputTokens: data.totalInputTokens,
    outputTokens: data.totalOutputTokens,
    cacheReadTokens: data.totalCacheReadTokens,
    cacheWriteTokens: data.totalCacheWriteTokens,
    calls: data.providerUsage.reduce((sum, item) => sum + item.calls, 0),
    sessions: data.providerUsage.reduce((sum, item) => sum + item.traces, 0),
  };
}

export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const params = await searchParams;
  const loaded = await loadDashboardContext(params);

  if (!loaded.ok) {
    if (loaded.reason === "unauthorized") redirect("/login?next=/usage");
    return (
      <StatePanel
        tone="error"
        title="Could not load usage"
        description={loaded.message}
      />
    );
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const since5h = new Date(nowMs - FIVE_HOURS_MS).toISOString();
  const since24h = new Date(nowMs - TWENTY_FOUR_HOURS_MS).toISOString();
  const since7d = new Date(nowMs - SEVEN_DAYS_MS).toISOString();
  const since30d = new Date(nowMs - THIRTY_DAYS_MS).toISOString();
  const since90d = new Date(nowMs - NINETY_DAYS_MS).toISOString();

  const [
    summary,
    providerSeries,
    usage5h,
    usage24h,
    usage7d,
    usage30d,
    usage90d,
  ] = await Promise.all([
    loadOverviewSummary(loaded.context),
    loadProviderSeries(loaded.context),
    getSpanAnalytics(loaded.context.session.user, {
      projectId: loaded.context.projectId,
      since: since5h,
    }),
    getSpanAnalytics(loaded.context.session.user, {
      projectId: loaded.context.projectId,
      since: since24h,
    }),
    getSpanAnalytics(loaded.context.session.user, {
      projectId: loaded.context.projectId,
      since: since7d,
    }),
    getSpanAnalytics(loaded.context.session.user, {
      projectId: loaded.context.projectId,
      since: since30d,
    }),
    getSpanAnalytics(loaded.context.session.user, {
      projectId: loaded.context.projectId,
      since: since90d,
    }),
  ]);

  const windowTotals: WindowTotals[] = [
    toWindowTotals("24h", "Last 24 hours", usage24h),
    toWindowTotals("7d", "Last 7 days", usage7d),
    toWindowTotals("30d", "Last 30 days", usage30d),
    toWindowTotals("90d", "Last 90 days", usage90d),
  ];
  const settings = getAllSettings();

  const quotas: Record<string, ProviderQuota> = {};
  const codexQuota = readCodexQuota(nowMs);
  if (codexQuota) quotas[codexQuota.provider] = codexQuota;
  const claudeQuota = readClaudeQuota(nowMs);
  if (claudeQuota) quotas[claudeQuota.provider] = claudeQuota;

  const openCodeUsage = readOpenCodeUsage(nowMs);
  const openCodeCapUsd = settings.providerLimitsUsd.opencode ?? null;

  const rangeLabel =
    TIME_RANGES.find((item) => item.key === loaded.context.range)?.label ??
    loaded.context.range;

  return (
    <UsageView
      analytics={summary.analytics}
      providerSeries={providerSeries.points}
      providerSeriesError={
        providerSeries.error ? "Could not load provider series." : null
      }
      windowTotals={windowTotals}
      windowUsage5h={usage5h.ok ? usage5h.data.providerUsage : []}
      windowUsage7d={usage7d.ok ? usage7d.data.providerUsage : []}
      quotas={quotas}
      openCodeUsage={openCodeUsage}
      openCodeCapUsd={openCodeCapUsd}
      nowIso={nowIso}
      range={loaded.context.range}
      rangeLabel={rangeLabel}
      dailyBudgetUsd={settings.dailyBudgetUsd}
    />
  );
}
