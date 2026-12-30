"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/status-badge";
import { formatDuration } from "@/lib/format";
import {
  estimateSpanCostUsd,
  formatTokenCount,
  formatUsd,
} from "@/lib/queries/pricing";
import { cn } from "@/lib/utils";
import type { TraceDetail, TraceSpan, TraceStatus } from "@/lib/queries/types";

interface SpanRow {
  span: TraceSpan;
  depth: number;
}

/**
 * Flattens the span tree into depth-annotated rows.
 *
 * Parentage is expressed as `parent_external_span_id`, a client-supplied id
 * that is not guaranteed to reference a span in this trace. A missing parent
 * simply leaves the span at depth 0, and the `visited` set makes a cycle
 * terminate instead of looping forever.
 */
function flattenSpans(spans: readonly TraceSpan[]): SpanRow[] {
  const byExternalId = new Map(spans.map((span) => [span.externalId, span]));

  return spans.map((span) => {
    let depth = 0;
    let parentId = span.parentExternalId;
    const visited = new Set<string>([span.externalId]);

    while (parentId !== null && byExternalId.has(parentId) && !visited.has(parentId)) {
      visited.add(parentId);
      depth += 1;
      parentId = byExternalId.get(parentId)?.parentExternalId ?? null;
    }
    return { span, depth };
  });
}

/** Bar color carries meaning: error = red, running = amber, ok = kind-tinted (llm vs tool/agent). */
function spanBarColor(status: TraceStatus, kind: string): string {
  if (status === "error") return "bg-destructive";
  if (status === "running") {
    return "bg-warning animate-pulse motion-reduce:animate-none";
  }
  const normalized = kind.trim().toLowerCase();
  if (normalized === "llm") return "bg-primary";
  if (normalized === "tool" || normalized === "agent") return "bg-success/80";
  return "bg-muted-foreground/50";
}

function spanDotColor(status: TraceStatus, kind: string): string {
  if (status === "error") return "bg-destructive";
  if (status === "running") return "bg-warning";
  const normalized = kind.trim().toLowerCase();
  if (normalized === "llm") return "bg-primary";
  if (normalized === "tool" || normalized === "agent") return "bg-success";
  return "bg-muted-foreground/60";
}

function readNumberAttr(
  attrs: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const raw = attrs[key];
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
      return raw;
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

function readStringAttr(
  attrs: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const raw = attrs[key];
    if (typeof raw === "string" && raw.trim() !== "") {
      return raw.trim();
    }
  }
  return null;
}

function extractSpanMetrics(attrs: Record<string, unknown>) {
  const model = readStringAttr(attrs, ["model", "gen_ai.request.model"]);
  const inputTokens = readNumberAttr(attrs, [
    "inputTokens",
    "input_tokens",
    "promptTokens",
    "prompt_tokens",
    "gen_ai.usage.input_tokens",
  ]);
  const outputTokens = readNumberAttr(attrs, [
    "outputTokens",
    "output_tokens",
    "completionTokens",
    "completion_tokens",
    "gen_ai.usage.output_tokens",
  ]);
  const cacheReadTokens = readNumberAttr(attrs, [
    "cacheReadTokens",
    "cache_read_tokens",
    "cache_read_input_tokens",
    "cachedTokens",
    "cached_tokens",
    "gen_ai.usage.cache_read_input_tokens",
  ]);
  const cacheWriteTokens = readNumberAttr(attrs, [
    "cacheWriteTokens",
    "cache_write_tokens",
    "cache_creation_input_tokens",
    "cache_creation_tokens",
    "gen_ai.usage.cache_creation_input_tokens",
  ]);
  const explicitCost = readNumberAttr(attrs, ["costUsd", "cost_usd", "estimatedCostUsd"]);

  const hasUsage =
    model !== null ||
    (inputTokens !== null && inputTokens > 0) ||
    (outputTokens !== null && outputTokens > 0) ||
    (cacheReadTokens !== null && cacheReadTokens > 0) ||
    (cacheWriteTokens !== null && cacheWriteTokens > 0) ||
    explicitCost !== null;

  const estimatedCost = hasUsage
    ? estimateSpanCostUsd(
        model,
        inputTokens ?? 0,
        outputTokens ?? 0,
        explicitCost,
        cacheReadTokens ?? 0,
        cacheWriteTokens ?? 0,
      )
    : null;

  return {
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    estimatedCost:
      explicitCost !== null
        ? explicitCost
        : estimatedCost !== null && estimatedCost > 0
          ? estimatedCost
          : null,
  };
}

function formatAttributeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isRedactedValue(value: unknown): boolean {
  if (typeof value === "string") {
    return value.includes("[REDACTED]");
  }
  if (value && typeof value === "object") {
    try {
      return JSON.stringify(value).includes("[REDACTED]");
    } catch {
      return false;
    }
  }
  return false;
}

function SpanTimelineRow({
  span,
  depth,
  totalMs,
  expanded,
  onToggle,
}: SpanRow & {
  totalMs: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  // Guard against a zero-length trace so the bar width cannot divide by zero.
  const safeTotal = totalMs > 0 ? totalMs : 1;
  const startPct = Math.min((span.startOffsetMs / safeTotal) * 100, 100);
  const widthPct = Math.min(
    Math.max((span.durationMs / safeTotal) * 100, 1.5),
    100 - startPct,
  );
  const indentPx = Math.min(depth, 6) * 14;
  const panelId = `span-inspector-${span.id}`;
  const attrEntries = Object.entries(span.attributes ?? {});
  const metrics = extractSpanMetrics(span.attributes ?? {});
  const hasSummaryMetrics =
    metrics.model !== null ||
    metrics.inputTokens !== null ||
    metrics.outputTokens !== null ||
    metrics.cacheReadTokens !== null ||
    metrics.cacheWriteTokens !== null ||
    metrics.estimatedCost !== null;

  return (
    <li className="border-b border-border/40 last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={panelId}
        className={cn(
          "w-full rounded-lg px-1.5 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          expanded && "bg-accent/50",
        )}
      >
        <div className="flex items-center gap-2 sm:gap-3">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2"
            style={{ paddingLeft: `${indentPx}px` }}
          >
            {expanded ? (
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            ) : (
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            )}
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                spanDotColor(span.status, span.kind),
              )}
            />
            <span className="truncate font-mono text-xs text-foreground">
              {span.name}
            </span>
            <span className="hidden shrink-0 rounded-lg bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline">
              {span.kind}
            </span>
            <span className="sr-only">status: {span.status}</span>
          </div>

          <div
            aria-hidden="true"
            className="relative hidden h-3 w-28 shrink-0 rounded-full bg-muted sm:block lg:w-44"
          >
            <div
              className={cn(
                "absolute top-0 h-full rounded-full",
                spanBarColor(span.status, span.kind),
              )}
              style={{ left: `${startPct}%`, width: `${widthPct}%` }}
            />
          </div>

          <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
            {span.endedAt ? formatDuration(span.durationMs) : "running"}
          </span>
        </div>

        {/* Compact full-width mini waterfall track on mobile (<640px) */}
        <div
          className="mt-1.5 flex items-center gap-2 sm:hidden"
          style={{ paddingLeft: `${indentPx + 20}px` }}
        >
          <span className="shrink-0 rounded-lg bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
            {span.kind}
          </span>
          <div
            aria-hidden="true"
            className="relative h-2 flex-1 rounded-full bg-muted"
          >
            <div
              className={cn(
                "absolute top-0 h-full rounded-full",
                spanBarColor(span.status, span.kind),
              )}
              style={{ left: `${startPct}%`, width: `${widthPct}%` }}
            />
          </div>
        </div>
      </button>

      {span.error && !expanded ? (
        <div className="mx-1.5 mb-2 mt-1 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 sm:ml-8">
          <p className="flex items-center gap-2 text-xs font-semibold text-destructive">
            {span.error.name}
          </p>
          <p className="mt-1 break-words font-mono text-xs text-destructive/90">
            {span.error.message}
          </p>
        </div>
      ) : null}

      {expanded ? (
        <div
          id={panelId}
          className="mx-1.5 mb-2.5 mt-1 space-y-3 rounded-lg border border-border bg-muted/20 p-3 text-xs sm:ml-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
              <span>span: {span.externalId}</span>
              <span>·</span>
              <span>offset +{formatDuration(span.startOffsetMs)}</span>
              <span>·</span>
              <span>kind: {span.kind}</span>
            </div>
            <StatusBadge status={span.status} />
          </div>

          {hasSummaryMetrics ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {metrics.model ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Model
                  </p>
                  <p className="mt-0.5 truncate font-mono text-xs font-medium text-foreground">
                    {metrics.model}
                  </p>
                </div>
              ) : null}
              {metrics.inputTokens !== null ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Input tokens
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                    {formatTokenCount(metrics.inputTokens)}
                  </p>
                </div>
              ) : null}
              {metrics.outputTokens !== null ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Output tokens
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                    {formatTokenCount(metrics.outputTokens)}
                  </p>
                </div>
              ) : null}
              {metrics.cacheReadTokens !== null && metrics.cacheReadTokens > 0 ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Cache read
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                    {formatTokenCount(metrics.cacheReadTokens)}
                  </p>
                </div>
              ) : null}
              {metrics.cacheWriteTokens !== null && metrics.cacheWriteTokens > 0 ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Cache write
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                    {formatTokenCount(metrics.cacheWriteTokens)}
                  </p>
                </div>
              ) : null}
              {metrics.estimatedCost !== null ? (
                <div className="rounded-md border bg-card px-2.5 py-1.5">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Est. cost
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-foreground">
                    {formatUsd(metrics.estimatedCost)}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}

          {span.error ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
                <ShieldAlert aria-hidden="true" className="size-3.5 shrink-0" />
                {span.error.name}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-destructive/90">
                {span.error.message}
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Span attributes ({attrEntries.length})
            </p>
            {attrEntries.length === 0 ? (
              <p className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
                No attributes recorded on this span.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border bg-card">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th className="px-2.5 py-1.5 font-medium">Key</th>
                      <th className="px-2.5 py-1.5 font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 font-mono text-[11px]">
                    {attrEntries.map(([key, value]) => {
                      const redacted = isRedactedValue(value);
                      const formatted = formatAttributeValue(value);
                      return (
                        <tr key={key} className="align-top">
                          <td className="whitespace-nowrap px-2.5 py-1.5 font-medium text-muted-foreground">
                            {key}
                          </td>
                          <td className="break-all px-2.5 py-1.5 text-foreground">
                            {formatted === "[REDACTED]" ? (
                              <Badge
                                variant="outline"
                                className="rounded-lg border-warning/40 bg-warning/10 px-1.5 py-0 font-mono text-[10px] text-warning"
                              >
                                [REDACTED]
                              </Badge>
                            ) : (
                              <div className="flex flex-wrap items-start gap-1.5">
                                <span className="whitespace-pre-wrap break-words">
                                  {formatted}
                                </span>
                                {redacted ? (
                                  <Badge
                                    variant="outline"
                                    className="rounded-lg border-warning/40 bg-warning/10 px-1.5 py-0 font-mono text-[10px] text-warning"
                                  >
                                    REDACTED
                                  </Badge>
                                ) : null}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function EmptySpans() {
  return (
    <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
      This trace recorded no spans. It was submitted without a span list, or the
      spans failed to persist.
    </p>
  );
}

export function SpanTimeline({ trace }: { trace: TraceDetail }) {
  const rows = flattenSpans(trace.spans);
  const totalMs = trace.durationMs;
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  function toggleSpan(spanId: string) {
    setExpandedIds((prev) => ({ ...prev, [spanId]: !prev[spanId] }));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold">Span timeline</h3>
          {rows.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Select any span to inspect model usage, attributes, and error payloads.
            </p>
          ) : null}
        </div>
        {rows.length > 0 ? (
          <ul className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
              LLM
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-full bg-success" />
              Agent / Tool
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-full bg-destructive" />
              Error
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
              Running
            </li>
          </ul>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <EmptySpans />
      ) : (
        <ol className="border-l pl-2">
          {rows.map((row) => (
            <SpanTimelineRow
              key={row.span.id}
              {...row}
              totalMs={totalMs}
              expanded={Boolean(expandedIds[row.span.id])}
              onToggle={() => toggleSpan(row.span.id)}
            />
          ))}
        </ol>
      )}

      <div className="border-t pt-3 text-xs text-muted-foreground">
        {rows.length} span{rows.length === 1 ? "" : "s"}
      </div>
    </div>
  );
}
