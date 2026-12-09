import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Coins,
  Database,
  GitCompare,
  Lock,
  ShieldCheck,
  Terminal,
} from "lucide-react";

import {
  CopyCommandButton,
  LandingCodeTabs,
} from "@/components/landing/landing-code-tabs";
import { TracePreviewFrame } from "@/components/landing/trace-preview-frame";

export const metadata: Metadata = {
  title: "See every agent step and token — Hextrail",
  description:
    "100% local-first AI agent observability on SQLite. Track Claude Code, Codex, Antigravity, Gemini CLI, and custom SDK runs with zero cloud telemetry.",
};

const PROVIDERS = [
  "Claude Code",
  "Codex",
  "Antigravity",
  "Gemini CLI",
  "Cursor",
  "OpenCode",
] as const;

const PROVIDER_ROLLUP = [
  { provider: "Claude Code", tokens: "1.84M", cache: "68%", width: "82%" },
  { provider: "Codex", tokens: "790K", cache: "52%", width: "48%" },
  { provider: "Antigravity", tokens: "610K", cache: "61%", width: "38%" },
  { provider: "SDK / OTLP", tokens: "920K", cache: "39%", width: "55%" },
] as const;

const PREVIEW_SPANS = [
  { name: "agent.run", meta: "claude-code · root", ms: "2,140ms", kind: "root" },
  { name: "llm.claude-sonnet-4", meta: "5,432 tok · 70% cache", ms: "1,340ms", kind: "llm" },
  { name: "tool.read_file", meta: "src/lib/db/sqlite.ts", ms: "260ms", kind: "tool" },
  { name: "tool.run_tests", meta: "vitest · 14 passed", ms: "420ms", kind: "tool" },
] as const;

const SKILLS_DRIFT = [
  { skill: "code-review", claude: "synced", codex: "synced", antigravity: "synced", tokens: "1,120" },
  { skill: "release-check", claude: "synced", codex: "drift", antigravity: "missing", tokens: "840" },
  { skill: "sqlite-perf", claude: "synced", codex: "synced", antigravity: "synced", tokens: "690" },
] as const;

const STEPS = [
  {
    title: "Boot it locally",
    body: "Run npx hextrail. The standalone server opens on 127.0.0.1:3737 and writes to ~/.hextrail/hextrail.db.",
  },
  {
    title: "It picks up your sessions",
    body: "Startup sync imports Claude Code, Codex, Antigravity, and Gemini CLI logs. SKILL.md files are scanned across every provider.",
  },
  {
    title: "Read the flight recorder",
    body: "Inspect span waterfalls, token spend, cache hits, runaway loops, failures, and skill drift — then fix the agent run.",
  },
] as const;

const AGENT_SOURCES = [
  {
    name: "Claude Code",
    detail: "Session logs, model spans, token and cache usage, tool calls.",
    tag: "Auto-sync",
  },
  {
    name: "Codex",
    detail: "Local session history rolled into the same project ledger.",
    tag: "Auto-sync",
  },
  {
    name: "Antigravity",
    detail: "T3 and standalone session files, parsed without prompt text.",
    tag: "Auto-sync",
  },
  {
    name: "Gemini CLI",
    detail: "Local CLI sessions with per-turn token totals.",
    tag: "Auto-sync",
  },
  {
    name: "Cursor & OpenCode",
    detail: "SKILL.md discovery, drift diffs, and cross-provider sync.",
    tag: "Skills",
  },
  {
    name: "Your own agents",
    detail: "Zero-dependency @hextrail/sdk or OTLP/HTTP JSON ingest.",
    tag: "SDK / OTLP",
  },
] as const;

const NEVER_STORED = [
  "Raw user prompts",
  "File contents",
  "Tool arguments",
  "Outbound telemetry",
] as const;

const REDACTED_BEFORE_WRITE = [
  "API keys",
  "Bearer tokens",
  "JWTs",
  "Private keys",
] as const;

