"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Copy,
  Ellipsis,
  ExternalLink,
  Hexagon,
  RefreshCw,
} from "lucide-react";

import { ThemeSwitcher } from "@/components/theme-switcher";
import {
  providerChartColor,
  providerLabel,
} from "@/components/usage/provider-colors";
import type { WidgetSnapshot, WidgetWindow } from "@/lib/queries/widget";
import { cn } from "@/lib/utils";
import { totalTokens } from "@/lib/tokens";

const WINDOWS: readonly WidgetWindow[] = ["1h", "24h", "7d", "30d"];
const POLL_INTERVAL_MS = 15_000;
const SHOW_BUDGET_KEY = "hextrail:widget-show-budget";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function formatUsd(v: number): string {
  if (!Number.isFinite(v)) return "$0.00";
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

function formatUsdShort(v: number): string {
  if (!Number.isFinite(v)) return "$0";
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
}

function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  const fmt = (val: number, unit: string) =>
    `${val >= 10 ? Math.round(val) : val.toFixed(1).replace(/\.0$/, "")}${unit}`;
  if (n >= 1e9) return fmt(n / 1e9, "B");
  if (n >= 1e6) return fmt(n / 1e6, "M");
  if (n >= 1e3) return fmt(n / 1e3, "k");
  return String(Math.round(n));
}

function formatDelta(deltaPct: number | null): {
  text: string;
  tone: "up" | "down" | "flat";
} {
  if (deltaPct === null) return { text: "new vs prev", tone: "up" };
  if (!Number.isFinite(deltaPct) || Math.abs(deltaPct) < 0.05) {
    return { text: "0% vs prev", tone: "flat" };
  }
  const abs = Math.abs(deltaPct);
  const numStr =
    abs >= 10 ? String(Math.round(abs)) : abs.toFixed(1).replace(/\.0$/, "");
  return deltaPct > 0
    ? { text: `+${numStr}% vs prev`, tone: "up" }
    : { text: `-${numStr}% vs prev`, tone: "down" };
}

