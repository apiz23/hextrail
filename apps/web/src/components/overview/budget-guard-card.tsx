"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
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
const DEFAULT_DAILY_CAP_USD = 5;

export function BudgetGuardCard({
  todayCostUsd,
  loopingTraceCount,
  initialDailyCapUsd,
}: {
  todayCostUsd: number;
  loopingTraceCount: number;
  initialDailyCapUsd?: number;
}) {
  const initialCap =
    typeof initialDailyCapUsd === "number" &&
    Number.isFinite(initialDailyCapUsd) &&
    initialDailyCapUsd > 0
      ? initialDailyCapUsd
      : DEFAULT_DAILY_CAP_USD;

  const [dailyCapUsd, setDailyCapUsd] = useState(initialCap);
  const [draftValue, setDraftValue] = useState(String(initialCap));
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "local">("idle");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevInitialCapRef = useRef(initialDailyCapUsd);

  useEffect(() => {
    if (
      typeof initialDailyCapUsd === "number" &&
      Number.isFinite(initialDailyCapUsd) &&
      initialDailyCapUsd > 0
    ) {
      if (prevInitialCapRef.current !== initialDailyCapUsd) {
        prevInitialCapRef.current = initialDailyCapUsd;
        setDailyCapUsd(initialDailyCapUsd);
        setDraftValue(String(initialDailyCapUsd));
      }
      return () => {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      };
    }

    let cancelled = false;

    async function loadBudget() {
      try {
        const res = await fetch("/api/settings", { cache: "no-store" });
        if (res.ok) {
          const body = (await res.json()) as {
            settings?: { dailyBudgetUsd?: unknown };
          };
          const cap = body?.settings?.dailyBudgetUsd;
          if (!cancelled && typeof cap === "number" && Number.isFinite(cap) && cap > 0) {
            setDailyCapUsd(cap);
            setDraftValue(String(cap));
            return;
          }
        }
      } catch {
        // Fall back to localStorage below.
      }

      if (cancelled) return;
      try {
        const raw = localStorage.getItem(BUDGET_STORAGE_KEY);
        if (raw) {
          const parsed = Number(raw);
          if (Number.isFinite(parsed) && parsed > 0) {
            setDailyCapUsd(parsed);
            setDraftValue(String(parsed));
          }
        }
      } catch {
        // Ignore storage restrictions.
      }
    }

    void loadBudget();
    return () => {
      cancelled = true;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [initialDailyCapUsd]);

  async function persistCap(nextCap: number) {
    setSaveState("saving");
    try {
      localStorage.setItem(BUDGET_STORAGE_KEY, String(nextCap));
    } catch {
      // Ignore storage errors.
    }

    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailyBudgetUsd: nextCap }),
      });
      if (res.ok) {
        setSaveState("saved");
        return;
      }
      setSaveState("local");
    } catch {
      setSaveState("local");
    }
  }

  function onCapChange(value: string) {
    setDraftValue(value);
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0 || num > 100_000) return;

    setDailyCapUsd(num);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void persistCap(num);
    }, 350);
  }

  function onCapBlur() {
    const num = Number(draftValue);
    if (!Number.isFinite(num) || num <= 0 || num > 100_000) {
      setDraftValue(String(dailyCapUsd));
      return;
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      void persistCap(num);
    }
  }

  const pct = Math.min(Math.round((todayCostUsd / dailyCapUsd) * 100), 100);
  const overBudget = todayCostUsd > dailyCapUsd;
  const hasAlert = overBudget || loopingTraceCount > 0;

  return (
    <Card className={cn("rounded-lg", hasAlert && "border-destructive/40")}>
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
            Tracks today&apos;s estimated spend (saved to SQLite) and flags runaway traces (&ge; 20 spans).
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
            max={100000}
            step={0.5}
            value={draftValue}
            onChange={(e) => onCapChange(e.target.value)}
            onBlur={onCapBlur}
            className="h-7 w-24 rounded-lg font-mono text-xs tabular-nums"
          />
          <span aria-live="polite" className="text-[11px] text-muted-foreground">
            {saveState === "saving"
              ? "Saving…"
              : saveState === "saved"
                ? "Saved"
                : saveState === "local"
                  ? "Saved locally"
                  : null}
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-mono font-medium tabular-nums">
            {formatUsd(todayCostUsd)} / {formatUsd(dailyCapUsd)} today
          </span>
          <div className="flex items-center gap-2">
            <Badge
              variant={overBudget ? "destructive" : "secondary"}
              className="rounded-lg text-[11px] tabular-nums"
            >
              {pct}% of cap
            </Badge>
            {loopingTraceCount > 0 ? (
              <Link href="/traces?loops=1">
                <Badge
                  variant="destructive"
                  className="rounded-lg text-[11px] tabular-nums hover:opacity-90"
                >
                  {loopingTraceCount} loop{loopingTraceCount === 1 ? "" : "s"} (&ge;20 spans)
                </Badge>
              </Link>
            ) : (
              <Badge
                variant="outline"
                className="rounded-lg text-[11px] tabular-nums"
              >
                0 loops (&ge;20 spans)
              </Badge>
            )}
          </div>
        </div>

        <div
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Daily budget usage"
          className="h-2 w-full overflow-hidden rounded-lg bg-muted"
        >
          <div
            className={cn(
              "h-full rounded-lg transition-all duration-300",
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
