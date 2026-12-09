"use client";

import { useState } from "react";
import { CheckCircle2, ShieldCheck, Terminal } from "lucide-react";

import { cn } from "@/lib/utils";

type SpanKind = "agent" | "llm" | "tool";
type SpanStatus = "ok";

interface PreviewSpan {
  id: string;
  name: string;
  kind: SpanKind;
  depth: number;
  startMs: number;
  durationMs: number;
  durationLabel: string;
  meta: string;
  status: SpanStatus;
  attributes: ReadonlyArray<{ key: string; value: string; redacted?: boolean }>;
}

const TOTAL_MS = 2140;

const PREVIEW_SPANS: readonly PreviewSpan[] = [
  {
    id: "sp_agent_run",
    name: "agent.run",
    kind: "agent",
    depth: 0,
    startMs: 0,
    durationMs: 2140,
    durationLabel: "2,140ms",
    meta: "3 child spans · claude-code",
    status: "ok",
    attributes: [
      { key: "provider", value: "claude-code" },
      { key: "model", value: "claude-sonnet-4" },
      { key: "inputTokens", value: "4,820" },
      { key: "outputTokens", value: "612" },
      { key: "cacheReadTokens", value: "3,400" },
      { key: "estimatedCostUsd", value: "$0.0114" },
      { key: "storage", value: "~/.hextrail/hextrail.db" },
    ],
  },
  {
    id: "sp_llm_claude",
    name: "llm.claude-sonnet-4",
    kind: "llm",
    depth: 1,
    startMs: 120,
    durationMs: 1340,
    durationLabel: "1,340ms",
    meta: "5,432 tok · 70% cache hit",
    status: "ok",
    attributes: [
      { key: "model", value: "claude-sonnet-4" },
      { key: "inputTokens", value: "4,820" },
      { key: "outputTokens", value: "612" },
      { key: "cacheReadTokens", value: "3,400" },
      { key: "estimatedCostUsd", value: "$0.0114" },
      { key: "authorization", value: "[REDACTED]", redacted: true },
    ],
  },
  {
    id: "sp_tool_read",
    name: "tool.read_file",
    kind: "tool",
    depth: 1,
    startMs: 1460,
    durationMs: 260,
    durationLabel: "260ms",
    meta: "src/lib/db/sqlite.ts",
    status: "ok",
    attributes: [
      { key: "tool.name", value: "read_file" },
      { key: "file.path", value: "src/lib/db/sqlite.ts" },
      { key: "lines_read", value: "140" },
      { key: "x-api-key", value: "[REDACTED]", redacted: true },
    ],
  },
  {
    id: "sp_tool_tests",
    name: "tool.run_tests",
    kind: "tool",
    depth: 1,
    startMs: 1720,
    durationMs: 420,
    durationLabel: "420ms",
    meta: "vitest · 14 passed",
    status: "ok",
    attributes: [
      { key: "tool.name", value: "run_tests" },
      { key: "runner", value: "vitest" },
      { key: "exit_code", value: "0" },
      { key: "tests_passed", value: "14" },
    ],
  },
];

