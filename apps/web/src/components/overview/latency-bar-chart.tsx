"use client";

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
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
import type { AgentLatencyPoint } from "@/lib/queries/types";

const chartConfig = {
  avgMs: {
    label: "Avg latency (ms)",
    color: "var(--chart-4)",
  },
} satisfies ChartConfig;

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
          Slowest workflows by average duration (ms) in range.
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
                unit="ms"
              />
              <YAxis
                type="category"
                dataKey="name"
                tickLine={false}
                axisLine={false}
                width={92}
                fontSize={11}
                tickFormatter={(value: string) =>
                  value.length > 13 ? `${value.slice(0, 12)}…` : value
                }
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={<ChartTooltipContent />}
              />
              <Bar
                dataKey="avgMs"
                fill="var(--color-avgMs)"
                radius={0}
                barSize={20}
              />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
