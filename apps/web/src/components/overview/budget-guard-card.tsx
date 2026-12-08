"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatUsd } from "@/lib/queries/pricing";
import { cn } from "@/lib/utils";

const BUDGET_STORAGE_KEY = "hextrail:daily-budget-usd";

export function BudgetGuardCard({
  todayCostUsd,
  loopingTraceCount,
}: {
  todayCostUsd: number;
  loopingTraceCount: number;
}) {
  const [dailyCapUsd, setDailyCapUsd] = useState(5);

  useEffect(() => {
    const raw = localStorage.getItem(BUDGET_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) setDailyCapUsd(parsed);
    }
  }, []);

  function onCapChange(value: string) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0 && num <= 10000) {
      setDailyCapUsd(num);
      localStorage.setItem(BUDGET_STORAGE_KEY, String(num));
    }
  }

  const pct = Math.min(Math.round((todayCostUsd / dailyCapUsd) * 100), 100);
  const overBudget = todayCostUsd > dailyCapUsd;
  const hasAlert = overBudget || loopingTraceCount > 0;

  return (
    <Card className={cn(hasAlert && "border-destructive/40")}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            {hasAlert ? (
              <AlertTriangle aria-hidden="true" className="size-4 text-destructive" />
            ) : (
              <ShieldCheck aria-hidden="true" className="size-4 text-success" />
            )}
            Daily budget &amp; loop guardrails
          </CardTitle>
          <CardDescription>
            Tracks today&apos;s estimated spend and flags runaway traces (&ge; 20 spans).
          </CardDescription>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="daily-cap-input" className="text-muted-foreground">
            Daily cap ($)
          </label>
          <Input
            id="daily-cap-input"
            type="number"
            min={0.5}
            step={0.5}
            value={dailyCapUsd}
            onChange={(e) => onCapChange(e.target.value)}
            className="h-7 w-20 font-mono text-xs"
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-mono font-medium tabular-nums">
            {formatUsd(todayCostUsd)} / {formatUsd(dailyCapUsd)} today
          </span>
          <div className="flex items-center gap-2">
            <Badge
              variant={overBudget ? "destructive" : "secondary"}
              className="text-[11px] tabular-nums"
            >
              {pct}% of cap
            </Badge>
            <Badge
              variant={loopingTraceCount > 0 ? "destructive" : "outline"}
              className="text-[11px] tabular-nums"
            >
              {loopingTraceCount} loop{loopingTraceCount === 1 ? "" : "s"} (&ge;20 spans)
            </Badge>
          </div>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full transition-all duration-300",
              overBudget
                ? "bg-destructive"
                : pct >= 80
                  ? "bg-warning"
                  : "bg-primary",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      </CardContent>
    </Card>
  );
}
