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
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { providerChartColor } from "@/components/usage/provider-colors";
import { formatTokenCount, formatUsd } from "@/lib/queries/pricing";
import type { ModelUsagePoint } from "@/lib/queries/types";

const chartConfig = {
  inputTokens: {
    label: "Input tokens (solid)",
    color: "var(--foreground)",
  },
  outputTokens: {
    label: "Output tokens (faint)",
    color: "color-mix(in oklab, var(--foreground) 45%, transparent)",
  },
} satisfies ChartConfig;

export function ModelUsageChart({
  data,
  totalCostUsd,
}: {
  data: readonly ModelUsagePoint[];
  totalCostUsd: number;
}) {
  const totalTokens = data.reduce((sum, item) => sum + item.totalTokens, 0);

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle>LLM token usage &amp; est. cost by model</CardTitle>
          <CardDescription>
            {data.length === 0
              ? "Include model, inputTokens, and outputTokens on llm spans to track usage."
              : `${totalTokens.toLocaleString("en-US")} total tokens across ${data.length} model${data.length === 1 ? "" : "s"}.`}
          </CardDescription>
        </div>
        <Badge variant="secondary" className="font-mono text-xs tabular-nums">
          Est. {formatUsd(totalCostUsd)}
        </Badge>
      </CardHeader>
      <CardContent className="flex-1 space-y-4 pt-2">
        {data.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
            No LLM token telemetry in range yet
          </div>
        ) : (
          <>
            <ChartContainer config={chartConfig} className="h-52 w-full">
              <BarChart
                data={[...data]}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis
                  dataKey="model"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  fontSize={11}
                  tickFormatter={(value: string) =>
                    value.length > 20 ? `${value.slice(0, 19)}…` : value
                  }
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  allowDecimals={false}
                  fontSize={11}
                  tickFormatter={(v) => formatTokenCount(Number(v))}
                />
                <ChartTooltip
                  cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                  content={<ChartTooltipContent />}
                />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  dataKey="inputTokens"
                  stackId="tokens"
                  fill="var(--color-inputTokens)"
                  radius={0}
                  maxBarSize={48}
                >
                  {data.map((m) => (
                    <Cell
                      key={m.model}
                      fill={providerChartColor(m.provider)}
                      fillOpacity={1}
                    />
                  ))}
                </Bar>
                <Bar
                  dataKey="outputTokens"
                  stackId="tokens"
                  fill="var(--color-outputTokens)"
                  radius={0}
                  maxBarSize={48}
                >
                  {data.map((m) => (
                    <Cell
                      key={m.model}
                      fill={providerChartColor(m.provider)}
                      fillOpacity={0.45}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ChartContainer>

            <div className="flex flex-wrap gap-2">
              {data.map((m) => (
                <div
                  key={m.model}
                  className="flex items-center gap-2 rounded-lg border bg-muted/30 px-2.5 py-1 text-xs"
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: providerChartColor(m.provider) }}
                  />
                  <span className="font-mono font-medium text-foreground">
                    {m.model}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {m.calls} call{m.calls === 1 ? "" : "s"}
                  </span>
                  <span className="font-mono font-medium text-foreground tabular-nums">
                    {formatUsd(m.costUsd)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
