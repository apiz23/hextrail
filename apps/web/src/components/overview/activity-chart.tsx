"use client";

import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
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
import type { TimeRangeKey } from "@/lib/data/time-ranges";
import type { ActivityPoint } from "@/lib/queries/types";

const chartConfig = {
  traces: {
    label: "Traces",
    color: "var(--chart-1)",
  },
  errors: {
    label: "Errors",
    color: "var(--destructive)",
  },
} satisfies ChartConfig;

function formatBucketLabel(iso: string, range: TimeRangeKey): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (range === "1h" || range === "24h") {
    return date.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function ActivityChart({
  points,
  range,
}: {
  points: readonly ActivityPoint[];
  range: TimeRangeKey;
}) {
  const [mode, setMode] = useState<"area" | "bar">("area");

  const data = points.map((point) => ({
    ...point,
    label: formatBucketLabel(point.label, range),
  }));

  const total = data.reduce((sum, point) => sum + point.traces, 0);
  const errors = data.reduce((sum, point) => sum + point.errors, 0);

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle>Trace activity</CardTitle>
          <CardDescription>
            {total === 0
              ? "No traces in this window yet."
              : `${total.toLocaleString("en-US")} trace${total === 1 ? "" : "s"} (${errors} error${errors === 1 ? "" : "s"}) in this window.`}
          </CardDescription>
        </div>
        <Tabs
          value={mode}
          onValueChange={(v) => setMode(v as "area" | "bar")}
          className="w-auto"
        >
          <TabsList className="h-8">
            <TabsTrigger value="area" className="px-2.5 text-xs">
              Area
            </TabsTrigger>
            <TabsTrigger value="bar" className="px-2.5 text-xs">
              Bar
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        <ChartContainer config={chartConfig} className="h-60 w-full">
          {mode === "area" ? (
            <AreaChart
              data={data}
              margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            >
              <defs>
                <linearGradient id="fillTraces" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="5%"
                    stopColor="var(--color-traces)"
                    stopOpacity={0.32}
                  />
                  <stop
                    offset="95%"
                    stopColor="var(--color-traces)"
                    stopOpacity={0.02}
                  />
                </linearGradient>
                <linearGradient id="fillErrors" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="5%"
                    stopColor="var(--color-errors)"
                    stopOpacity={0.35}
                  />
                  <stop
                    offset="95%"
                    stopColor="var(--color-errors)"
                    stopOpacity={0.02}
                  />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={16}
                fontSize={11}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={32}
                allowDecimals={false}
                fontSize={11}
              />
              <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Area
                dataKey="traces"
                type="monotone"
                fill="url(#fillTraces)"
                stroke="var(--color-traces)"
                strokeWidth={2}
              />
              <Area
                dataKey="errors"
                type="monotone"
                fill="url(#fillErrors)"
                stroke="var(--color-errors)"
                strokeWidth={2}
              />
            </AreaChart>
          ) : (
            <BarChart
              data={data}
              margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={16}
                fontSize={11}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={32}
                allowDecimals={false}
                fontSize={11}
              />
              <ChartTooltip content={<ChartTooltipContent />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar
                dataKey="traces"
                fill="var(--color-traces)"
                radius={0}
              />
              <Bar
                dataKey="errors"
                fill="var(--color-errors)"
                radius={0}
              />
            </BarChart>
          )}
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
