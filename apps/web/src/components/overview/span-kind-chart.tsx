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
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { stackByProvider } from "@/components/usage/provider-stack";
import type { SpanKindPoint } from "@/lib/queries/types";

export function SpanKindChart({
  data,
}: {
  data: readonly SpanKindPoint[];
}) {
  const { keys, config, data: rows } = stackByProvider(data);
  const total = data.reduce((sum, item) => sum + item.count, 0);

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle>Span breakdown by kind</CardTitle>
        <CardDescription>
          {total === 0
            ? "Where your agents spend steps (LLM, tool, retriever…)."
            : `${total.toLocaleString("en-US")} recorded step${total === 1 ? "" : "s"} across ${data.length} span kind${data.length === 1 ? "" : "s"}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1 pt-2">
        {data.length === 0 ? (
          <div className="flex h-52 items-center justify-center text-xs text-muted-foreground">
            No span telemetry in range
          </div>
        ) : (
          <ChartContainer config={config} className="h-52 w-full">
            <BarChart
              data={rows}
              margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="kind"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                fontSize={11}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={44}
                allowDecimals={false}
                fontSize={11}
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={<ChartTooltipContent />}
              />
              <ChartLegend content={<ChartLegendContent />} />
              {keys.map((key) => (
                <Bar
                  key={key}
                  dataKey={key}
                  stackId="providers"
                  fill={`var(--color-${key})`}
                  stroke="var(--card)"
                  strokeWidth={1}
                  maxBarSize={44}
                />
              ))}
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
