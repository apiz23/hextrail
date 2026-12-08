"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, ShieldCheck, Terminal } from "lucide-react";

import { cn } from "@/lib/utils";

type SpanKind = "agent" | "retriever" | "llm" | "tool";
type SpanStatus = "ok" | "error";

interface PreviewSpan {
  id: string;
  name: string;
  kind: SpanKind;
  depth: number;
  startMs: number;
  durationMs: number;
  durationLabel: string;
  meta?: string;
  status: SpanStatus;
  attributes: ReadonlyArray<{ key: string; value: string; redacted?: boolean }>;
  error?: {
    name: string;
    message: string;
    detail: string;
  };
}

const TOTAL_MS = 2000;

const PREVIEW_SPANS: readonly PreviewSpan[] = [
  {
    id: "sp_root",
    name: "agent.handle_ticket",
    kind: "agent",
    depth: 0,
    startMs: 0,
    durationMs: 2000,
    durationLabel: "2,000ms",
    meta: "3 child spans",
    status: "error",
    attributes: [
      { key: "trace.id", value: "tr_01j9f8k2m7x4" },
      { key: "environment", value: "local" },
      { key: "ticket.id", value: "SUP-4821" },
      { key: "skill", value: "support-triage" },
    ],
  },
  {
    id: "sp_retriever",
    name: "retriever.knowledge_base",
    kind: "retriever",
    depth: 1,
    startMs: 0,
    durationMs: 310,
    durationLabel: "310ms",
    meta: "4 chunks · top_k=4",
    status: "ok",
    attributes: [
      { key: "db.system", value: "sqlite-vec" },
      { key: "retriever.hits", value: "4" },
      { key: "retriever.top_score", value: "0.91" },
      { key: "index", value: "docs_billing_v3" },
    ],
  },
  {
    id: "sp_llm",
    name: "llm.gpt-4o-mini",
    kind: "llm",
    depth: 1,
    startMs: 310,
    durationMs: 1470,
    durationLabel: "1,470ms",
    meta: "796 tok · $0.0002",
    status: "ok",
    attributes: [
      { key: "gen_ai.request.model", value: "gpt-4o-mini" },
      { key: "gen_ai.usage.input_tokens", value: "612" },
      { key: "gen_ai.usage.output_tokens", value: "184" },
      { key: "cost.usd", value: "$0.0002" },
    ],
  },
  {
    id: "sp_tool",
    name: "tool.post_reply",
    kind: "tool",
    depth: 1,
    startMs: 1780,
    durationMs: 220,
    durationLabel: "220ms",
    meta: "HTTP 429",
    status: "error",
    attributes: [
      { key: "http.method", value: "POST" },
      { key: "http.status_code", value: "429" },
      { key: "retry_after_ms", value: "15000" },
      { key: "authorization", value: "[REDACTED]", redacted: true },
    ],
    error: {
      name: "HttpRateLimitError",
      message: "POST /tickets/4821/replies failed with status 429 (Retry-After: 15s)",
      detail: "at postReply (src/tools/helpdesk.ts:64:11)",
    },
  },
];

