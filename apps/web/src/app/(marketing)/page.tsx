import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  Check,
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
import {
  PROVIDER_META,
  ProviderLogo,
  type ProviderKey,
} from "@/components/landing/provider-logo";
import { TracePreviewFrame } from "@/components/landing/trace-preview-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "See every agent step and token",
  description:
    "100% local-first AI agent observability on SQLite. Track Claude Code, Codex, Antigravity, Gemini CLI, and custom SDK runs with zero cloud telemetry.",
  openGraph: {
    title: "See every agent step and token",
    description:
      "Local-first AI agent observability on SQLite. Traces, token spend, cache, and SKILL.md drift stay on your machine.",
    type: "website",
    siteName: "Hextrail",
  },
  twitter: {
    card: "summary_large_image",
    title: "See every agent step and token",
    description:
      "Local-first AI agent observability on SQLite. Traces, token spend, cache, and SKILL.md drift stay on your machine.",
  },
};

const PROVIDERS: readonly ProviderKey[] = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "cursor",
  "opencode",
];

interface ProductShot {
  readonly src: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly route: string;
  readonly href: string;
  readonly caption: string;
}

const FEATURED_SHOT: ProductShot = {
  src: "/shots/widget-hud.png",
  alt: "Hextrail Flight-Recorder widget HUD displaying local spend curve, hourly burn rate, provider mix, and recent trace activity",
  width: 956,
  height: 1082,
  title: "Flight-Recorder widget HUD",
  route: "/widget",
  href: "/widget",
  caption:
    "Keep a compact telemetry HUD pinned beside your editor. Live spend, hourly burn rate, provider share, and error spikes refresh from SQLite across 1h to 30d windows.",
};

const GALLERY_SHOTS: readonly ProductShot[] = [
  {
    src: "/shots/overview.png",
    alt: "Hextrail dashboard overview showing token totals, cache hit rate, estimated spend, latency, and recent agent traces",
    width: 1440,
    height: 900,
    title: "Overview",
    route: "/overview",
    href: "/overview",
    caption:
      "Token volume, cache hit rate, latency, and estimated USD spend rolled up across every local provider.",
  },
  {
    src: "/shots/traces.png",
    alt: "Hextrail trace explorer listing recorded agent runs with provider filters, status badges, and span waterfalls",
    width: 1440,
    height: 900,
    title: "Trace Explorer",
    route: "/traces",
    href: "/traces",
    caption:
      "Filter multi-span runs by provider, model, or status and inspect every tool call and redacted attribute.",
  },
  {
    src: "/shots/skills.png",
    alt: "Hextrail skills matrix comparing local SKILL.md files, content drift status, and token footprint across AI providers",
    width: 1440,
    height: 900,
    title: "Skills Matrix",
    route: "/skills",
    href: "/skills",
    caption:
      "Audit local SKILL.md files across providers, diff content drift, and sync missing placements from one table.",
  },
];

