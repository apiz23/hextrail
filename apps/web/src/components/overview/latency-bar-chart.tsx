"use client";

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
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { providerChartColor } from "@/components/usage/provider-colors";
import type { AgentLatencyPoint } from "@/lib/queries/types";
import { formatDuration } from "@/lib/format";

const chartConfig = {
  avgMs: {
    label: "Avg latency (ms)",
    color: "var(--chart-4)",
  },
} satisfies ChartConfig;

function formatAxisDuration(ms: number): string {
  if (ms <= 0) return "0";
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

export function LatencyBarChart({
  data,
}: {
  data: readonly AgentLatencyPoint[];
}) {
  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle>Latency by agent</CardTitle>
        <CardDescription>
          Slowest workflows by average duration in range.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {data.length === 0 ? (
          <div className="flex h-52 items-center justify-center text-xs text-muted-foreground">
            No completed traces in range
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-52 w-full">
            <BarChart
              data={[...data]}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid horizontal={false} strokeDasharray="3 3" />
              <XAxis
                type="number"
                tickLine={false}
                axisLine={false}
                fontSize={11}
                tickFormatter={(value: number) => formatAxisDuration(value)}
              />
              <YAxis
                type="category"
                dataKey="name"
                tickLine={false}
                axisLine={false}
                width={150}
                fontSize={11}
                tickFormatter={(value: string) =>
                  value.length > 24 ? `${value.slice(0, 23)}…` : value
                }
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={
                  <ChartTooltipContent
                    formatter={(value) => formatDuration(Number(value))}
                  />
                }
              />
              <Bar
                dataKey="avgMs"
                radius={[0, 4, 4, 0]}
                barSize={20}
              >
                {data.map((entry) => (
                  <Cell
                    key={entry.name}
                    // Synced sessions are named "<provider> · <workspace>".
                    fill={providerChartColor(entry.name.split(" · ")[0])}
                  />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
