"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, GitCompare, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { StatePanel } from "@/components/states/state-panel";
import { StatusBadge } from "@/components/status-badge";
import { formatDuration, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  SpanKind,
  TraceDetail,
  TraceListItem,
  TraceSpan,
} from "@/lib/queries/types";

type DiffLoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; traceA: TraceDetail; traceB: TraceDetail }
  | { status: "error"; message: string };

type SpanChange = "matched" | "added" | "removed";

interface SpanDiffRow {
  key: string;
  name: string;
  kind: SpanKind;
  occurrence: number;
  spanA: TraceSpan | null;
  spanB: TraceSpan | null;
  change: SpanChange;
  durationDeltaMs: number | null;
  isFailed: boolean;
}

function getDefaultTracePair(
  traces: readonly TraceListItem[],
): [string, string] {
  if (traces.length < 2) return ["", ""];
  const sorted = [...traces].sort((a, b) => {
    const timeA = Date.parse(a.startedAt);
    const timeB = Date.parse(b.startedAt);
    return (Number.isFinite(timeB) ? timeB : 0) - (Number.isFinite(timeA) ? timeA : 0);
  });
  const latest = sorted[0];
  const previous = sorted[1];
  if (!latest || !previous) return ["", ""];
  return [previous.id, latest.id];
}

function formatDurationDelta(deltaMs: number): string {
  const rounded = Math.round(deltaMs);
  if (rounded === 0) return "0 ms";
  const sign = rounded > 0 ? "+" : "-";
  return `${sign}${formatDuration(Math.abs(rounded))}`;
}

function deltaToneClass(deltaMs: number): string {
  const rounded = Math.round(deltaMs);
  if (rounded > 0) return "text-destructive";
  if (rounded < 0) return "text-success";
  return "text-muted-foreground";
}

function formatTraceOptionLabel(trace: TraceListItem): string {
  const duration = trace.endedAt ? formatDuration(trace.durationMs) : "running";
  return `${trace.name} · ${duration} · ${formatRelativeTime(trace.startedAt)}`;
}

function indexSpans(spans: readonly TraceSpan[]) {
  const counts = new Map<string, number>();
  return spans.map((span) => {
    const baseKey = `${span.kind}\u0000${span.name}`;
    const occurrence = counts.get(baseKey) ?? 0;
    counts.set(baseKey, occurrence + 1);
    return {
      key: `${baseKey}\u0000${occurrence}`,
      occurrence,
      span,
    };
  });
}

function buildSpanDiffRows(
  spansA: readonly TraceSpan[],
  spansB: readonly TraceSpan[],
): SpanDiffRow[] {
  const indexedA = indexSpans(spansA);
  const indexedB = indexSpans(spansB);
  const mapB = new Map(indexedB.map((entry) => [entry.key, entry]));
  const consumedB = new Set<string>();
  const rows: SpanDiffRow[] = [];

  for (const entryA of indexedA) {
    const entryB = mapB.get(entryA.key);
    if (entryB) {
      consumedB.add(entryA.key);
      const spanA = entryA.span;
      const spanB = entryB.span;
      rows.push({
        key: entryA.key,
        name: spanA.name,
        kind: spanA.kind,
        occurrence: entryA.occurrence,
        spanA,
        spanB,
        change: "matched",
        durationDeltaMs: spanB.durationMs - spanA.durationMs,
        isFailed: spanA.status === "error" || spanB.status === "error",
      });
    } else {
      const spanA = entryA.span;
      rows.push({
        key: entryA.key,
        name: spanA.name,
        kind: spanA.kind,
        occurrence: entryA.occurrence,
        spanA,
        spanB: null,
        change: "removed",
        durationDeltaMs: null,
        isFailed: spanA.status === "error",
      });
    }
  }

  for (const entryB of indexedB) {
    if (consumedB.has(entryB.key)) continue;
    const spanB = entryB.span;
    rows.push({
      key: entryB.key,
      name: spanB.name,
      kind: spanB.kind,
      occurrence: entryB.occurrence,
      spanA: null,
      spanB,
      change: "added",
      durationDeltaMs: null,
      isFailed: spanB.status === "error",
    });
  }

  return rows;
}

