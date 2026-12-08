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
import type { SpanKindPoint } from "@/lib/queries/types";

const KIND_COLORS: Record<string, string> = {
  llm: "var(--chart-1)",
  tool: "var(--chart-2)",
  retriever: "var(--chart-3)",
  agent: "var(--chart-4)",
  chain: "var(--chart-5)",
  custom: "var(--muted-foreground)",
};

const chartConfig = {
  count: {
    label: "Spans",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

export function SpanKindChart({
  data,
}: {
  data: readonly SpanKindPoint[];
}) {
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
          <ChartContainer config={chartConfig} className="h-52 w-full">
            <BarChart
              data={[...data]}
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
                width={32}
                allowDecimals={false}
                fontSize={11}
              />
              <ChartTooltip
                cursor={{ fill: "var(--muted)", opacity: 0.35 }}
                content={<ChartTooltipContent />}
              />
              <Bar dataKey="count" radius={0} maxBarSize={44}>
                {data.map((entry) => (
                  <Cell
                    key={entry.kind}
                    fill={KIND_COLORS[entry.kind] ?? "var(--chart-1)"}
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
