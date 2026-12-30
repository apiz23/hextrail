"use client";

import Link from "next/link";
import { Coins, Cpu, DatabaseZap, Layers } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  SpendByProviderCard,
  TokenMixByProviderCard,
  formatTokenCount,
  formatUsd,
} from "@/components/usage/provider-charts";
import { ProviderPlansGrid } from "@/components/usage/provider-plans";
import { ProviderSeriesChart } from "@/components/usage/provider-series-chart";
import {
  WindowTotalsCard,
  type WindowTotals,
} from "@/components/usage/window-totals";
import { providerChartColor } from "@/components/usage/provider-colors";
import type { TimeRangeKey } from "@/lib/data/time-ranges";
import type {
  OpenCodeUsage,
  ProviderQuota,
} from "@/lib/queries/provider-quota";
import type { ProviderSeriesPoint } from "@/lib/queries/traces";
import type {
  OverviewAnalytics,
  ProviderUsagePoint,
} from "@/lib/queries/types";
import { cn } from "@/lib/utils";
import { promptTokens, totalTokens } from "@/lib/tokens";

export interface UsageViewProps {
  analytics: OverviewAnalytics;
  providerSeries: readonly ProviderSeriesPoint[];
  providerSeriesError: string | null;
  windowTotals: readonly WindowTotals[];
  windowUsage5h: readonly ProviderUsagePoint[];
  windowUsage7d: readonly ProviderUsagePoint[];
  quotas: Record<string, ProviderQuota>;
  openCodeUsage: OpenCodeUsage | null;
  openCodeCapUsd: number | null;
  nowIso: string;
  range: TimeRangeKey;
  rangeLabel: string;
  dailyBudgetUsd: number;
}