const PROMISES = [
  {
    icon: Database,
    title: "One file, your disk",
    body: "Traces, spans, settings, and pricing overrides live in SQLite in WAL mode. Copy it, back it up, delete it.",
  },
  {
    icon: ShieldCheck,
    title: "Redaction before write",
    body: "Key-name and credential-pattern redaction runs on metadata, span attributes, and errors before any row is persisted.",
  },
  {
    icon: Lock,
    title: "Zero outbound telemetry",
    body: "No analytics call home, no hosted ingest, no account. Optionally lock the dashboard behind HEXTRAIL_PASSWORD.",
  },
] as const;

const SOLO_FEATURES = [
  "npx hextrail on 127.0.0.1:3737",
  "Zero login by default",
  "Pure node:sqlite at ~/.hextrail/hextrail.db",
  "Automatic Claude Code, Codex & Antigravity sync",
  "Skills Hub with SKILL.md drift diff",
] as const;

const SELF_HOSTED_FEATURES = [
  "Dockerfile & standalone Next.js server",
  "Optional HEXTRAIL_PASSWORD lock",
  "POST /api/v1/traces & OTLP/HTTP JSON",
  "SHA-256 hashed project API keys",
  "Fixed-window SQLite rate limiting",
] as const;

const FAQS = [
  {
    q: "Is it really local?",
    a: "Yes. Hextrail runs on Node's built-in node:sqlite and writes to ~/.hextrail/hextrail.db (or ./.hextrail/hextrail.db in a repo). There is no cloud dependency and no outbound telemetry.",
  },
  {
    q: "Do I need an account, Docker, or API keys?",
    a: "No. npx hextrail boots the dashboard with zero login on localhost. Docker is optional for a self-hosted team server, and API keys are only needed when a remote sender posts traces.",
  },
  {
    q: "Which agents are read automatically?",
    a: "Startup sync imports Claude Code, Codex, Antigravity (T3 and standalone), and Gemini CLI sessions. Cursor and OpenCode are scanned for SKILL.md skills. Anything else can send spans through the SDK or OTLP.",
  },
  {
    q: "What about prompts and secrets?",
    a: "Session import stores span metadata, timings, token counts, and tool names — never raw prompt text, file contents, or tool arguments. API keys, bearer tokens, JWTs, and private keys are redacted before write. This is pattern redaction, not full PII detection.",
  },
  {
    q: "Can I lock the dashboard?",
    a: "Set HEXTRAIL_PASSWORD or HEXTRAIL_AUTH_MODE=required. Login is then enforced, public signup is disabled, and /api/health stops exposing local host paths.",
  },
  {
    q: "How do I instrument my own agent?",
    a: "Use the zero-dependency @hextrail/sdk for TypeScript agents, or POST OpenTelemetry JSON to /api/v1/otlp/v1/traces. Ingest is idempotent on (project, traceId), so retries are safe.",
  },
] as const;

const SPAN_TONE: Record<string, string> = {
  root: "bg-primary",
  llm: "bg-primary",
  tool: "bg-success",
};

const DRIFT_TONE: Record<string, string> = {
  synced: "text-success",
  drift: "text-warning",
  missing: "text-muted-foreground",
};

