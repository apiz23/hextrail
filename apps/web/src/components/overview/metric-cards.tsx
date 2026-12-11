import { CircleAlert, Clock, Coins, Cpu, ListTree } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDuration, formatPercent } from "@/lib/format";
import { formatTokenCount, formatUsd } from "@/lib/queries/pricing";
import { cn } from "@/lib/utils";
import type { OverviewStats } from "@/lib/queries/types";

interface MetricCardsProps {
  stats: OverviewStats;
  p95LatencyMs?: number;
  totalSpans?: number;
  totalTokens?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalCacheReadTokens?: number;
  totalCacheWriteTokens?: number;
  totalCostUsd?: number;
  todayCostUsd?: number;
}

export function MetricCards({
  stats,
  p95LatencyMs = 0,
  totalSpans = 0,
  totalTokens,
  totalInputTokens = 0,
  totalOutputTokens = 0,
  totalCacheReadTokens = 0,
  totalCacheWriteTokens = 0,
  totalCostUsd = 0,
  todayCostUsd = 0,
}: MetricCardsProps) {
  const combinedTokens =
    totalTokens ?? totalInputTokens + totalOutputTokens;
  const cacheDenominator = Math.max(
    totalInputTokens,
    totalCacheReadTokens + totalCacheWriteTokens,
  );
  const cacheHitRate =
    cacheDenominator > 0 ? totalCacheReadTokens / cacheDenominator : 0;
  const hasCache = totalCacheReadTokens > 0 || totalCacheWriteTokens > 0;

  const tokenHint =
    combinedTokens > 0
      ? hasCache
        ? `In ${formatTokenCount(totalInputTokens)} · Out ${formatTokenCount(totalOutputTokens)} · Cache R ${formatTokenCount(totalCacheReadTokens)} / W ${formatTokenCount(totalCacheWriteTokens)}`
        : `In ${formatTokenCount(totalInputTokens)} · Out ${formatTokenCount(totalOutputTokens)}`
      : "Send model + token attributes to track usage";

  const cards = [
    {
      label: "Total traces",
      value: stats.totalTraces.toLocaleString("en-US"),
      hint: `${totalSpans.toLocaleString("en-US")} spans across ${stats.activeProjects} active project${stats.activeProjects === 1 ? "" : "s"}`,
      badge: totalSpans > 0 ? `${totalSpans.toLocaleString("en-US")} spans` : null,
      icon: ListTree,
      tone: "text-foreground",
    },
    {
      label: "Error rate",
      value: formatPercent(stats.errorRate),
      hint: `${stats.errorCount.toLocaleString("en-US")} failed trace${stats.errorCount === 1 ? "" : "s"} in range`,
      badge: stats.errorCount > 0 ? `${stats.errorCount} failed` : "Healthy",
      icon: CircleAlert,
      tone: stats.errorRate > 0 ? "text-destructive" : "text-foreground",
    },
    {
      label: "Avg. latency",
      value: formatDuration(stats.avgLatencyMs),
      hint:
        p95LatencyMs > 0
          ? `P95 latency ${formatDuration(p95LatencyMs)}`
          : "Mean trace duration in range",
      badge: p95LatencyMs > 0 ? `P95 ${formatDuration(p95LatencyMs)}` : null,
      icon: Clock,
      tone: "text-foreground",
    },
    {
      label: "Tokens & cache",
      value: formatTokenCount(combinedTokens),
      hint: tokenHint,
      badge: hasCache
        ? `${formatPercent(cacheHitRate)} cache hit`
        : combinedTokens > 0
          ? `${formatTokenCount(totalInputTokens)} in`
          : null,
      icon: Cpu,
      tone: "text-foreground",
    },
    {
      label: "Est. cost",
      value: formatUsd(totalCostUsd),
      hint:
        todayCostUsd > 0
          ? `${formatUsd(todayCostUsd)} estimated today`
          : hasCache
            ? `Prompt cache hit rate ${formatPercent(cacheHitRate)}`
            : "Estimated across tracked models",
      badge:
        todayCostUsd > 0
          ? `Today ${formatUsd(todayCostUsd)}`
          : combinedTokens > 0
            ? `${formatTokenCount(combinedTokens)} tok`
            : null,
      icon: Coins,
      tone: "text-foreground",
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <Card key={card.label} className="rounded-lg">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="font-sans text-sm font-medium text-muted-foreground">
                {card.label}
              </CardTitle>
              <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div
                  className={cn(
                    "text-2xl font-semibold tracking-tight tabular-nums",
                    card.tone,
                  )}
                >
                  {card.value}
                </div>
                {card.badge ? (
                  <Badge
                    variant="secondary"
                    className="rounded-lg text-[11px] font-normal tabular-nums"
                  >
                    {card.badge}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{card.hint}</p>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