function formatAgo(iso: string | null, nowIso: string): string {
  if (!iso) return "never";
  const from = Date.parse(iso);
  const now = Date.parse(nowIso);
  if (!Number.isFinite(from)) return "never";
  const s = Math.max(0, Math.round(((Number.isFinite(now) ? now : Date.now()) - from) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatBucketShort(rawLabel: string, win: WidgetWindow): string {
  const ms = Date.parse(rawLabel);
  if (!Number.isFinite(ms)) return rawLabel;
  const dt = new Date(ms);
  if (win === "7d" || win === "30d") {
    return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function shortenModel(name: string): string {
  const cleaned = name.replace(/-\d{8}$/, "").replace(/^(?:anthropic|openai|google)\//i, "");
  return cleaned.length > 22 ? `${cleaned.slice(0, 21)}…` : cleaned;
}

/**
 * Smooth cubic-out numeric interpolation (`requestAnimationFrame`), snapping
 * immediately under `prefers-reduced-motion`.
 */
function useAnimatedNumber(target: number, durationMs = 340): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const startVal = currentRef.current;
    if (startVal === target || prefersReducedMotion()) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    function step(now: number) {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (target - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        currentRef.current = target;
      }
    }

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return display;
}

/**
 * Smoothly morphs normalized chart series arrays across window transitions.
 */
function useAnimatedSeries(target: readonly number[], durationMs = 360): number[] {
  const [values, setValues] = useState<number[]>(() => [...target]);
  const currentRef = useRef<number[]>([...target]);

  useEffect(() => {
    const prev = currentRef.current;
    if (
      prefersReducedMotion() ||
      (prev.length === target.length && prev.every((v, i) => v === target[i]))
    ) {
      const copy = [...target];
      currentRef.current = copy;
      setValues(copy);
      return;
    }

    const from = target.map((_, i) => prev[i] ?? 0);
    let rafId = 0;
    const startTime = performance.now();

    function step(now: number) {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = target.map((end, i) => from[i] + (end - from[i]) * eased);
      currentRef.current = next;
      setValues(next);
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        currentRef.current = [...target];
      }
    }

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return values;
}

/** Builds a smooth monotone-ish cubic Bezier SVG path through points. */
function buildSmoothPath(pts: readonly { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const midX = ((p0.x + p1.x) / 2).toFixed(2);
    d += ` C ${midX} ${p0.y.toFixed(2)}, ${midX} ${p1.y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return d;
}

export function WidgetHud({
  initialSnapshot,
}: {
  initialSnapshot: WidgetSnapshot;
}) {
  const [snapshot, setSnapshot] = useState<WidgetSnapshot>(initialSnapshot);
  const [activeWindow, setActiveWindow] = useState<WidgetWindow>(
    initialSnapshot.window,
  );
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [showBudget, setShowBudget] = useState(false);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);
  const [hoveredProvider, setHoveredProvider] = useState<string | null>(null);
  const [hoveredModel, setHoveredModel] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");
  const [isVisible, setIsVisible] = useState(true);

  const abortRef = useRef<AbortController | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const loadWindow = useCallback(async (win: WidgetWindow, silent = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (!silent) setLoading(true);
    setFetchError(null);

    try {
      const res = await fetch(`/api/widget?window=${encodeURIComponent(win)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const next = (await res.json()) as WidgetSnapshot;
      if (!controller.signal.aborted) {
        setSnapshot(next);
        setScrubIdx(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (!controller.signal.aborted) {
        setFetchError("Unable to refresh live telemetry.");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  // Pause polling & decorative pulse when tab is hidden.
  useEffect(() => {
    function handleVisibility() {
      const visible = !document.hidden;
      setIsVisible(visible);
      if (visible) {
        void loadWindow(activeWindow, true);
      }
    }
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [activeWindow, loadWindow]);

  useEffect(() => {
    if (!isVisible) return;
    const timer = window.setInterval(() => {
      void loadWindow(activeWindow, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [activeWindow, isVisible, loadWindow]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && moreOpen) {
        setMoreOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [moreOpen]);

  useEffect(() => {
    try {
      if (localStorage.getItem(SHOW_BUDGET_KEY) === "1") {
        setShowBudget(true);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);

  function toggleShowBudget() {
    setShowBudget((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SHOW_BUDGET_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }

  function handleWindowSelect(win: WidgetWindow) {
    if (win === activeWindow) return;
    setActiveWindow(win);
    void loadWindow(win);
  }

  async function handleCopyJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      setCopyStatus("copied");
      window.setTimeout(() => setCopyStatus("idle"), 1800);
    } catch {
      setCopyStatus("error");
      window.setTimeout(() => setCopyStatus("idle"), 2400);
    }
  }

  // Derived metrics
  const tokenSum = totalTokens({
    inputTokens: snapshot.tokens.input,
    outputTokens: snapshot.tokens.output,
    cacheReadTokens: snapshot.tokens.cacheRead,
    cacheWriteTokens: snapshot.tokens.cacheWrite,
  });
  const overBudget =
    showBudget && snapshot.budget.dailyUsd > 0 && snapshot.budget.usedPct >= 90;
  const highError = snapshot.traces.errorRate > 0.1;
  const alertState = overBudget || highError;
  const delta = formatDelta(snapshot.comparison.costDeltaPct);
  const syncedAgo = formatAgo(snapshot.syncedAt, snapshot.generatedAt);

  // Normalized 8-bucket spend series (falls back to trace counts if cost is 0)
  const series = snapshot.series;
  const useCost = useMemo(
    () => series.some((p) => p.costUsd > 0),
    [series],
  );
  const normalizedTarget = useMemo(() => {
    const raw = series.map((p) => (useCost ? p.costUsd : p.traces));
    const max = Math.max(...raw, 0);
    return raw.map((v) => (max > 0 ? v / max : 0));
  }, [series, useCost]);
  const animatedNorm = useAnimatedSeries(normalizedTarget, 360);

  const animatedCost = useAnimatedNumber(snapshot.costUsd, 340);
  const animatedBurn = useAnimatedNumber(snapshot.burnUsdPerHour, 340);

  // SVG chart geometry (viewBox 340 x 96)
  const W = 340;
  const H = 96;
  const PAD_X = 8;
  const PAD_TOP = 12;
  const PAD_BOT = 10;
  const plotW = W - PAD_X * 2;
  const plotH = H - PAD_TOP - PAD_BOT;

  const chartPoints = useMemo(() => {
    const count = Math.max(animatedNorm.length, 1);
    return animatedNorm.map((norm, i) => {
      const x = count === 1 ? PAD_X + plotW / 2 : PAD_X + (i / (count - 1)) * plotW;
      const y = PAD_TOP + (1 - Math.min(1, Math.max(0, norm))) * plotH;
      return { x, y };
    });
  }, [animatedNorm, plotH, plotW]);

  const linePath = useMemo(() => buildSmoothPath(chartPoints), [chartPoints]);
  const areaPath = useMemo(() => {
    if (chartPoints.length === 0) return "";
    const first = chartPoints[0];
    const last = chartPoints[chartPoints.length - 1];
    return `${linePath} L ${last.x.toFixed(2)} ${(H - PAD_BOT).toFixed(2)} L ${first.x.toFixed(2)} ${(H - PAD_BOT).toFixed(2)} Z`;
  }, [chartPoints, linePath]);

  const peakIdx = useMemo(() => {
    let best = -1;
    let bestVal = 0;
    series.forEach((p, i) => {
      const val = useCost ? p.costUsd : p.traces;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    });
    return best;
  }, [series, useCost]);

  const activePointIdx = scrubIdx ?? (chartPoints.length > 0 ? chartPoints.length - 1 : null);
  const activePoint =
    activePointIdx !== null ? chartPoints[activePointIdx] ?? null : null;
  const scrubbedBucket =
    scrubIdx !== null ? series[scrubIdx] ?? null : null;

  function updateScrubFromClientX(clientX: number) {
    const svg = svgRef.current;
    if (!svg || series.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (series.length - 1));
    setScrubIdx(idx);
  }

  const windowIndex = WINDOWS.indexOf(activeWindow);
  const budgetScale = Math.min(1, Math.max(0, snapshot.budget.usedPct / 100));
  const cacheScale = Math.min(1, Math.max(0, snapshot.cacheHitPct / 100));

  // Spend is a total, so it takes the color of the provider that leads it.
  const spendColor = snapshot.topProvider
    ? providerChartColor(snapshot.topProvider.name)
    : "var(--primary)";
  const topProviders = snapshot.providers.slice(0, 3);
  const topModels = snapshot.models.slice(0, 3);

  return (
    <section
      aria-label="Hextrail Flight-Recorder Widget"
      className="mx-auto w-full max-w-[430px] select-none rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-xl [contain:layout_style]"
    >
      {/* Top control rail: Brand + Sliding Window Switcher + ⋯ More */}
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground shadow-xs"
          >
            <Hexagon className="size-3.5" />
          </span>
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <h1 className="font-heading text-xs font-medium tracking-tight text-foreground">
                hextrail
              </h1>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-normal",
                  snapshot.stale
                    ? "bg-warning/15 text-warning"
                    : "bg-success/12 text-success",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full",
                    snapshot.stale
                      ? "bg-warning"
                      : isVisible
                        ? "bg-success hx-hud-pulse"
                        : "bg-success",
                  )}
                />
                {snapshot.stale ? "stale" : "live"}
              </span>
            </div>
            <p className="font-mono text-[10px] text-muted-foreground">
              {syncedAgo === "never" ? "local sqlite" : `synced ${syncedAgo}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Sliding segmented window selector */}
          <div
            role="tablist"
            aria-label="Telemetry window"
            className="relative grid grid-cols-4 rounded-xl border border-border bg-muted/70 p-0.5"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(25%-2px)] rounded-[10px] bg-card shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
              style={{
                transform: `translate3d(${windowIndex * 100}%, 0, 0)`,
              }}
            />
            {WINDOWS.map((win) => {
              const selected = win === activeWindow;
              return (
                <button
                  key={win}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => handleWindowSelect(win)}
                  className={cn(
                    "relative z-10 h-7 w-9 rounded-[10px] font-mono text-[11px] font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {win}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            aria-expanded={moreOpen}
            aria-controls="widget-more-drawer"
            aria-label={moreOpen ? "Hide more details" : "Show more details and actions"}
            onClick={() => setMoreOpen((v) => !v)}
            className={cn(
              "grid size-8 place-items-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              moreOpen && "border-foreground/30 bg-muted text-foreground",
            )}
          >
            <Ellipsis aria-hidden="true" className="size-4" />
          </button>
        </div>
      </header>

      {fetchError ? (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
        >
          {fetchError}
        </p>
      ) : null}

      {/* Hero Telemetry + Animated Interactive Spend Curve */}
      <div className="mt-4 rounded-xl border border-border bg-background/60 p-3.5 [contain:layout_style_paint]">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              {scrubbedBucket
                ? `${formatBucketShort(scrubbedBucket.label, activeWindow)} bucket`
                : `Spend (${activeWindow})`}
            </p>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span
                className={cn(
                  "font-mono text-3xl font-normal tracking-tight tabular-nums",
                  alertState && !scrubbedBucket
                    ? "text-destructive"
                    : "text-foreground",
                )}
              >
                {scrubbedBucket
                  ? formatUsd(scrubbedBucket.costUsd)
                  : formatUsd(animatedCost)}
              </span>
              <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                {scrubbedBucket
                  ? `${scrubbedBucket.traces} traces · ${formatCompact(scrubbedBucket.tokens)} tok`
                  : `${formatUsd(animatedBurn)}/hr`}
              </span>
            </div>
          </div>

          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 font-mono text-[11px] font-normal tabular-nums",
              delta.tone === "down"
                ? "bg-success/12 text-success"
                : delta.tone === "up" &&
                    (snapshot.comparison.costDeltaPct === null ||
                      snapshot.comparison.costDeltaPct > 25)
                  ? "bg-destructive/12 text-destructive"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {delta.tone === "up" ? (
              <ArrowUpRight aria-hidden="true" className="size-3" />
            ) : delta.tone === "down" ? (
              <ArrowDownRight aria-hidden="true" className="size-3" />
            ) : null}
            {delta.text}
          </span>
        </div>

        {/* Interactive GPU-composited SVG Sparkline / Area Curve */}
        <div className="relative mt-2">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            tabIndex={0}
            aria-label={`Spend trend across ${series.length} buckets in ${activeWindow}. Use left and right arrow keys to inspect buckets.`}
            onPointerMove={(e) => updateScrubFromClientX(e.clientX)}
            onPointerDown={(e) => updateScrubFromClientX(e.clientX)}
            onPointerLeave={() => setScrubIdx(null)}
            onBlur={() => setScrubIdx(null)}
            onKeyDown={(e) => {
              if (series.length === 0) return;
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                setScrubIdx((prev) =>
                  prev === null ? series.length - 1 : Math.max(0, prev - 1),
                );
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                setScrubIdx((prev) =>
                  prev === null ? 0 : Math.min(series.length - 1, prev + 1),
                );
              } else if (e.key === "Escape") {
                setScrubIdx(null);
              }
            }}
            className={cn(
              "h-24 w-full cursor-crosshair overflow-visible rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              loading && "opacity-70 transition-opacity",
            )}
          >
            <defs>
              <linearGradient id="hx-hud-area" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={alertState ? "var(--destructive)" : spendColor}
                  stopOpacity="0.34"
                />
                <stop
                  offset="100%"
                  stopColor={alertState ? "var(--destructive)" : spendColor}
                  stopOpacity="0.01"
                />
              </linearGradient>
            </defs>

            {/* Hairline baseline + midpoint guide */}
            <line
              x1={PAD_X}
              y1={H - PAD_BOT}
              x2={W - PAD_X}
              y2={H - PAD_BOT}
              stroke="var(--border)"
              strokeWidth="1"
            />
            <line
              x1={PAD_X}
              y1={PAD_TOP + plotH / 2}
              x2={W - PAD_X}
              y2={PAD_TOP + plotH / 2}
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="2 4"
              opacity="0.65"
            />

            {/* Area & Stroke */}
            {areaPath ? (
              <path d={areaPath} fill="url(#hx-hud-area)" />
            ) : null}
            {linePath ? (
              <path
                d={linePath}
                fill="none"
                stroke={alertState ? "var(--destructive)" : spendColor}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}

            {/* Peak subtle indicator */}
            {peakIdx >= 0 && chartPoints[peakIdx] && scrubIdx === null ? (
              <circle
                cx={chartPoints[peakIdx].x}
                cy={chartPoints[peakIdx].y}
                r="2.5"
                fill="var(--background)"
                stroke={alertState ? "var(--destructive)" : spendColor}
                strokeWidth="1.8"
              />
            ) : null}

            {/* Interactive Crosshair + Magnetic Dot */}
            {activePoint ? (
              <g
                style={{
                  transform: `translate3d(${activePoint.x}px, 0, 0)`,
                  transition:
                    scrubIdx !== null
                      ? "transform 90ms cubic-bezier(0.16, 1, 0.3, 1)"
                      : "none",
                }}
              >
                {scrubIdx !== null ? (
                  <line
                    x1={0}
                    y1={PAD_TOP - 4}
                    x2={0}
                    y2={H - PAD_BOT}
                    stroke="var(--foreground)"
                    strokeOpacity="0.28"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                ) : null}
                <circle
                  cx={0}
                  cy={activePoint.y}
                  r={scrubIdx !== null ? 7 : 5.5}
                  fill={alertState ? "var(--destructive)" : spendColor}
                  opacity="0.22"
                />
                <circle
                  cx={0}
                  cy={activePoint.y}
                  r={scrubIdx !== null ? 3.5 : 3}
                  fill={alertState ? "var(--destructive)" : spendColor}
                  stroke="var(--card)"
                  strokeWidth="1.5"
                />
              </g>
            ) : null}
          </svg>

          {/* Sparse axis labels (start · mid · now) */}
          {series.length >= 2 ? (
            <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-muted-foreground tabular-nums">
              <span>{formatBucketShort(series[0].label, activeWindow)}</span>
              <span>
                {formatBucketShort(
                  series[Math.floor(series.length / 2)].label,
                  activeWindow,
                )}
              </span>
              <span>
                {formatBucketShort(
                  series[series.length - 1].label,
                  activeWindow,
                )}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {/* Daily Budget Gauge (optional — toggle in ⋯ More) */}
      {showBudget && snapshot.budget.dailyUsd > 0 ? (
        <div className="mt-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">Daily budget</span>
            <span
              className={cn(
                "font-mono font-normal tabular-nums",
                overBudget ? "text-destructive" : "text-foreground",
              )}
            >
              {formatUsd(snapshot.budget.spentTodayUsd)} /{" "}
              {formatUsdShort(snapshot.budget.dailyUsd)}
              <span className="ml-1.5 text-[11px] text-muted-foreground">
                {Math.round(snapshot.budget.usedPct)}%
              </span>
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Daily budget usage"
            aria-valuemin={0}
            aria-valuemax={Math.max(1, Math.round(snapshot.budget.dailyUsd))}
            aria-valuenow={Math.round(
              Math.min(snapshot.budget.spentTodayUsd, snapshot.budget.dailyUsd),
            )}
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                "h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
                overBudget && "bg-destructive",
              )}
              style={{
                transform: `scaleX(${budgetScale})`,
                backgroundColor: overBudget ? undefined : spendColor,
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Provider & Model Comparison Charts (Important Only) */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-background/60 p-3">
          <p className="font-mono text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
            Providers
          </p>
          {topProviders.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No spend yet</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {topProviders.map((item, idx) => {
                const dim =
                  hoveredProvider !== null && hoveredProvider !== item.name;
                return (
                  <li
                    key={item.name}
                    onMouseEnter={() => setHoveredProvider(item.name)}
                    onMouseLeave={() => setHoveredProvider(null)}
                    className={cn(
                      "transition-opacity duration-150",
                      dim && "opacity-45",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="truncate font-normal text-foreground">
                        {providerLabel(item.name)}
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular-nums">
                        {Math.round(item.sharePct)}% · {formatUsd(item.costUsd)}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="hx-bar-enter h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                        style={{
                          backgroundColor: providerChartColor(item.name),
                          transform: `scaleX(${Math.max(0.03, Math.min(1, item.sharePct / 100))})`,
                          transitionDelay: `${idx * 35}ms`,
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-border bg-background/60 p-3">
          <p className="font-mono text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
            Models
          </p>
          {topModels.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No models yet</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {topModels.map((item, idx) => {
                const dim = hoveredModel !== null && hoveredModel !== item.name;
                return (
                  <li
                    key={item.name}
                    onMouseEnter={() => setHoveredModel(item.name)}
                    onMouseLeave={() => setHoveredModel(null)}
                    className={cn(
                      "transition-opacity duration-150",
                      dim && "opacity-45",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span
                        className="truncate font-mono text-foreground"
                        title={item.name}
                      >
                        {shortenModel(item.name)}
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular-nums">
                        {Math.round(item.sharePct)}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="hx-bar-enter h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                        style={{
                          backgroundColor: providerChartColor(item.provider ?? item.name),
                          transform: `scaleX(${Math.max(0.03, Math.min(1, item.sharePct / 100))})`,
                          transitionDelay: `${idx * 35}ms`,
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Cache Efficiency Strip */}
      <div className="mt-3 flex items-center gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2">
        <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
          Cache
        </span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full w-full origin-left rounded-full bg-success transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
            style={{ transform: `scaleX(${cacheScale})` }}
          />
        </div>
        <span className="shrink-0 font-mono text-xs font-normal text-foreground tabular-nums">
          {Math.round(snapshot.cacheHitPct)}% hit
        </span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          · {formatCompact(tokenSum)} tok
        </span>
      </div>

      {/* Smooth ⋯ More Expandable Drawer (Secondary Diagnostics + Actions) */}
      <div
        id="widget-more-drawer"
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          moreOpen ? "mt-3 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div className="space-y-3 rounded-xl border border-border bg-muted/35 p-3 text-xs">
            {/* Period Comparison */}
            <div>
              <p className="font-mono text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
                Period comparison (vs prev {activeWindow})
              </p>
              <div className="mt-1.5 grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                <div className="rounded-lg border border-border bg-card px-2 py-1.5">
                  <div className="text-[10px] text-muted-foreground">Cost</div>
                  <div className="font-medium text-foreground">
                    {formatUsd(snapshot.costUsd)}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    prev {formatUsd(snapshot.comparison.prevCostUsd)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card px-2 py-1.5">
                  <div className="text-[10px] text-muted-foreground">Traces</div>
                  <div className="font-medium text-foreground">
                    {snapshot.traces.total}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    prev {snapshot.comparison.prevTraces}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card px-2 py-1.5">
                  <div className="text-[10px] text-muted-foreground">Tokens</div>
                  <div className="font-medium text-foreground">
                    {formatCompact(tokenSum)}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    prev {formatCompact(snapshot.comparison.prevTokens)}
                  </div>
                </div>
              </div>
            </div>

            {/* Token Breakdown + Trace Health */}
            <div className="grid grid-cols-2 gap-3 font-mono text-[11px] tabular-nums">
              <div className="space-y-1">
                <p className="text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
                  Tokens
                </p>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">In</span>
                  <span>{formatCompact(snapshot.tokens.input)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Out</span>
                  <span>{formatCompact(snapshot.tokens.output)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Cache R/W</span>
                  <span>
                    {formatCompact(snapshot.tokens.cacheRead)} /{" "}
                    {formatCompact(snapshot.tokens.cacheWrite)}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
                  Trace health
                </p>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">OK / Err</span>
                  <span>
                    {snapshot.traces.ok} /{" "}
                    <span className={highError ? "text-destructive" : undefined}>
                      {snapshot.traces.error}
                    </span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Running</span>
                  <span>{snapshot.traces.running}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Error rate</span>
                  <span className={highError ? "text-destructive" : "text-success"}>
                    {(snapshot.traces.errorRate * 100).toFixed(1)}%
                  </span>
                </div>
              </div>
            </div>

            {/* Display preference: Daily budget toggle */}
            <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
              <span className="text-xs text-muted-foreground">
                Daily budget bar
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={showBudget}
                onClick={toggleShowBudget}
                className={cn(
                  "inline-flex h-7 items-center rounded-full border px-2.5 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  showBudget
                    ? "border-primary/40 bg-primary text-primary-foreground"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {showBudget ? "Enabled" : "Disabled"}
              </button>
            </div>

            {/* Secondary Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadWindow(activeWindow)}
                  disabled={loading}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-normal text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={cn(
                      "size-3.5",
                      loading && "animate-spin motion-reduce:animate-none",
                    )}
                  />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={handleCopyJson}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-normal text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {copyStatus === "copied" ? (
                    <Check aria-hidden="true" className="size-3.5 text-success" />
                  ) : (
                    <Copy aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  )}
                  {copyStatus === "copied"
                    ? "Copied"
                    : copyStatus === "error"
                      ? "Failed"
                      : "Copy JSON"}
                  <span className="sr-only" aria-live="polite">
                    {copyStatus === "copied"
                      ? "Copied widget JSON"
                      : copyStatus === "error"
                        ? "Failed to copy widget JSON"
                        : ""}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <ThemeSwitcher className="size-8 rounded-lg" />
                <Link
                  href="/overview"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-normal text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Dashboard
                  <ExternalLink aria-hidden="true" className="size-3" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