export function TracePreviewFrame() {
  const [selectedId, setSelectedId] = useState<string>("sp_tool");
  const selected =
    PREVIEW_SPANS.find((span) => span.id === selectedId) ?? PREVIEW_SPANS[3];

  return (
    <div
      aria-label="Hextrail trace detail preview"
      className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xl shadow-black/25"
    >
      {/* Window chrome */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 bg-muted/35 px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div aria-hidden="true" className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-border" />
            <span className="size-2.5 rounded-full bg-border" />
            <span className="size-2.5 rounded-full bg-border" />
          </div>
          <div className="flex min-w-0 items-center gap-2 font-mono text-xs text-muted-foreground">
            <Terminal aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-foreground">
              localhost:3000/traces/tr_01j9f8k2m7x4
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 rounded border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-destructive">
            <AlertCircle aria-hidden="true" className="size-3" />
            error
          </span>
          <span>2,000ms</span>
          <span className="hidden sm:inline">796 tok</span>
          <span className="hidden sm:inline text-foreground">$0.0002</span>
        </div>
      </div>

      {/* Main split app frame */}
      <div className="grid grid-cols-1 divide-y divide-border/80 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* Left: multi-span waterfall */}
        <div className="p-4 sm:p-5 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">
                Span waterfall
              </span>
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                4 spans
              </span>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full bg-success"
                />
                ok
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full bg-destructive"
                />
                error
              </span>
            </div>
          </div>

          {/* Ruler */}
          <div className="mb-2 hidden grid-cols-4 border-b border-border/60 pb-1.5 pl-48 pr-16 font-mono text-[10px] tabular-nums text-muted-foreground sm:grid">
            <span>0ms</span>
            <span className="text-center">650ms</span>
            <span className="text-center">1,350ms</span>
            <span className="text-right">2,000ms</span>
          </div>

          <ol className="space-y-1">
            {PREVIEW_SPANS.map((span) => {
              const active = span.id === selected.id;
              const leftPct = (span.startMs / TOTAL_MS) * 100;
              const widthPct = Math.max((span.durationMs / TOTAL_MS) * 100, 4);

              return (
                <li key={span.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(span.id)}
                    aria-pressed={active}
                    className={cn(
                      "group flex w-full flex-col gap-1.5 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:gap-3",
                      active
                        ? "border-border bg-accent/60"
                        : "border-transparent hover:border-border/60 hover:bg-muted/40",
                    )}
                  >
                    <div
                      className="flex min-w-0 flex-1 items-center gap-2"
                      style={{ paddingLeft: `${span.depth * 14}px` }}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          span.status === "error"
                            ? "bg-destructive"
                            : "bg-success",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-mono text-xs font-medium text-foreground">
                            {span.name}
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {span.kind}
                          </span>
                        </div>
                        {span.meta ? (
                          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {span.meta}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <div
                        aria-hidden="true"
                        className="relative h-2.5 w-32 shrink-0 rounded-sm bg-muted/80 sm:w-36"
                      >
                        <div
                          className={cn(
                            "absolute top-0 h-full rounded-sm transition-opacity",
                            span.status === "error"
                              ? "bg-destructive"
                              : span.kind === "llm"
                                ? "bg-primary"
                                : "bg-success/80",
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

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 font-mono text-[11px] text-muted-foreground">
            <span>SQLite · .hextrail/data.sqlite</span>
            <span className="inline-flex items-center gap-1 text-success">
              <ShieldCheck aria-hidden="true" className="size-3.5" />
              Secret keys redacted before write
            </span>
          </div>
        </div>

        {/* Right: span / error inspection panel */}
        <div className="flex flex-col justify-between gap-4 bg-muted/15 p-4 sm:p-5 lg:col-span-5">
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
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px]",
                  selected.status === "error"
                    ? "border-destructive/30 bg-destructive/10 text-destructive"
                    : "border-success/30 bg-success/10 text-success",
                )}
              >
                {selected.status === "error" ? (
                  <AlertCircle aria-hidden="true" className="size-3" />
                ) : (
                  <CheckCircle2 aria-hidden="true" className="size-3" />
                )}
                {selected.status}
              </span>
            </div>

            {selected.error ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-destructive">
                    {selected.error.name}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-destructive/80">
                    +{selected.startMs}ms
                  </span>
                </div>
                <p className="mt-1.5 break-words font-mono text-xs leading-relaxed text-destructive">
                  {selected.error.message}
                </p>
                <p className="mt-1.5 font-mono text-[11px] text-muted-foreground">
                  {selected.error.detail}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-border/80 bg-background/60 p-3">
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-muted-foreground">Timing window</span>
                  <span className="tabular-nums text-foreground">
                    {selected.startMs}ms → {selected.startMs + selected.durationMs}ms
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                  {selected.meta ?? "Completed without span errors"}
                </p>
              </div>
            )}

            <div>
              <p className="mb-2 font-mono text-[11px] text-muted-foreground">
                Span attributes
              </p>
              <dl className="divide-y divide-border/60 rounded-lg border border-border/80 bg-background/60 font-mono text-xs">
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
                          ? "rounded bg-muted px-1.5 py-0.5 text-[11px] text-primary"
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

          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-3 font-mono text-[11px] tabular-nums text-muted-foreground">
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