export function TracePreviewFrame() {
  const [selectedId, setSelectedId] = useState<string>("sp_llm_claude");
  const selected =
    PREVIEW_SPANS.find((span) => span.id === selectedId) ?? PREVIEW_SPANS[1];

  return (
    <div
      aria-label="Hextrail trace detail preview"
      className="overflow-hidden rounded-xl border border-border bg-card shadow-md"
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/50 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5 font-mono text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className="flex shrink-0 items-center gap-1.5"
          >
            <span className="size-2.5 rounded-full bg-destructive/60" />
            <span className="size-2.5 rounded-full bg-warning/60" />
            <span className="size-2.5 rounded-full bg-success/60" />
          </span>
          <Terminal
            aria-hidden="true"
            className="ml-1 size-3.5 shrink-0 text-primary"
          />
          <span className="truncate text-foreground">
            http://127.0.0.1:3737/traces
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-success">
            <CheckCircle2 aria-hidden="true" className="size-3" />
            ok
          </span>
          <span>2,140ms</span>
          <span className="hidden sm:inline">5,432 tok</span>
          <span className="hidden text-foreground sm:inline">$0.0114</span>
        </div>
      </div>

      {/* Main split app frame */}
      <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* Left: clickable span waterfall */}
        <div className="p-4 sm:p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">
                Span waterfall
              </span>
              <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                4 spans
              </span>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full bg-primary"
                />
                llm
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full bg-success"
                />
                agent / tool
              </span>
            </div>
          </div>

          {/* Ruler */}
          <div className="mb-2 hidden grid-cols-4 border-b border-border pb-1.5 pl-44 pr-16 font-mono text-[10px] tabular-nums text-muted-foreground sm:grid">
            <span>0ms</span>
            <span className="text-center">700ms</span>
            <span className="text-center">1,400ms</span>
            <span className="text-right">2,140ms</span>
          </div>

          <ol className="space-y-1">
            {PREVIEW_SPANS.map((span) => {
              const active = span.id === selected.id;
              const leftPct = (span.startMs / TOTAL_MS) * 100;
              const widthPct = Math.max((span.durationMs / TOTAL_MS) * 100, 6);

              return (
                <li key={span.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(span.id)}
                    aria-pressed={active}
                    className={cn(
                      "group flex w-full flex-col gap-2 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:gap-3",
                      active
                        ? "border-primary/50 bg-accent"
                        : "border-transparent hover:border-border hover:bg-muted/60",
                    )}
                  >
                    <div
                      className="flex min-w-0 flex-1 items-center gap-2"
                      style={{
                        paddingLeft: `${Math.min(span.depth, 6) * 14}px`,
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          span.kind === "llm" ? "bg-primary" : "bg-success",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-mono text-xs font-medium text-foreground">
                            {span.name}
                          </span>
                          <span className="shrink-0 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {span.kind}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {span.meta}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <div
                        aria-hidden="true"
                        className="relative h-2.5 w-24 shrink-0 rounded-full bg-muted sm:w-36"
                      >
                        <div
                          className={cn(
                            "absolute top-0 h-full rounded-full",
                            span.kind === "llm"
                              ? "bg-primary"
                              : "bg-success/85",
                          )}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                          }}
                        />
                      </div>

                      <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
                        {span.durationLabel}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 font-mono text-[11px] text-muted-foreground">
            <span>SQLite · ~/.hextrail/hextrail.db</span>
            <span className="inline-flex items-center gap-1 text-success">
              <ShieldCheck aria-hidden="true" className="size-3.5" />
              Credentials redacted before write
            </span>
          </div>
        </div>

        {/* Right: live Span Attributes panel */}
        <div className="flex flex-col justify-between gap-4 bg-muted/30 p-4 sm:p-5 lg:col-span-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[11px] text-muted-foreground">
                  Selected span
                </p>
                <p className="mt-0.5 truncate font-mono text-sm font-medium text-foreground">
                  {selected.name}
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 font-mono text-[11px] text-success">
                <CheckCircle2 aria-hidden="true" className="size-3" />
                {selected.status}
              </span>
            </div>

            <div className="rounded-md border border-border bg-background p-3">
              <div className="flex items-center justify-between font-mono text-xs">
                <span className="text-muted-foreground">Timing window</span>
                <span className="tabular-nums text-foreground">
                  {selected.startMs}ms → {selected.startMs + selected.durationMs}
                  ms
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                {selected.meta}
              </p>
            </div>

            <div>
              <p className="mb-2 font-mono text-[11px] text-muted-foreground">
                Span attributes
              </p>
              <dl className="divide-y divide-border overflow-hidden rounded-md border border-border bg-background font-mono text-xs">
                {selected.attributes.map((attr) => (
                  <div
                    key={attr.key}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <dt className="truncate text-muted-foreground">{attr.key}</dt>
                    <dd
                      className={cn(
                        "shrink-0 tabular-nums",
                        attr.redacted
                          ? "rounded-full border border-primary/30 bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground"
                          : "text-foreground",
                      )}
                    >
                      {attr.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border pt-3 font-mono text-[11px] tabular-nums text-muted-foreground">
            <span>id: {selected.id}</span>
            <span>
              kind: {selected.kind} · {selected.durationLabel}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
