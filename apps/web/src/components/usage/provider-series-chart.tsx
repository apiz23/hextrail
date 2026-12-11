"use client";

import { useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  formatTokenCount,
  formatUsd,
} from "@/components/usage/provider-charts";
import { providerSeriesColor } from "@/components/usage/provider-colors";
import type { TimeRangeKey } from "@/lib/data/time-ranges";
import type { ProviderSeriesPoint } from "@/lib/queries/traces";

type MetricKey = "tokens" | "cost" | "sessions";

const METRIC_LABEL: Record<MetricKey, string> = {
  tokens: "tokens",
  cost: "cost",
  sessions: "sessions",
};

const MAX_PROVIDERS = 6;

const FRIENDLY_PROVIDER_MAP: Record<string, { key: string; label: string }> = {
  claude: { key: "claude", label: "Claude" },
  "claude-code": { key: "claude", label: "Claude" },
  codex: { key: "codex", label: "Codex" },
  openai: { key: "codex", label: "Codex" },
  antigravity: { key: "antigravity", label: "Antigravity" },
  gemini: { key: "gemini", label: "Gemini" },
  opencode: { key: "opencode", label: "OpenCode" },
  cursor: { key: "cursor", label: "Cursor" },
};

function normalizeProvider(raw: string): { key: string; label: string } {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const known = FRIENDLY_PROVIDER_MAP[lower];
  if (known) return known;

  const label = trimmed || "unknown";
  const slug =
    lower
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unknown";
  return { key: slug, label };
}

function formatBucketLabel(iso: string, range: TimeRangeKey): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (range === "1h" || range === "24h") {
    return date.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function pointMetricValue(
  point: ProviderSeriesPoint,
  metric: MetricKey,
): number {
  if (metric === "tokens") return point.tokens;
  if (metric === "cost") return point.costUsd;
  return point.traces;
}

function formatMetricValue(value: number, metric: MetricKey): string {
  if (!Number.isFinite(value)) return metric === "cost" ? "$0.00" : "0";
  if (metric === "tokens") return formatTokenCount(value);
  if (metric === "cost") return formatUsd(value);
  return Math.round(value).toLocaleString("en-US");
}

interface SeriesEntry {
  key: string;
  label: string;
}

export interface ProviderSeriesChartProps {
  points: readonly ProviderSeriesPoint[];
  range: TimeRangeKey;
  rangeLabel: string;
  error: string | null;
}

export function ProviderSeriesChart({
  points,
  range,
  rangeLabel,
  error,
}: ProviderSeriesChartProps) {
  const [metric, setMetric] = useState<MetricKey>("tokens");

  const { series, chartData, chartConfig } = useMemo(() => {
    if (points.length === 0) {
      return {
        series: [] as SeriesEntry[],
        chartData: [] as Record<string, string | number>[],
        chartConfig: {} as ChartConfig,
      };
    }

    const totals = new Map<
      string,
      { label: string; metricTotal: number; tokens: number; traces: number }
    >();

    for (const point of points) {
      const normalized = normalizeProvider(point.provider);
      const existing = totals.get(normalized.key) ?? {
        label: normalized.label,
        metricTotal: 0,
        tokens: 0,
        traces: 0,
      };
      existing.metricTotal += pointMetricValue(point, metric);
      existing.tokens += point.tokens;
      existing.traces += point.traces;
      totals.set(normalized.key, existing);
    }

    const sortedProviders = Array.from(totals.entries()).sort((a, b) => {
      if (b[1].metricTotal !== a[1].metricTotal) {
        return b[1].metricTotal - a[1].metricTotal;
      }
      if (b[1].tokens !== a[1].tokens) return b[1].tokens - a[1].tokens;
      if (b[1].traces !== a[1].traces) return b[1].traces - a[1].traces;
      return a[1].label.localeCompare(b[1].label);
    });

    const topProviders = sortedProviders.slice(0, MAX_PROVIDERS);
    const hasOther = sortedProviders.length > MAX_PROVIDERS;
    const topKeys = new Set(topProviders.map(([key]) => key));

    const otherKey = topKeys.has("other") ? "other-providers" : "other";
    const activeSeries: SeriesEntry[] = topProviders.map(([key, info]) => ({
      key,
      label: info.label,
    }));
    if (hasOther) {
      activeSeries.push({ key: otherKey, label: "Other" });
    }

    const config: ChartConfig = {};
    activeSeries.forEach((entry) => {
      config[entry.key] = {
        label: entry.label,
        color: providerSeriesColor(entry.key),
      };
    });

    const buckets = new Map<string, Record<string, string | number>>();
    for (const point of points) {
      let row = buckets.get(point.label);
      if (!row) {
        row = { label: formatBucketLabel(point.label, range) };
        for (const entry of activeSeries) {
          row[entry.key] = 0;
        }
        buckets.set(point.label, row);
      }

      const normalized = normalizeProvider(point.provider);
      const targetKey = topKeys.has(normalized.key) ? normalized.key : otherKey;
      row[targetKey] =
        Number(row[targetKey] ?? 0) + pointMetricValue(point, metric);
    }

    const orderedData = Array.from(buckets.entries())
      .sort(([isoA], [isoB]) => {
        const msA = Date.parse(isoA);
        const msB = Date.parse(isoB);
        if (Number.isFinite(msA) && Number.isFinite(msB)) return msA - msB;
        return isoA.localeCompare(isoB);
      })
      .map(([, row]) => row);

    return {
      series: activeSeries,
      chartData: orderedData,
      chartConfig: config,
    };
  }, [points, metric, range]);

  return (
    <Card className="flex w-full flex-col">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 pb-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Provider usage over time</CardTitle>
          <CardDescription>
            Stacked {METRIC_LABEL[metric]} across providers for{" "}
            {rangeLabel.toLowerCase()}.
          </CardDescription>
        </div>
        <Tabs
          value={metric}
          onValueChange={(value) => setMetric(value as MetricKey)}
          className="w-auto"
        >
          <TabsList className="h-8">
            <TabsTrigger value="tokens" className="px-2.5 text-xs">
              Tokens
            </TabsTrigger>
            <TabsTrigger value="cost" className="px-2.5 text-xs">
              Cost
            </TabsTrigger>
            <TabsTrigger value="sessions" className="px-2.5 text-xs">
              Sessions
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {error ? (
          <div className="flex h-72 items-center justify-center text-xs text-destructive/80">
            {error}
          </div>
        ) : chartData.length === 0 ? (
          <div className="flex h-72 items-center justify-center text-xs text-muted-foreground">
            No provider usage in this window yet.
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-72 w-full">
            <AreaChart
              data={chartData}
              margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                fontSize={11}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={52}
                allowDecimals={metric === "cost"}
                fontSize={11}
                tickFormatter={(value) =>
                  formatMetricValue(Number(value), metric)
                }
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    formatter={(value, name, item) => {
                      const key = String(name);
                      const label = chartConfig[key]?.label ?? key;
                      return (
                        <div className="flex flex-1 items-center justify-between gap-4">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="size-2.5 shrink-0 rounded-sm"
                              style={{ backgroundColor: item.color }}
                            />
                            <span className="text-muted-foreground">
                              {label}
                            </span>
                          </div>
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {formatMetricValue(Number(value), metric)}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              {series.map((entry) => (
                <Area
                  key={entry.key}
                  dataKey={entry.key}
                  name={entry.key}
                  type="monotone"
                  stackId="providers"
                  stroke={`var(--color-${entry.key})`}
                  fill={`var(--color-${entry.key})`}
                  fillOpacity={0.25}
                  strokeWidth={2}
                />
              ))}
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