export function UsageView({
  analytics,
  providerSeries,
  providerSeriesError,
  windowTotals,
  windowUsage5h,
  windowUsage7d,
  quotas,
  openCodeUsage,
  openCodeCapUsd,
  nowIso,
  range,
  rangeLabel,
  dailyBudgetUsd,
}: UsageViewProps) {
  const { providerUsage, modelUsage } = analytics;
  const isEmpty = providerUsage.length === 0 && modelUsage.length === 0;

  const windowCounts = {
    inputTokens: analytics.totalInputTokens,
    outputTokens: analytics.totalOutputTokens,
    cacheReadTokens: analytics.totalCacheReadTokens,
    cacheWriteTokens: analytics.totalCacheWriteTokens,
  };

  const cacheDenominator = Math.max(1, promptTokens(windowCounts));
  const cacheReadSharePct =
    (analytics.totalCacheReadTokens / cacheDenominator) * 100;

  const totalCalls = providerUsage.reduce((sum, item) => sum + item.calls, 0);
  const totalSessions = providerUsage.reduce(
    (sum, item) => sum + item.traces,
    0,
  );

  const hasBudget = Number.isFinite(dailyBudgetUsd) && dailyBudgetUsd > 0;
  const rawBudgetPct = hasBudget
    ? (analytics.todayCostUsd / dailyBudgetUsd) * 100
    : 0;
  const clampedBudgetPct = Math.max(0, Math.round(rawBudgetPct));
  const isOverBudget = hasBudget && analytics.todayCostUsd > dailyBudgetUsd;

  const spendFootnote = hasBudget
    ? isOverBudget
      ? `${formatUsd(analytics.todayCostUsd - dailyBudgetUsd)} over ${formatUsd(dailyBudgetUsd)} cap · ${formatUsd(analytics.todayCostUsd)} today`
      : `${clampedBudgetPct}% of ${formatUsd(dailyBudgetUsd)} cap · ${formatUsd(analytics.todayCostUsd)} today`
    : `${formatUsd(analytics.todayCostUsd)} today`;

  const topModels = modelUsage.slice(0, 6);
  const costDenominator =
    analytics.totalCostUsd > 0
      ? analytics.totalCostUsd
      : topModels.reduce((sum, model) => sum + model.costUsd, 0);

  const kpis = [
    {
      label: "Window spend",
      value: formatUsd(analytics.totalCostUsd),
      footnote: spendFootnote,
      icon: Coins,
      alert: isOverBudget,
    },
    {
      label: "Total tokens",
      value: formatTokenCount(totalTokens(windowCounts)),
      footnote: `${formatTokenCount(analytics.totalInputTokens)} in · ${formatTokenCount(analytics.totalOutputTokens)} out`,
      icon: Cpu,
      alert: false,
    },
    {
      label: "Cache read share",
      value: `${cacheReadSharePct.toFixed(1)}%`,
      footnote: "cache reads vs input",
      icon: DatabaseZap,
      alert: false,
    },
    {
      label: "Active providers",
      value: providerUsage.length.toLocaleString("en-US"),
      footnote: `${totalCalls.toLocaleString("en-US")} call${totalCalls === 1 ? "" : "s"} · ${totalSessions.toLocaleString("en-US")} session${totalSessions === 1 ? "" : "s"}`,
      icon: Layers,
      alert: false,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-extrabold tracking-tight">Usage</h1>
        <p className="text-sm text-muted-foreground">
          Spend, tokens, cache, and model mix across providers for{" "}
          {rangeLabel.toLowerCase()}.
        </p>
      </div>

      {isEmpty ? (
        <Card>
          <CardHeader className="items-center text-center">
            <CardTitle>No usage in this window yet</CardTitle>
            <CardDescription>
              No provider or model telemetry has been recorded for this time
              range. Widen the window above or inspect recent traces.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex justify-center">
            <Button variant="outline" size="sm" asChild>
              <Link href="/traces">Open trace explorer</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {kpis.map((kpi) => {
              const Icon = kpi.icon;
              return (
                <Card key={kpi.label}>
                  <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
                    <CardTitle className="font-sans text-sm font-medium text-muted-foreground">
                      {kpi.label}
                    </CardTitle>
                    <Icon
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                    />
                  </CardHeader>
                  <CardContent className="flex flex-col gap-1">
                    <div
                      className={cn(
                        "text-2xl font-semibold tracking-tight tabular-nums",
                        kpi.alert ? "text-destructive" : "text-foreground",
                      )}
                    >
                      {kpi.value}
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {kpi.footnote}
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <WindowTotalsCard windows={windowTotals} />

          <ProviderPlansGrid
            windowUsage5h={windowUsage5h}
            windowUsage7d={windowUsage7d}
            quotas={quotas}
            openCodeUsage={openCodeUsage}
            openCodeCapUsd={openCodeCapUsd}
            nowIso={nowIso}
          />

          <ProviderSeriesChart
            points={providerSeries}
            range={range}
            rangeLabel={rangeLabel}
            error={providerSeriesError}
          />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <SpendByProviderCard data={providerUsage} />
            <TokenMixByProviderCard data={providerUsage} />
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Model leaderboard</CardTitle>
              <CardDescription>
                {topModels.length === 0
                  ? "Top models by token usage and share of spend."
                  : `Top ${topModels.length} model${topModels.length === 1 ? "" : "s"} ranked by token usage and share of window spend.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-2">
              {topModels.length === 0 ? (
                <div className="flex h-36 items-center justify-center text-xs text-muted-foreground">
                  No model usage in this window yet.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Model</TableHead>
                      <TableHead className="text-right">Calls</TableHead>
                      <TableHead className="text-right">Tokens</TableHead>
                      <TableHead className="text-right">Cost</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {topModels.map((row) => {
                      const rowTokens = totalTokens(row);
                      const sharePct =
                        costDenominator > 0
                          ? Math.min(
                              100,
                              Math.max(0, (row.costUsd / costDenominator) * 100),
                            )
                          : 0;

                      return (
                        <TableRow key={row.model}>
                          <TableCell
                            className="max-w-[260px] truncate font-mono text-xs font-medium text-foreground"
                            title={row.model}
                          >
                            <span
                              aria-hidden="true"
                              className="mr-2 inline-block size-2 rounded-full"
                              style={{ backgroundColor: providerChartColor(row.provider) }}
                            />
                            {row.model}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">
                            {row.calls.toLocaleString("en-US")}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">
                            {formatTokenCount(rowTokens)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">
                            {formatUsd(row.costUsd)}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-2">
                              <div
                                aria-hidden="true"
                                className="h-1.5 w-20 overflow-hidden rounded-full bg-muted"
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${sharePct}%`,
                                    backgroundColor: providerChartColor(row.provider),
                                  }}
                                />
                              </div>
                              <span className="w-12 text-right font-mono text-xs text-muted-foreground tabular-nums">
                                {sharePct.toFixed(1)}%
                              </span>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
