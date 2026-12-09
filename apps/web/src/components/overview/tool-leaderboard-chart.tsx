"use client";

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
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
import type { ToolLeaderboardPoint } from "@/lib/queries/types";

const chartConfig = {
  calls: {
    label: "Calls",
    color: "var(--chart-2)",
  },
  errors: {
    label: "Errors",
    color: "var(--destructive)",
  },
} satisfies ChartConfig;

export function ToolLeaderboardChart({
  data,
}: {
  data: readonly ToolLeaderboardPoint[];
}) {
  const totalCalls = data.reduce((sum, item) => sum + item.calls, 0);

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle>Tools &amp; skills leaderboard</CardTitle>
          <CardDescription>
            {data.length === 0
              ? "Tag spans with skill/tool attributes or sync local sessions to see top tools."
              : `${totalCalls.toLocaleString("en-US")} tool & skill calls across ${data.length} top entries.`}
          </CardDescription>
        </div>
        {data.length > 0 ? (
          <Badge variant="secondary" className="text-xs tabular-nums">
            Top {data.length}
          </Badge>
        ) : null}
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {data.length === 0 ? (
          <div className="flex h-52 items-center justify-center text-xs text-muted-foreground">
            No tool or skill telemetry in range yet
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-56 w-full">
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
                allowDecimals={false}
                fontSize={11}
              />
              <YAxis
                type="category"
                dataKey="name"
                tickLine={false}
                axisLine={false}
                width={96}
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
                dataKey="calls"
                fill="var(--color-calls)"
                radius={0}
                barSize={18}
              />
              <Bar
                dataKey="errors"
                fill="var(--color-errors)"
                radius={0}
                barSize={18}
              />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
