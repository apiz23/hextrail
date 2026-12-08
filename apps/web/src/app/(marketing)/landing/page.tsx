import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Database, GitBranch, Layers } from "lucide-react";

import { LandingCodeTabs } from "@/components/landing/landing-code-tabs";
import { TracePreviewFrame } from "@/components/landing/trace-preview-frame";

export const metadata: Metadata = {
  title: "Local-first AI agent observability on SQLite",
  description:
    "Inspect every AI agent step before it ships. Local-first observability on SQLite with zero cloud accounts, zero Docker, 1-line TypeScript SDK, and OTLP.",
};

const WORKFLOW_STEPS = [
  {
    number: "01",
    title: "Run pnpm dev on local SQLite",
    command: "pnpm dev",
    body: "Boots the web UI and initializes SQLite on your machine. No Docker compose, no external database, and no cloud account required.",
    icon: Database,
  },
  {
    number: "02",
    title: "Send traces via traceAgent() or OTLP/HTTP",
    command: "traceAgent() · /api/v1/otlp",
    body: "Wrap TypeScript agents with one function call or stream OpenTelemetry spans from Claude Code, Python, Go, or Rust straight to localhost.",
    icon: GitBranch,
  },
  {
    number: "03",
    title: "Inspect spans, cost, and local skills",
    command: "Claude · Codex · Antigravity",
    body: "Trace latency waterfalls, token spend, redacted error frames, and skill usage across your custom agents and local coding sessions.",
    icon: Layers,
  },
] as const;

const INTEGRATION_POINTS = [
  "Idempotent ingest on (project, traceId) — safe retries.",
  "Key-name secret redaction runs before SQLite writes.",
  "Standard OTLP/HTTP JSON alongside the TypeScript SDK.",
] as const;

export default function LandingPage() {
  return (
    <>
      {/* Screen 1: Hero + Live Trace App Frame */}
      <section className="relative overflow-hidden py-14 sm:py-20 lg:py-24">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_65%_55%_at_50%_0%,color-mix(in_oklch,var(--primary)_14%,transparent),transparent_72%)]"
        />

        <div className="relative mx-auto max-w-6xl px-4 md:px-6">
          <div className="max-w-3xl animate-in fade-in slide-in-from-bottom-2 duration-500 motion-reduce:animate-none">
            <div className="mb-5 inline-flex items-center gap-2 rounded-md border border-border/80 bg-card px-3 py-1 font-mono text-xs text-muted-foreground">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-primary"
              />
              SQLite · TypeScript SDK · OTLP/HTTP JSON
            </div>

            <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl lg:text-[3.5rem] lg:leading-[1.06]">
              Inspect every agent step before it ships.
            </h1>

            <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
              Local-first AI agent observability on SQLite. Zero cloud accounts,
              zero Docker, 1-line SDK &amp; OTLP.
            </p>

            <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Link
                href="/signup"
                className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary/90 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Start locally
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
              <Link
                href="/login"
                className="inline-flex h-11 items-center justify-center rounded-md border border-border/80 bg-card px-5 text-sm font-medium text-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-muted/70 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Sign in
              </Link>
            </div>
          </div>

          <div className="mt-10 sm:mt-12">
            <TracePreviewFrame />
          </div>
        </div>
      </section>

      {/* Screen 2: 3-Step Local Architecture */}
      <section
        id="workflow"
        className="border-t border-border/80 py-20 sm:py-24 lg:py-28"
      >
        <div className="mx-auto max-w-6xl px-4 md:px-6">
          <div className="max-w-2xl">
            <p className="font-mono text-xs text-primary">Local architecture</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              From terminal to span waterfall in three steps
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Every trace, token count, and tool error stays in a local SQLite
              database you can inspect immediately at localhost:3000.
            </p>
          </div>

          <ol className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-3">
            {WORKFLOW_STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <li
                  key={step.number}
                  className="flex flex-col justify-between rounded-xl border border-border/80 bg-card p-6 transition-transform duration-200 hover:-translate-y-0.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex size-9 items-center justify-center rounded-md border border-border/80 bg-muted/40 text-primary">
                        <Icon aria-hidden="true" className="size-4" />
                      </span>
                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                        {step.number}
                      </span>
                    </div>

                    <h3 className="mt-5 text-base font-semibold tracking-tight text-foreground">
                      {step.title}
                    </h3>

                    <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                      {step.body}
                    </p>
                  </div>

                  <div className="mt-6 border-t border-border/60 pt-3.5 font-mono text-xs text-foreground">
                    {step.command}
                  </div>
                </li>
              );
            })}
          </ol>

          {/* Compact local data-flow strip */}
          <div className="mt-6 grid grid-cols-1 divide-y divide-border/80 rounded-xl border border-border/80 bg-card/70 font-mono text-xs sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="flex items-center justify-between gap-2 px-4 py-3.5">
              <span className="text-muted-foreground">Ingest</span>
              <span className="text-foreground">SDK · OTLP · Local Sync</span>
            </div>
            <div className="flex items-center justify-between gap-2 px-4 py-3.5">
              <span className="text-muted-foreground">Storage</span>
              <span className="text-foreground">SQLite on localhost</span>
            </div>
            <div className="flex items-center justify-between gap-2 px-4 py-3.5">
              <span className="text-muted-foreground">Local agents</span>
              <span className="text-foreground">Claude · Codex · Antigravity</span>
            </div>
          </div>
        </div>
      </section>

      {/* Screen 3: Interactive SDK / OTLP / Local Sync Code Tabs */}
      <section
        id="connect"
        className="border-t border-border/80 py-20 sm:py-24 lg:py-28"
      >
        <div className="mx-auto max-w-6xl px-4 md:px-6">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-4">
              <p className="font-mono text-xs text-primary">Drop-in wire contract</p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                Connect any agent runtime in one file
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Instrument TypeScript agents with{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  @hextrail/sdk
                </code>
                , point OpenTelemetry exporters at{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  /api/v1/otlp
                </code>
                , or pull recent local JSONL sessions on demand.
              </p>

              <ul className="mt-6 space-y-2.5 border-t border-border/80 pt-5 text-sm text-muted-foreground">
                {INTEGRATION_POINTS.map((point) => (
                  <li key={point} className="flex items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-2 size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-8">
              <LandingCodeTabs />
            </div>
          </div>
        </div>
      </section>

      {/* Close band */}
      <section className="border-t border-border/80 bg-card/40 py-16 sm:py-20">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 sm:flex-row sm:items-center sm:justify-between md:px-6">
          <div className="max-w-xl">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              Run Hextrail on localhost
            </h2>
            <p className="mt-2 text-sm text-muted-foreground sm:text-base">
              Create your local workspace account and inspect your first trace
              waterfall on SQLite.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Link
              href="/signup"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary/90 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Start locally
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <Link
              href="/login"
              className="inline-flex h-11 items-center justify-center rounded-md border border-border/80 bg-background px-5 text-sm font-medium text-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-muted/70 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Sign in
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