export default function LandingPage() {
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-40 left-1/2 h-[420px] w-[820px] -translate-x-1/2 rounded-full bg-accent opacity-70 blur-3xl"
        />

        <div className="relative mx-auto max-w-6xl px-4 pb-14 pt-16 sm:pt-24 md:px-6">
          <div className="mx-auto max-w-3xl text-center">
            <h1 className="text-balance text-4xl font-semibold leading-[1.05] tracking-[-0.035em] text-foreground sm:text-5xl lg:text-[4.25rem]">
              See every agent step and token.
            </h1>

            <p className="mx-auto mt-6 max-w-2xl text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
              Hextrail is a local-first flight recorder for AI coding agents.
              Watch traces, cache hits, spend, failures, and SKILL.md drift land
              in SQLite — with zero accounts, zero Docker, and zero outbound
              telemetry.
            </p>

            <div className="mx-auto mt-9 max-w-2xl rounded-xl border border-border bg-card p-2 text-left shadow-md">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg bg-muted px-4 py-3.5 font-mono text-sm">
                  <Terminal
                    aria-hidden="true"
                    className="size-4 shrink-0 text-primary"
                  />
                  <span aria-hidden="true" className="text-primary">
                    $
                  </span>
                  <span className="truncate text-foreground">npx hextrail</span>
                </div>
                <div className="flex items-center gap-2">
                  <CopyCommandButton command="npx hextrail" />
                  <Link
                    href="/"
                    className="inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground transition-all hover:-translate-y-0.5 hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card sm:flex-none"
                  >
                    Open Dashboard
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </Link>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-1 pt-3 text-xs text-muted-foreground">
                <span>
                  Node 22.5+ · binds 127.0.0.1:3737 · MIT licensed
                </span>
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-success"
                  />
                  No signup required
                </span>
              </div>
            </div>

            <p className="mt-7 text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
              Reads sessions from
            </p>
            <ul className="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-2">
              {PROVIDERS.map((provider) => (
                <li
                  key={provider}
                  className="rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground"
                >
                  {provider}
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-12 sm:mt-16">
            <TracePreviewFrame />
          </div>
        </div>
      </section>

      {/* Product artifacts */}
      <section id="features" className="border-t border-border">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              The runs that never stop, recorded.
            </h2>
            <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
              Every span, retry, and cache miss lands in one local ledger you can
              open, query, and prune.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Live run artifact */}
            <article className="rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-7">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full bg-success"
                  />
                  <h3 className="font-mono text-sm font-medium text-foreground">
                    agent.run
                  </h3>
                </div>
                <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  live session
                </span>
              </div>

              <ol className="mt-4 divide-y divide-border">
                {PREVIEW_SPANS.map((span, index) => (
                  <li
                    key={span.name}
                    className="flex items-center justify-between gap-3 py-2.5"
                    style={{ paddingLeft: `${index === 0 ? 0 : 14}px` }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full ${SPAN_TONE[span.kind]}`}
                      />
                      <div className="min-w-0">
                        <p className="truncate font-mono text-xs font-medium text-foreground">
                          {span.name}
                        </p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {span.meta}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {span.ms}
                    </span>
                  </li>
                ))}
              </ol>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent px-3 py-2.5">
                <span className="inline-flex items-center gap-2 text-xs font-medium text-accent-foreground">
                  <GitCompare aria-hidden="true" className="size-3.5" />
                  2 repeated tool calls detected
                </span>
                <span className="font-mono text-[11px] text-accent-foreground/80">
                  5,432 tok · $0.0114
                </span>
              </div>
            </article>

            {/* Spend artifact */}
            <article className="rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Coins aria-hidden="true" className="size-4 text-primary" />
                  <h3 className="text-sm font-medium text-foreground">
                    Today&apos;s local spend
                  </h3>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground">
                  62% cache
                </span>
              </div>

              <div className="mt-4 space-y-3">
                {PROVIDER_ROLLUP.map((row) => (
                  <div key={row.provider}>
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="font-medium text-foreground">
                        {row.provider}
                      </span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {row.tokens} · {row.cache}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: row.width }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex items-baseline justify-between gap-3 border-t border-border pt-4">
                <span className="text-xs text-muted-foreground">
                  All providers
                </span>
                <span className="font-mono text-lg font-medium tabular-nums text-foreground">
                  $9.55
                </span>
              </div>
            </article>

            {/* Skills artifact */}
            <article className="rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-12">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <GitCompare aria-hidden="true" className="size-4 text-primary" />
                  <h3 className="text-sm font-medium text-foreground">
                    Cross-provider SKILL.md matrix
                  </h3>
                </div>
                <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  /skills
                </span>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] text-muted-foreground">
                      <th className="py-2 pr-4 font-medium">Skill</th>
                      <th className="px-3 py-2 font-medium">Claude</th>
                      <th className="px-3 py-2 font-medium">Codex</th>
                      <th className="px-3 py-2 font-medium">Antigravity</th>
                      <th className="pl-3 py-2 text-right font-medium">
                        Footprint
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {SKILLS_DRIFT.map((row) => (
                      <tr key={row.skill}>
                        <td className="py-2.5 pr-4 font-mono font-medium text-foreground">
                          {row.skill}
                        </td>
                        <td className={`px-3 py-2.5 ${DRIFT_TONE[row.claude]}`}>
                          {row.claude}
                        </td>
                        <td className={`px-3 py-2.5 ${DRIFT_TONE[row.codex]}`}>
                          {row.codex}
                        </td>
                        <td
                          className={`px-3 py-2.5 ${DRIFT_TONE[row.antigravity]}`}
                        >
                          {row.antigravity}
                        </td>
                        <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-muted-foreground">
                          {row.tokens} tok
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          </div>

          <p className="mt-4 font-mono text-[11px] text-muted-foreground">
            Illustrative data from a local sample run. Your dashboard reads your
            own SQLite file.
          </p>
        </div>
      </section>

      {/* Three steps */}
      <section className="border-t border-border bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
            Up to speed in three steps.
          </h2>

          <ol className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 sm:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title} className="border-t border-border pt-5">
                <span
                  aria-hidden="true"
                  className="font-mono text-3xl font-medium tabular-nums text-primary/70"
                >
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h3 className="mt-3 text-lg font-semibold tracking-tight text-foreground">
                  {step.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {step.body}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Privacy */}
      <section className="border-t border-border">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-5">
              <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                Your prompts stay yours.
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground sm:text-base">
                Hextrail records the shape of an agent run, not the text inside
                it. Prompts, file contents, and tool arguments never reach the
                database, and credential patterns are stripped before write.
              </p>

              <ul className="mt-6 space-y-4">
                {PROMISES.map((promise) => (
                  <li key={promise.title} className="flex gap-3">
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground">
                      <promise.icon aria-hidden="true" className="size-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">
                        {promise.title}
                      </h3>
                      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                        {promise.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-7">
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-md">
                <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/50 px-5 py-3">
                  <span className="font-mono text-xs font-medium text-foreground">
                    What reaches SQLite
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-success">
                    <ShieldCheck aria-hidden="true" className="size-3.5" />
                    redaction on
                  </span>
                </div>

                <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        Never stored
                      </span>
                      <Lock
                        aria-hidden="true"
                        className="size-3.5 text-muted-foreground"
                      />
                    </div>
                    <ul className="mt-3 space-y-2.5">
                      {NEVER_STORED.map((item) => (
                        <li
                          key={item}
                          className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
                        >
                          <span>{item}</span>
                          <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                            excluded
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        Redacted before write
                      </span>
                      <ShieldCheck
                        aria-hidden="true"
                        className="size-3.5 text-success"
                      />
                    </div>
                    <ul className="mt-3 space-y-2.5">
                      {REDACTED_BEFORE_WRITE.map((item) => (
                        <li
                          key={item}
                          className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
                        >
                          <span>{item}</span>
                          <span className="rounded-full bg-accent px-2 py-0.5 font-mono text-[10px] font-medium text-accent-foreground">
                            [redacted]
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 font-mono text-[11px] text-muted-foreground">
                  <span>~/.hextrail/hextrail.db</span>
                  <span>node:sqlite · WAL</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Agent sources */}
      <section id="agents" className="border-t border-border bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Works with the agents you already run.
            </h2>
            <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
              No wrappers, no new IDE, no per-seat license. Hextrail reads what
              is already on disk.
            </p>
          </div>

          <ul className="mt-10 divide-y divide-border border-y border-border">
            {AGENT_SOURCES.map((agent) => (
              <li
                key={agent.name}
                className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
              >
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-foreground">
                    {agent.name}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {agent.detail}
                  </p>
                </div>
                <span className="w-fit shrink-0 rounded-full border border-border bg-card px-3 py-1 font-mono text-[11px] text-muted-foreground">
                  {agent.tag}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Connect */}
      <section id="connect" className="border-t border-border">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-4">
              <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                Connect any runtime in one file.
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                Start with{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  npx hextrail
                </code>
                , wrap a TypeScript agent with{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  @hextrail/sdk
                </code>
                , or stream spans into the OTLP receiver. Ingest is idempotent on
                (project, traceId).
              </p>

              <ul className="mt-6 space-y-3 border-t border-border pt-5 text-sm text-muted-foreground">
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>Safe retries without duplicate spans.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>Redaction before the SQLite write, not after.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>Standard OTLP/HTTP JSON alongside the SDK.</span>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-8">
              <LandingCodeTabs />
            </div>
          </div>
        </div>
      </section>

      {/* Deploy */}
      <section id="deploy" className="border-t border-border bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="max-w-2xl">
            <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Run solo on localhost, or self-host for a team.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Same MIT-licensed codebase and SQLite engine. Start with zero
              authentication on your laptop, or lock the dashboard behind
              HEXTRAIL_PASSWORD in Docker.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="flex flex-col justify-between rounded-xl border-2 border-primary/70 bg-card p-6">
              <div>
                <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
                    Local Solo
                  </h3>
                  <span className="font-mono text-xs font-medium text-primary">
                    $0 · default
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-sm text-muted-foreground">
                  {SOLO_FEATURES.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <Check
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-primary"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8">
                <Link
                  href="/"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground transition-all hover:-translate-y-0.5 hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Open Dashboard
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-6">
              <div>
                <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
                    Self-Hosted
                  </h3>
                  <span className="font-mono text-xs font-medium text-muted-foreground">
                    $0 · MIT
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-sm text-muted-foreground">
                  {SELF_HOSTED_FEATURES.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <Check
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-success"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8">
                <a
                  href="#connect"
                  className="inline-flex h-11 w-full items-center justify-center rounded-full border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  View connect guide
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="border-t border-border">
        <div className="mx-auto max-w-3xl px-4 py-16 sm:py-24 md:px-6">
          <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
            Questions before you boot it.
          </h2>

          <div className="mt-8 divide-y divide-border border-y border-border">
            {FAQS.map((item) => (
              <details key={item.q} className="group py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium text-foreground marker:content-none [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                  />
                </summary>
                <p className="mt-3 max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="px-4 pb-16 pt-4 md:px-6">
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-xl bg-primary px-6 py-14 text-center shadow-sm sm:px-12 sm:py-20">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-16 -top-20 size-64 rounded-full bg-white/10 blur-2xl"
          />
          <h2 className="relative text-balance text-3xl font-semibold tracking-[-0.03em] text-primary-foreground sm:text-4xl">
            Give Hextrail a run. It stays on your machine.
          </h2>
          <p className="relative mx-auto mt-4 max-w-xl text-sm leading-relaxed text-primary-foreground/85 sm:text-base">
            One command, one SQLite file, zero accounts. Inspect the first trace
            in under a minute.
          </p>

          <div className="relative mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/"
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-card px-6 text-sm font-medium text-foreground transition-all hover:-translate-y-0.5 hover:bg-card/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-primary sm:w-auto"
            >
              Open Dashboard
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <Link
              href="/landing#connect"
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full border border-white/35 px-6 text-sm font-medium text-primary-foreground transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:w-auto"
            >
              See the SDK
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          </div>

          <p className="relative mt-5 font-mono text-xs text-primary-foreground/75">
            $ npx hextrail
          </p>
        </div>
      </section>
    </>
  );
}
