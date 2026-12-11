"use client";

import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";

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
import { providerChartColor } from "@/components/usage/provider-colors";
import type { ProviderUsagePoint } from "@/lib/queries/types";

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  "claude-code": "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  gemini: "Gemini",
  sdk: "SDK / OTLP",
  otlp: "SDK / OTLP",
  custom: "SDK / OTLP",
};

const tokenMixConfig = {
  input: {
    label: "Input",
    color: "var(--chart-1)",
  },
  output: {
    label: "Output",
    color: "var(--chart-2)",
  },
  cacheRead: {
    label: "Cache read",
    color: "var(--chart-3)",
  },
  cacheWrite: {
    label: "Cache write",
    color: "var(--chart-4)",
  },
} satisfies ChartConfig;

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000_000) {
    return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(n));
}

export function formatProviderName(raw: string): string {
  const key = raw.trim().toLowerCase();
  return PROVIDER_LABELS[key] ?? raw;
}

function providerCombinedTokens(point: ProviderUsagePoint): number {
  return (
    point.inputTokens +
    point.outputTokens +
    point.cacheReadTokens +
    point.cacheWriteTokens
  );
}

function truncateLabel(value: string, maxLength: number): string {
  return value.length > maxLength
    ? `${value.slice(0, maxLength - 1)}…`
    : value;
}

export function SpendByProviderCard({
  data,
}: {
  data: readonly ProviderUsagePoint[];
}) {
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");

  const chartConfig = useMemo(
    () =>
      ({
        value: {
          label: metric === "cost" ? "Spend" : "Tokens",
          color: "var(--chart-1)",
        },
      }) satisfies ChartConfig,
    [metric],
  );

  const chartData = useMemo(() => {
    const rows = data.map((item) => ({
      key: item.provider,
      provider: formatProviderName(item.provider),
      value: metric === "cost" ? item.costUsd : providerCombinedTokens(item),
      costUsd: item.costUsd,
      tokens: providerCombinedTokens(item),
    }));

    rows.sort((a, b) => b.value - a.value);

    return rows.map((row) => ({
      ...row,
      fill: providerChartColor(row.key),
    }));
  }, [data, metric]);

  const totalCost = useMemo(
    () => data.reduce((sum, item) => sum + item.costUsd, 0),
    [data],
  );
  const totalTokens = useMemo(
    () => data.reduce((sum, item) => sum + providerCombinedTokens(item), 0),
    [data],
  );

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 pb-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Spend by provider</CardTitle>
          <CardDescription>
            {data.length === 0
              ? "Compare estimated cost and token volume across providers."
              : metric === "cost"
                ? `${formatUsd(totalCost)} across ${data.length} provider${data.length === 1 ? "" : "s"}, sorted highest first.`
                : `${formatTokenCount(totalTokens)} tokens across ${data.length} provider${data.length === 1 ? "" : "s"}, sorted highest first.`}
          </CardDescription>
        </div>
        <Tabs
          value={metric}
          onValueChange={(value) => setMetric(value as "cost" | "tokens")}
          className="w-auto"
        >
          <TabsList className="h-8">
            <TabsTrigger value="cost" className="px-2.5 text-xs">
              Cost
            </TabsTrigger>
            <TabsTrigger value="tokens" className="px-2.5 text-xs">
              Tokens
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {chartData.length === 0 ? (
          <div className="flex h-72 items-center justify-center text-xs text-muted-foreground">
            No usage in this window yet.
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-72 w-full">
            <BarChart
              data={chartData}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid horizontal={false} strokeDasharray="3 3" />
              <XAxis
                type="number"
                tickLine={false}
                axisLine={false}
                fontSize={11}
                tickFormatter={(value) =>
                  metric === "cost"
                    ? formatUsd(Number(value))
                    : formatTokenCount(Number(value))
                }
              />
              <YAxis
                type="category"
                dataKey="provider"
                tickLine={false}
                axisLine={false}
                width={120}
                fontSize={11}
                tickFormatter={(value: string) => truncateLabel(value, 16)}
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={
                  <ChartTooltipContent
                    formatter={(value, _name, item) => {
                      const numeric = Number(value);
                      const dotColor =
                        (item.payload as { fill?: string } | undefined)?.fill ??
                        "var(--chart-1)";
                      return (
                        <div className="flex flex-1 items-center justify-between gap-4">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="size-2.5 shrink-0 rounded-sm"
                              style={{ backgroundColor: dotColor }}
                            />
                            <span className="text-muted-foreground">
                              {metric === "cost" ? "Spend" : "Tokens"}
                            </span>
                          </div>
                          <span className="font-mono font-medium text-foreground tabular-nums">
                            {metric === "cost"
                              ? formatUsd(numeric)
                              : formatTokenCount(numeric)}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              <Bar dataKey="value" radius={0} maxBarSize={32}>
                {chartData.map((entry) => (
                  <Cell key={entry.key} fill={entry.fill} />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

export function TokenMixByProviderCard({
  data,
}: {
  data: readonly ProviderUsagePoint[];
}) {
  const chartData = useMemo(
    () =>
      [...data]
        .sort((a, b) => providerCombinedTokens(b) - providerCombinedTokens(a))
        .map((item) => ({
          key: item.provider,
          provider: formatProviderName(item.provider),
          input: item.inputTokens,
          output: item.outputTokens,
          cacheRead: item.cacheReadTokens,
          cacheWrite: item.cacheWriteTokens,
        })),
    [data],
  );

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle>Token mix by provider</CardTitle>
        <CardDescription>
          Input, output, cache read, and cache write tokens stacked per provider.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {chartData.length === 0 ? (
          <div className="flex h-72 items-center justify-center text-xs text-muted-foreground">
            No usage in this window yet.
          </div>
        ) : (
          <ChartContainer config={tokenMixConfig} className="h-72 w-full">
            <BarChart
              data={chartData}
              margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="provider"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                fontSize={11}
                tickFormatter={(value: string) => truncateLabel(value, 14)}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={48}
                allowDecimals={false}
                fontSize={11}
                tickFormatter={(value) => formatTokenCount(Number(value))}
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={
                  <ChartTooltipContent
                    formatter={(value, name, item) => {
                      const key = String(name) as keyof typeof tokenMixConfig;
                      const label = tokenMixConfig[key]?.label ?? String(name);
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
                            {formatTokenCount(Number(value))}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar
                dataKey="input"
                stackId="tokens"
                fill="var(--color-input)"
                radius={0}
                maxBarSize={48}
              />
              <Bar
                dataKey="output"
                stackId="tokens"
                fill="var(--color-output)"
                radius={0}
                maxBarSize={48}
              />
              <Bar
                dataKey="cacheRead"
                stackId="tokens"
                fill="var(--color-cacheRead)"
                radius={0}
                maxBarSize={48}
              />
              <Bar
                dataKey="cacheWrite"
                stackId="tokens"
                fill="var(--color-cacheWrite)"
                radius={0}
                maxBarSize={48}
              />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