async function fetchTraceDetail(
  traceId: string,
  signal: AbortSignal,
): Promise<TraceDetail> {
  const response = await fetch(`/api/v1/traces/${traceId}`, {
    headers: { Accept: "application/json" },
    signal,
  });

  if (response.status === 401) {
    throw new Error("Your session has expired. Sign in again to compare traces.");
  }
  if (response.status === 404) {
    throw new Error("One of the selected traces could not be found.");
  }
  if (!response.ok) {
    throw new Error("Could not load traces for comparison. Try again.");
  }

  const body = (await response.json()) as { trace?: TraceDetail };
  if (!body.trace) {
    throw new Error("Received an unexpected trace response.");
  }
  return body.trace;
}

export interface TraceDiffDialogProps {
  traces: readonly TraceListItem[];
}

export function TraceDiffDialog({ traces }: TraceDiffDialogProps) {
  const [open, setOpen] = useState(false);
  const [idA, setIdA] = useState("");
  const [idB, setIdB] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DiffLoadState>({ status: "idle" });

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      const [defaultA, defaultB] = getDefaultTracePair(traces);
      setIdA(defaultA);
      setIdB(defaultB);
    }
  }

  useEffect(() => {
    if (!open || !idA || !idB) {
      setState({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setState({ status: "loading" });

    async function loadPair() {
      try {
        const [traceA, traceB] = await Promise.all([
          fetchTraceDetail(idA, controller.signal),
          fetchTraceDetail(idB, controller.signal),
        ]);
        if (!cancelled) {
          setState({ status: "ready", traceA, traceB });
        }
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        const message =
          error instanceof Error
            ? error.message
            : "Could not reach the server. Check your connection.";
        setState({ status: "error", message });
      }
    }

    void loadPair();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, idA, idB, attempt]);

  const diffRows = useMemo(() => {
    if (state.status !== "ready") return [];
    return buildSpanDiffRows(state.traceA.spans, state.traceB.spans);
  }, [state]);

  const summaryStats = useMemo(() => {
    if (state.status !== "ready") return null;
    const { traceA, traceB } = state;
    const durationDeltaMs = traceB.durationMs - traceA.durationMs;
    const spanCountDelta = traceB.spans.length - traceA.spans.length;
    const addedCount = diffRows.filter((row) => row.change === "added").length;
    const removedCount = diffRows.filter((row) => row.change === "removed").length;

    let statusSummary = "Unchanged";
    if (traceA.status !== traceB.status) {
      if (traceB.status === "error") statusSummary = "Regressed to error";
      else if (traceA.status === "error" && traceB.status === "ok") {
        statusSummary = "Recovered";
      } else {
        statusSummary = "Status changed";
      }
    }

    return {
      durationDeltaMs,
      spanCountDelta,
      addedCount,
      removedCount,
      statusSummary,
    };
  }, [state, diffRows]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={traces.length < 2}>
          <GitCompare aria-hidden="true" className="size-3.5" />
          Compare
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Compare traces</DialogTitle>
          <DialogDescription>
            Compare execution latency, status, and span-level changes between two
            traces.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="trace-diff-baseline" className="text-xs">
              Baseline trace A
            </Label>
            <Select value={idA} onValueChange={setIdA}>
              <SelectTrigger
                id="trace-diff-baseline"
                className="h-9 w-full"
                aria-label="Baseline trace A"
              >
                <SelectValue placeholder="Select baseline trace" />
              </SelectTrigger>
              <SelectContent>
                {traces.map((trace) => (
                  <SelectItem key={trace.id} value={trace.id}>
                    {formatTraceOptionLabel(trace)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="trace-diff-target" className="text-xs">
              Target trace B
            </Label>
            <Select value={idB} onValueChange={setIdB}>
              <SelectTrigger
                id="trace-diff-target"
                className="h-9 w-full"
                aria-label="Target trace B"
              >
                <SelectValue placeholder="Select target trace" />
              </SelectTrigger>
              <SelectContent>
                {traces.map((trace) => (
                  <SelectItem key={trace.id} value={trace.id}>
                    {formatTraceOptionLabel(trace)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {state.status === "loading" ? (
            <div
              className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"
              aria-live="polite"
            >
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              Loading traces for comparison…
            </div>
          ) : state.status === "error" ? (
            <StatePanel
              tone="error"
              title="Could not compare traces"
              description={state.message}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  Try again
                </Button>
              }
            />
          ) : state.status === "ready" && summaryStats ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Status (A vs B)</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <StatusBadge status={state.traceA.status} />
                    <ArrowRight
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    <StatusBadge status={state.traceB.status} />
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {summaryStats.statusSummary}
                  </p>
                </div>

                <div className="rounded-lg border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Duration delta</p>
                  <p
                    className={cn(
                      "mt-1.5 font-mono text-lg font-semibold tabular-nums",
                      deltaToneClass(summaryStats.durationDeltaMs),
                    )}
                  >
                    {formatDurationDelta(summaryStats.durationDeltaMs)}
                  </p>
                  <p className="mt-1 font-mono text-xs tabular-nums text-muted-foreground">
                    {state.traceA.endedAt
                      ? formatDuration(state.traceA.durationMs)
                      : "running"}{" "}
                    →{" "}
                    {state.traceB.endedAt
                      ? formatDuration(state.traceB.durationMs)
                      : "running"}
                  </p>
                </div>

                <div className="rounded-lg border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Span count delta</p>
                  <p
                    className={cn(
                      "mt-1.5 font-mono text-lg font-semibold tabular-nums",
                      summaryStats.spanCountDelta > 0 && "text-foreground",
                      summaryStats.spanCountDelta < 0 && "text-foreground",
                      summaryStats.spanCountDelta === 0 && "text-muted-foreground",
                    )}
                  >
                    {summaryStats.spanCountDelta > 0
                      ? `+${summaryStats.spanCountDelta}`
                      : String(summaryStats.spanCountDelta)}{" "}
                    span{Math.abs(summaryStats.spanCountDelta) === 1 ? "" : "s"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {state.traceA.spans.length} → {state.traceB.spans.length}
                    {summaryStats.addedCount > 0 || summaryStats.removedCount > 0
                      ? ` (+${summaryStats.addedCount} / -${summaryStats.removedCount})`
                      : ""}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border">
                {diffRows.length === 0 ? (
                  <p className="px-4 py-8 text-center text-xs text-muted-foreground">
                    Neither trace recorded any spans.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Span</TableHead>
                        <TableHead className="text-right">Duration A</TableHead>
                        <TableHead className="text-right">Duration B</TableHead>
                        <TableHead className="text-right">Delta</TableHead>
                        <TableHead>Status (A → B)</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {diffRows.map((row) => {
                        const rowHighlight = row.isFailed
                          ? "bg-destructive/10 hover:bg-destructive/15"
                          : row.change === "added"
                            ? "bg-success/10 hover:bg-success/15"
                            : row.change === "removed"
                              ? "bg-warning/10 hover:bg-warning/15"
                              : undefined;

                        return (
                          <TableRow key={row.key} className={rowHighlight}>
                            <TableCell className="max-w-[280px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-mono text-xs font-medium">
                                  {row.name}
                                </span>
                                {row.occurrence > 0 ? (
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    #{row.occurrence + 1}
                                  </span>
                                ) : null}
                                <span className="rounded-lg bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {row.kind}
                                </span>
                                {row.change === "added" ? (
                                  <Badge
                                    variant="outline"
                                    className="border-success/30 bg-success/10 px-1.5 py-0 text-[10px] text-success"
                                  >
                                    Added
                                  </Badge>
                                ) : null}
                                {row.change === "removed" ? (
                                  <Badge
                                    variant="outline"
                                    className="border-warning/40 bg-warning/10 px-1.5 py-0 text-[10px] text-warning"
                                  >
                                    Removed
                                  </Badge>
                                ) : null}
                                {row.isFailed ? (
                                  <Badge
                                    variant="outline"
                                    className="border-destructive/30 bg-destructive/10 px-1.5 py-0 text-[10px] text-destructive"
                                  >
                                    Failed
                                  </Badge>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                              {row.spanA
                                ? row.spanA.endedAt
                                  ? formatDuration(row.spanA.durationMs)
                                  : "running"
                                : "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                              {row.spanB
                                ? row.spanB.endedAt
                                  ? formatDuration(row.spanB.durationMs)
                                  : "running"
                                : "—"}
                            </TableCell>
                            <TableCell
                              className={cn(
                                "text-right font-mono text-xs font-medium tabular-nums",
                                row.durationDeltaMs !== null
                                  ? deltaToneClass(row.durationDeltaMs)
                                  : "text-muted-foreground",
                              )}
                            >
                              {row.durationDeltaMs !== null
                                ? formatDurationDelta(row.durationDeltaMs)
                                : "—"}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5">
                                {row.spanA ? (
                                  <StatusBadge status={row.spanA.status} />
                                ) : (
                                  <span className="text-xs text-muted-foreground">
                                    —
                                  </span>
                                )}
                                <ArrowRight
                                  aria-hidden="true"
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                                {row.spanB ? (
                                  <StatusBadge status={row.spanB.status} />
                                ) : (
                                  <span className="text-xs text-muted-foreground">
                                    —
                                  </span>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>
            </div>
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Select two traces above to compare them.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