const PROVIDER_ROLLUP = [
  { provider: "Claude Code", tokens: "1.84M", cache: "68%", width: "82%" },
  { provider: "Codex", tokens: "790K", cache: "52%", width: "48%" },
  { provider: "Antigravity", tokens: "610K", cache: "61%", width: "38%" },
  { provider: "SDK / OTLP", tokens: "920K", cache: "39%", width: "55%" },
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

interface AgentSource {
  readonly name: string;
  readonly detail: string;
  readonly tag: string;
  readonly logos: readonly ProviderKey[];
}

const AGENT_SOURCES: readonly AgentSource[] = [
  {
    name: "Claude Code",
    detail: "Session logs, model spans, token and cache usage, tool calls.",
    tag: "Auto-sync",
    logos: ["claude"],
  },
  {
    name: "Codex",
    detail: "Local session history rolled into the same project ledger.",
    tag: "Auto-sync",
    logos: ["codex"],
  },
  {
    name: "Antigravity",
    detail: "T3 and standalone session files, parsed without prompt text.",
    tag: "Auto-sync",
    logos: ["antigravity"],
  },
  {
    name: "Gemini CLI",
    detail: "Local CLI sessions with per-turn token totals.",
    tag: "Auto-sync",
    logos: ["gemini"],
  },
  {
    name: "Cursor & OpenCode",
    detail: "SKILL.md discovery, drift diffs, and cross-provider sync.",
    tag: "Skills",
    logos: ["cursor", "opencode"],
  },
  {
    name: "Your own agents",
    detail: "Zero-dependency @hextrail/sdk or OTLP/HTTP JSON ingest.",
    tag: "SDK / OTLP",
    logos: [],
  },
];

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

const DRIFT_TONE: Record<string, string> = {
  synced: "text-success",
  drift: "text-warning",
  missing: "text-muted-foreground",
};

export default function LandingPage() {
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden pt-12 sm:pt-20">
        <div className="relative mx-auto max-w-6xl px-4 pb-8 sm:pb-10 md:px-6">
          <div className="hero-enter mx-auto max-w-3xl text-center">
            <h1 className="text-balance text-4xl font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground sm:text-5xl lg:text-[4.25rem]">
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
                  <Button
                    asChild
                    className="btn-step h-11 flex-1 gap-2 rounded-full px-5 text-sm sm:flex-none"
                  >
                    <Link href="/overview">
                      Open Dashboard
                      <ArrowRight data-icon="inline-end" aria-hidden="true" />
                    </Link>
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-1 pt-3 text-[13px] text-muted-foreground">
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
          </div>

          <div className="hero-enter mx-auto mt-8 max-w-4xl text-center">
            <p className="text-sm font-semibold tracking-tight text-foreground">
              Reads sessions from
            </p>
            <ul className="mx-auto mt-4 flex flex-wrap items-center justify-center gap-2.5">
              {PROVIDERS.map((provider) => (
                <li key={provider}>
                  <Badge
                    variant="outline"
                    className="h-11 gap-2.5 rounded-full border-border bg-card px-4 text-sm font-medium text-foreground shadow-sm"
                  >
                    <ProviderLogo provider={provider} size="size-5" />
                    {PROVIDER_META[provider].label}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>

          <dl className="mx-auto mt-10 grid w-full max-w-3xl grid-cols-1 divide-y divide-border overflow-hidden rounded-xl border border-border bg-background sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="bg-background px-4 py-3 text-left">
              <dt className="text-[13px] font-medium text-foreground">
                Local SQLite
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">
                One file you can copy or delete.
              </dd>
            </div>
            <div className="bg-background px-4 py-3 text-left">
              <dt className="text-[13px] font-medium text-foreground">
                No accounts
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">
                Opens on localhost with zero login.
              </dd>
            </div>
            <div className="bg-background px-4 py-3 text-left">
              <dt className="text-[13px] font-medium text-foreground">
                SDK and OTLP
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">
                Bring any agent runtime you already run.
              </dd>
            </div>
          </dl>
        </div>
      </section>

      {/* Product frame */}
      <section id="product">
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:pb-24 sm:pt-12 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
              The whole run, one screen.
            </h2>
            <p className="max-w-sm text-base leading-relaxed text-muted-foreground">
              Span waterfalls, attributes, cache, and cost — inspected straight
              from your local server.
            </p>
          </div>

          <div className="mt-8">
            <TracePreviewFrame />
          </div>
        </div>
      </section>

      {/* Product screens */}
      <section id="screens" className="bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
              Inside the local workbench.
            </h2>
            <p className="max-w-sm text-base leading-relaxed text-muted-foreground">
              Real screens from 127.0.0.1:3737 — a live flight-recorder HUD
              alongside overview, trace, and skills views.
            </p>
          </div>

          <figure className="mt-10 grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card shadow-md lg:grid-cols-12">
            <div className="relative flex items-center justify-center overflow-hidden border-b border-border bg-muted/30 p-4 sm:p-6 lg:col-span-7 lg:border-b-0 lg:border-r">
              <Image
                src={FEATURED_SHOT.src}
                alt={FEATURED_SHOT.alt}
                width={FEATURED_SHOT.width}
                height={FEATURED_SHOT.height}
                sizes="(min-width: 1024px) 540px, 100vw"
                className="block max-h-[520px] w-auto rounded-lg object-contain shadow-sm"
              />
            </div>

            <figcaption className="flex flex-col justify-between gap-6 p-5 sm:p-6 lg:col-span-5">
              <div>
                <Badge
                  variant="outline"
                  className="bg-muted font-mono text-[11px] text-muted-foreground"
                >
                  {FEATURED_SHOT.route}
                </Badge>
                <h3 className="mt-3 text-xl font-bold tracking-tight text-foreground">
                  {FEATURED_SHOT.title}
                </h3>
                <p className="mt-2 text-base leading-relaxed text-muted-foreground">
                  {FEATURED_SHOT.caption}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <span className="font-mono text-[11px] text-muted-foreground">
                  15s local poll · SQLite
                </span>
                <Link
                  href={FEATURED_SHOT.href}
                  className="inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Open widget HUD
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              </div>
            </figcaption>
          </figure>

          <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
            {GALLERY_SHOTS.map((shot) => (
              <figure
                key={shot.src}
                className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-md"
              >
                <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-border bg-muted/40">
                  <Image
                    src={shot.src}
                    alt={shot.alt}
                    width={shot.width}
                    height={shot.height}
                    sizes="(min-width: 1024px) 360px, 100vw"
                    className="block h-full w-full object-cover object-top"
                  />
                </div>

                <figcaption className="flex flex-1 flex-col gap-2 p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-foreground">
                      {shot.title}
                    </h3>
                    <Link
                      href={shot.href}
                      className="rounded-sm font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {shot.route}
                    </Link>
                  </div>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    {shot.caption}
                  </p>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      {/* Product artifacts */}
      <section id="features">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
              Spend and skills, kept in one ledger.
            </h2>
            <p className="max-w-xs text-base leading-relaxed text-muted-foreground">
              Every span, retry, and cache miss lands in one local file you can
              open, query, and prune.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Spend artifact */}
            <article className="rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Coins aria-hidden="true" className="size-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">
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
                    <div className="flex items-center justify-between gap-3 text-[13px]">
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
                <span className="text-[13px] text-muted-foreground">
                  All providers
                </span>
                <span className="font-mono text-lg font-medium tabular-nums text-foreground">
                  $9.55
                </span>
              </div>
            </article>

            {/* Skills artifact */}
            <article className="rounded-xl border border-border bg-card p-5 shadow-md lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <GitCompare aria-hidden="true" className="size-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">
                    Cross-provider SKILL.md matrix
                  </h3>
                </div>
                <Badge
                  variant="outline"
                  className="bg-muted font-mono text-[11px] text-muted-foreground"
                >
                  /skills
                </Badge>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-left text-[13px]">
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
        </div>
      </section>

      {/* Three steps */}
      <section className="bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <h2 className="max-w-2xl text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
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
                <h3 className="mt-3 text-lg font-bold tracking-tight text-foreground">
                  {step.title}
                </h3>
                <p className="mt-2 text-base leading-relaxed text-muted-foreground">
                  {step.body}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Privacy */}
      <section>
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-5">
              <h2 className="text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
                Your prompts stay yours.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-muted-foreground">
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
                      <h3 className="text-sm font-bold text-foreground">
                        {promise.title}
                      </h3>
                      <p className="mt-1 text-base leading-relaxed text-muted-foreground">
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
                      <span className="text-[13px] font-semibold text-foreground">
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
                          className="flex items-center justify-between gap-2 text-sm text-muted-foreground"
                        >
                          <span>{item}</span>
                          <Badge
                            variant="secondary"
                            className="font-mono text-[13px] text-muted-foreground"
                          >
                            excluded
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-foreground">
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
                          className="flex items-center justify-between gap-2 text-sm text-muted-foreground"
                        >
                          <span>{item}</span>
                          <Badge className="bg-accent font-mono text-[13px] font-medium text-accent-foreground">
                            [redacted]
                          </Badge>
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
      <section id="agents" className="bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-xl text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
              Works with the agents you already run.
            </h2>
            <p className="max-w-xs text-base leading-relaxed text-muted-foreground">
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
                <div className="flex min-w-0 items-center gap-3">
                  {agent.logos.length > 0 ? (
                    <span className="flex shrink-0 items-center gap-1">
                      {agent.logos.map((provider) => (
                        <ProviderLogo
                          key={provider}
                          provider={provider}
                          size="size-5"
                        />
                      ))}
                    </span>
                  ) : (
                    <span className="grid size-5 shrink-0 place-items-center rounded bg-accent text-accent-foreground">
                      <Terminal aria-hidden="true" className="size-3" />
                    </span>
                  )}
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-foreground">
                      {agent.name}
                    </h3>
                    <p className="mt-1 text-base text-muted-foreground">
                      {agent.detail}
                    </p>
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className="w-fit shrink-0 bg-card font-mono text-[11px] text-muted-foreground"
                >
                  {agent.tag}
                </Badge>
              </li>
            ))}
          </ul>

          <div className="mt-8 grid grid-cols-1 items-center gap-6 rounded-xl border border-border bg-background p-5 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:p-6">
            <div>
              <p className="text-[13px] font-medium text-foreground">
                Your agents
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Sessions already on disk
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {PROVIDERS.slice(0, 4).map((provider) => (
                  <Badge
                    key={provider}
                    variant="secondary"
                    className="gap-1 px-2.5 py-1 text-[11px] font-medium text-muted-foreground"
                  >
                    <ProviderLogo provider={provider} size="size-3" />
                    {PROVIDER_META[provider].label}
                  </Badge>
                ))}
              </div>
            </div>

            <div
              aria-hidden="true"
              className="hidden items-center gap-1 text-muted-foreground sm:flex"
            >
              <span className="h-px w-6 bg-border lg:w-10" />
              <ArrowRight className="flow-pulse size-4" />
            </div>

            <div>
              <p className="text-[13px] font-medium text-foreground">
                ~/.hextrail/hextrail.db
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                node:sqlite · WAL mode
              </p>
              <span className="mt-3 inline-flex rounded-full bg-primary px-2.5 py-1 font-mono text-[11px] text-primary-foreground">
                stays local
              </span>
            </div>

            <div
              aria-hidden="true"
              className="hidden items-center gap-1 text-muted-foreground sm:flex"
            >
              <span className="h-px w-6 bg-border lg:w-10" />
              <ArrowRight className="flow-pulse size-4" />
            </div>

            <div>
              <p className="text-[13px] font-medium text-foreground">Dashboard</p>
              <p className="mt-1 text-sm text-muted-foreground">
                127.0.0.1:3737
              </p>
              <p className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-success">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-success"
                />
                zero outbound calls
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Connect */}
      <section id="connect">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-4">
              <h2 className="text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
                Connect any runtime in one file.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-muted-foreground">
                Start with{" "}
                <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  npx hextrail
                </code>
                , wrap a TypeScript agent with{" "}
                <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  @hextrail/sdk
                </code>
                , or stream spans into the OTLP receiver. Ingest is idempotent on
                (project, traceId).
              </p>

              <ul className="mt-6 space-y-3 border-t border-border pt-5 text-base text-muted-foreground">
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
      <section id="deploy" className="bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="max-w-2xl">
            <h2 className="text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
              Run solo on localhost, or self-host for a team.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground">
              Same MIT-licensed codebase and SQLite engine. Start with zero
              authentication on your laptop, or lock the dashboard behind
              HEXTRAIL_PASSWORD in Docker.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="flex flex-col justify-between rounded-xl border-2 border-primary/70 bg-card p-6">
              <div>
                <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
                  <h3 className="text-lg font-bold tracking-tight text-foreground">
                    Local Solo
                  </h3>
                  <span className="font-mono text-xs font-medium text-primary">
                    $0 · default
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-base text-muted-foreground">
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
                <Button
                  asChild
                  className="btn-step h-11 w-full gap-2 rounded-full px-4 text-sm"
                >
                  <Link href="/overview">
                    Open Dashboard
                    <ArrowRight data-icon="inline-end" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-6">
              <div>
                <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
                  <h3 className="text-lg font-bold tracking-tight text-foreground">
                    Self-Hosted
                  </h3>
                  <span className="font-mono text-xs font-medium text-muted-foreground">
                    $0 · MIT
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-base text-muted-foreground">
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
                <Button
                  asChild
                  variant="outline"
                  className="h-11 w-full rounded-full bg-background px-4 text-sm"
                >
                  <a href="#connect">View connect guide</a>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <h2 className="text-balance text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
            Questions before you boot it.
          </h2>

          <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
            {FAQS.map((item) => (
              <div key={item.q} className="border-t border-border pt-4">
                <h3 className="text-base font-bold text-foreground">
                  {item.q}
                </h3>
                <p className="mt-2 max-w-[62ch] text-base leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="px-4 pb-16 pt-4 md:px-6">
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-xl bg-primary px-6 py-14 shadow-sm sm:px-12 sm:py-20">
          <div className="relative max-w-2xl">
            <h2 className="text-balance text-3xl font-bold tracking-[-0.03em] text-primary-foreground sm:text-4xl">
              Give Hextrail a run. It stays on your machine.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-primary-foreground/85">
              One command, one SQLite file, zero accounts. Inspect the first
              trace in under a minute.
            </p>

            <div className="mt-8">
              <Button
                asChild
                className="btn-step h-11 w-full gap-2 rounded-full bg-card px-6 text-sm text-foreground hover:bg-card/90 sm:w-auto"
              >
                <Link href="/overview">
                  Open Dashboard
                  <ArrowRight data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>
            </div>

            <p className="mt-5 font-mono text-xs text-primary-foreground/75">
              $ npx hextrail
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
