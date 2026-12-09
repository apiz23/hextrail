"use client";

import { Cell, Label, Pie, PieChart } from "recharts";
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
import type { StatusBreakdownPoint } from "@/lib/queries/types";

const chartConfig = {
  ok: {
    label: "Succeeded",
    color: "var(--chart-2)",
  },
  error: {
    label: "Failed",
    color: "var(--destructive)",
  },
  running: {
    label: "Running",
    color: "var(--chart-3)",
  },
} satisfies ChartConfig;

export function StatusDonutChart({
  data,
}: {
  data: readonly StatusBreakdownPoint[];
}) {
  const total = data.reduce((sum, item) => sum + item.count, 0);
  const nonZero = data
    .filter((d) => d.count > 0)
    .map((d) => ({
      name: d.status,
      value: d.count,
      fill: `var(--color-${d.status})`,
    }));

  const okCount = data.find((d) => d.status === "ok")?.count ?? 0;
  const successPct = total > 0 ? Math.round((okCount / total) * 100) : 0;

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle>Status breakdown</CardTitle>
        <CardDescription>
          {total === 0
            ? "No traces recorded yet."
            : `${successPct}% success rate across ${total} run${total === 1 ? "" : "s"}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center justify-center gap-3 pt-0">
        {total === 0 ? (
          <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
            Send traces to view distribution
          </div>
        ) : (
          <>
            <ChartContainer
              config={chartConfig}
              className="mx-auto aspect-square h-48 w-full max-w-[210px]"
            >
              <PieChart>
                <ChartTooltip
                  cursor={false}
                  content={<ChartTooltipContent hideLabel nameKey="name" />}
                />
                <Pie
                  data={nonZero}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={52}
                  outerRadius={76}
                  strokeWidth={3}
                  paddingAngle={2}
                >
                  {nonZero.map((entry) => (
                    <Cell key={entry.name} fill={entry.fill} />
                  ))}
                  <Label
                    content={({ viewBox }) => {
                      if (viewBox && "cx" in viewBox && "cy" in viewBox) {
                        return (
                          <text
                            x={viewBox.cx}
                            y={viewBox.cy}
                            textAnchor="middle"
                            dominantBaseline="middle"
                          >
                            <tspan
                              x={viewBox.cx}
                              y={viewBox.cy}
                              className="fill-foreground text-2xl font-bold tabular-nums"
                            >
                              {total.toLocaleString("en-US")}
                            </tspan>
                            <tspan
                              x={viewBox.cx}
                              y={(viewBox.cy ?? 0) + 18}
                              className="fill-muted-foreground text-xs"
                            >
                              Traces
                            </tspan>
                          </text>
                        );
                      }
                      return null;
                    }}
                  />
                </Pie>
              </PieChart>
            </ChartContainer>

            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs">
              {data.map((item) => (
                <div key={item.status} className="flex items-center gap-1.5">
                  <span
                    className="inline-block size-2.5 rounded-lg"
                    style={{
                      backgroundColor: chartConfig[item.status].color,
                    }}
                  />
                  <span className="text-muted-foreground">
                    {chartConfig[item.status].label}
                  </span>
                  <span className="font-medium tabular-nums text-foreground">
                    {item.count}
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
