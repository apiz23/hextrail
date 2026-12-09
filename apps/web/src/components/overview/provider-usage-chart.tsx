"use client";

import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { formatPercent } from "@/lib/format";
import { formatTokenCount, formatUsd } from "@/lib/queries/pricing";
import type { ProviderUsagePoint } from "@/lib/queries/types";

const PROVIDER_META: Record<string, { label: string; color: string }> = {
  claude: { label: "Claude", color: "var(--chart-3)" },
  "claude-code": { label: "Claude", color: "var(--chart-3)" },
  codex: { label: "Codex", color: "var(--chart-2)" },
  antigravity: { label: "Antigravity", color: "var(--chart-1)" },
  gemini: { label: "Gemini", color: "var(--chart-4)" },
  sdk: { label: "SDK / OTLP", color: "var(--chart-5)" },
  otlp: { label: "SDK / OTLP", color: "var(--chart-5)" },
  custom: { label: "SDK / OTLP", color: "var(--chart-5)" },
};

const chartConfig = {
  totalTokens: {
    label: "Total tokens",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

function getProviderMeta(raw: string): { label: string; color: string } {
  const key = raw.trim().toLowerCase();
  return (
    PROVIDER_META[key] ?? {
      label: raw,
      color: "var(--muted-foreground)",
    }
  );
}

export function ProviderUsageChart({
  data,
}: {
  data: readonly ProviderUsagePoint[];
}) {
  const totalSessions = data.reduce((sum, item) => sum + item.traces, 0);
  const totalTokens = data.reduce((sum, item) => sum + item.totalTokens, 0);
  const totalCostUsd = data.reduce((sum, item) => sum + item.costUsd, 0);

  const chartData = data.map((item) => {
    const meta = getProviderMeta(item.provider);
    return {
      ...item,
      label: meta.label,
      color: meta.color,
    };
  });

  return (
    <Card className="rounded-lg">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle>Usage by provider</CardTitle>
          <CardDescription>
            {data.length === 0
              ? "Sync local Claude Code, Codex, Antigravity, or Gemini sessions, or ingest via SDK/OTLP."
              : `${totalSessions.toLocaleString("en-US")} session${totalSessions === 1 ? "" : "s"} · ${formatTokenCount(totalTokens)} tokens across ${data.length} provider${data.length === 1 ? "" : "s"}.`}
          </CardDescription>
        </div>
        {data.length > 0 ? (
          <Badge
            variant="secondary"
            className="rounded-lg font-mono text-xs tabular-nums"
          >
            {formatUsd(totalCostUsd)}
          </Badge>
        ) : null}
      </CardHeader>
      <CardContent className="pt-2">
        {data.length === 0 ? (
          <div className="flex h-44 items-center justify-center text-xs text-muted-foreground">
            No provider telemetry in range yet
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3">
              <ChartContainer config={chartConfig} className="h-52 w-full">
                <BarChart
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
                    width={48}
                    allowDecimals={false}
                    fontSize={11}
                    tickFormatter={(v) => formatTokenCount(Number(v))}
                  />
                  <ChartTooltip
                    cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                    content={<ChartTooltipContent />}
                  />
                  <Bar dataKey="totalTokens" radius={0} maxBarSize={48}>
                    {chartData.map((entry) => (
                      <Cell key={entry.provider} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            </div>

            <div className="space-y-2 lg:col-span-2">
              {chartData.map((entry) => {
                const denom = Math.max(
                  entry.inputTokens,
                  entry.cacheReadTokens + entry.cacheWriteTokens,
                );
                const cacheHit = denom > 0 ? entry.cacheReadTokens / denom : 0;

                return (
                  <div
                    key={entry.provider}
                    className="flex items-center justify-between gap-3 border bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2 shrink-0"
                          style={{ backgroundColor: entry.color }}
                        />
                        <span className="truncate font-medium text-foreground">
                          {entry.label}
                        </span>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {entry.traces} session{entry.traces === 1 ? "" : "s"}
                        </span>
                      </div>
                      <div className="pl-4 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {formatTokenCount(entry.totalTokens)} tok
                        {entry.cacheReadTokens > 0
                          ? ` · ${formatPercent(cacheHit)} cache hit`
                          : ""}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-medium text-foreground tabular-nums">
                      {formatUsd(entry.costUsd)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
