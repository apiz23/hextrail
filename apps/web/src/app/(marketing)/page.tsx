import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  Check,
  Coins,
  Database,
  GitCompare,
  GitPullRequest,
  Lock,
  PlusCircle,
  ShieldCheck,
  Smartphone,
  Star,
  Terminal,
} from "lucide-react";

import {
  CopyCommandButton,
  LandingCodeTabs,
} from "@/components/landing/landing-code-tabs";
import { ProductShowcase } from "@/components/landing/product-showcase";
import {
  PROVIDER_META,
  ProviderLogo,
  type ProviderKey,
} from "@/components/landing/provider-logo";
import { TracePreviewFrame } from "@/components/landing/trace-preview-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const REPO_URL = "https://github.com/apiz23/hextrail";
const CONTRIBUTING_URL = `${REPO_URL}/blob/main/CONTRIBUTING.md`;
const GOOD_FIRST_ISSUES_URL = `${REPO_URL}/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22`;
const MONITOR_DESIGN_URL = `${REPO_URL}/blob/main/docs/agent-monitor-design.md`;
const STATS_CONTRACT_URL = `${REPO_URL}/blob/main/docs/agent-monitor-stats-contract.md`;

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",
  ),
  title: "See every agent step, token, and cost",
  description:
    "100% local-first flight recorder and read-only mobile monitor on SQLite. Trace Claude Code, Codex, Antigravity, Gemini CLI, OpenCode skills, SDK, and OTLP runs; keep host-side policy in agentd; monitor live status, diffs, and local token/cache/USD stats from a paired phone over Tailscale or LAN.",
  openGraph: {
    title: "See every agent step, token, and cost",
    description:
      "Local-first AI agent observability on SQLite plus agentd: host-side policy gate, read-only stats + status/diff phone monitor, and Phase 3 home-screen widget stats preview. Zero accounts, zero outbound telemetry.",
    type: "website",
    siteName: "Hextrail",
    url: "/",
    images: [
      {
        url: "/screenshots/landing.png",
        width: 1440,
        height: 900,
        alt: "Hextrail landing page — local-first flight recorder and read-only agent monitor for coding agents.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "See every agent step, token, and cost",
    description:
      "Local-first AI agent observability on SQLite plus agentd: a host-side policy gate, Stats-first read-only phone monitor, and Phase 3 home-screen widget stats preview.",
    images: ["/screenshots/landing.png"],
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

const STATS_HIGHLIGHTS = [
  { label: "Est. spend", value: "$0.42", detail: "today · reported + estimated" },
  { label: "Tokens", value: "1.8M", detail: "620K in · 140K out" },
  { label: "Cache hit", value: "68%", detail: "980K cache read" },
  { label: "Turns", value: "14", detail: "46 tools · 0 errors" },
] as const;

const STEPS = [
  {
    title: "Boot it locally",
    body: "Run npx hextrail. The standalone server opens on 127.0.0.1:3737 and writes to ~/.hextrail/hextrail.db. Build agentd when you want host-side policy gates and a read-only phone monitor.",
  },
  {
    title: "It picks up your sessions",
    body: "Startup sync imports Claude Code, Codex, Antigravity, and Gemini CLI logs. SKILL.md files are scanned across Claude Code, Codex, Antigravity, Shared Agents, Cursor, and OpenCode, and agentd keeps live threads in ~/.hextrail/agentd.db.",
  },
  {
    title: "Read the recorder, monitor stats from your phone",
    body: "Inspect span waterfalls, token spend, cache hits, runaway loops, failures, and skill drift — then check today's spend, tokens, cache, tools, and errors plus live thread status and diffs read-only from the paired phone. Prompts, approvals, and interrupts stay on the host or in your coding client.",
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
    name: "OpenCode & Cursor",
    detail: "SKILL.md discovery, drift diffs, cross-provider sync, and daemon provider support.",
    tag: "Skills · daemon",
    logos: ["opencode", "cursor"],
  },
  {
    name: "Your own agents",
    detail: "Zero-dependency @hextrail/sdk or OTLP/HTTP JSON ingest.",
    tag: "SDK / OTLP",
    logos: [],
  },
  {
    name: "Agent monitor (agentd)",
    detail:
      "Host-side allow/ask/deny policy gate, local read-only token/cost/error stats, and a Stats-first phone monitor for status and diffs.",
    tag: "Daemon · Stats · read-only",
    logos: [],
  },
];

const MONITOR_FEATURES = [
  {
    icon: ShieldCheck,
    title: "Host-side policy gate before exec",
    body: "allow / ask / deny rules run locally on the host before a tool call, workspace containment is checked with realpath, and host-approved actions bind to a single-use action hash. Decisions never leave the host.",
  },
  {
    icon: Lock,
    title: "Pair once, revoke instantly",
    body: "A 60-second single-use QR payload plus a 4-digit SAS confirmation pairs one phone. TLS 1.3 SPKI pinning and P-256 DPoP-signed requests replace any cloud relay.",
  },
  {
    icon: Smartphone,
    title: "Stats-first, read-only phone monitor",
    body: "After pairing, the unlocked phone lands on a Stats home: Today / 7d / 30d token, cache, USD, turn, tool, and error cards, provider/model bars, and a daily mini chart. GET /api/stats requires full-scope bearer + DPoP. Threads and diffs stay view-only — no prompts, approve/reject, interrupts, or remote commands.",
  },
  {
    icon: Bot,
    title: "Widgets with today's stats (preview)",
    body: "Small 2×2 and medium 4×2 layouts show running and needs-approval counts plus compact today aggregates like Today $0.42 · 1.8M tok · 68% cache from agentd's read-only status:read /api/summary. Lock-screen safe, aggregates only. Widget code + tests are done; native Xcode/Gradle build is next.",
  },
] as const;

const CONTRIBUTOR_LINKS = [
  {
    icon: Star,
    title: "GitHub repository",
    body: "Explore the monorepo, star the project, and follow releases for the CLI, SDK, and agent monitor.",
    cta: "Open on GitHub",
    href: REPO_URL,
  },
  {
    icon: GitPullRequest,
    title: "Good first issues",
    body: "Pick up a scoped issue across the dashboard, daemon, policy, crypto, mobile app, or docs.",
    cta: "Browse issues",
    href: GOOD_FIRST_ISSUES_URL,
  },
  {
    icon: BookOpen,
    title: "Contributing guide",
    body: "Local setup, repo structure, test expectations, coding conventions, and the pull-request checklist.",
    cta: "Read CONTRIBUTING.md",
    href: CONTRIBUTING_URL,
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
  {
    icon: Smartphone,
    title: "Read-only phone monitor, no cloud relay",
    body: "agentd binds loopback by default, pins TLS SPKI from the QR payload, and signs device requests with a P-256 key. The paired phone views local Stats (tokens, cache, USD, tools, errors) plus status and diffs; GET /api/stats is aggregates only with full-scope bearer + DPoP, and widget summaries stay status:read and compact. Code, credentials, policy, and approvals stay on your host.",
  },
] as const;

const SOLO_FEATURES = [
  "npx hextrail on 127.0.0.1:3737",
  "Zero login by default",
  "Pure node:sqlite at ~/.hextrail/hextrail.db",
  "Automatic Claude Code, Codex & Antigravity sync",
  "Skills Hub with SKILL.md drift diff",
  "Local agentd daemon + Stats-first read-only phone monitor",
] as const;

const SELF_HOSTED_FEATURES = [
  "Dockerfile & standalone Next.js server",
  "Optional HEXTRAIL_PASSWORD lock",
  "POST /api/v1/traces & OTLP/HTTP JSON",
  "SHA-256 hashed project API keys",
  "Fixed-window SQLite rate limiting",
  "Read-only stats + phone monitor over Tailscale or LAN (no cloud relay)",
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
  {
    q: "Is there a mobile app or home-screen widget?",
    a: "Yes, both are monitor-only. The Expo/React Native companion pairs with the local agentd daemon using QR + a 4-digit SAS and lands on a Stats-first home: Today / 7d / 30d cards for estimated USD spend, tokens, cache hit rate, and turns, plus token breakdown, provider bars, model rows, a daily mini chart, and top tools. Threads and diffs remain read-only views. It cannot send prompts, approve or reject tool calls, or interrupt runs — those stay on the host or in your coding client, like T3 Code. Widget and Live Activities code + tests are implemented, with widget layouts showing today's compact stats aggregates from the read-only status:read /api/summary endpoint; native Xcode/Gradle builds are still pending.",
  },
  {
    q: "What do the phone stats include — and exclude?",
    a: "GET /api/stats?days=1..30 is available only to the unlocked paired device using its full-scope bearer token plus P-256 DPoP signing; widget tokens get 403. It aggregates token counts (input, output, cache read/write), cache hit rate, turns, tool calls, approval requests, errors, reported/estimated USD spend, and provider/model/daily breakdowns locally from agentd's SQLite WAL with no outbound calls. It returns strictly aggregate numbers — no prompts, code, file paths, raw commands, tool arguments, or secrets. Widgets receive only today's compact stats totals through /api/summary, which stays under 1.5 KB and lock-screen safe.",
  },
  {
    q: "Does the agent monitor need a cloud relay or accounts?",
    a: "No. agentd binds 127.0.0.1 by default and refuses non-loopback binds without an explicit flag. Phone pairing uses TLS 1.3 with SPKI pinning over direct Tailscale WireGuard (recommended) or opt-in LAN, plus DPoP-style device signing and a single-device model where re-pairing or revoking closes old sessions. The phone is a read-only viewer; policy, approvals, and tool execution stay on the host. There is no creator backend and no user account.",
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
      <section className="relative overflow-hidden pt-16 sm:pt-24">
        <div className="relative mx-auto max-w-6xl px-4 pb-8 sm:pb-10 md:px-6">
          <div className="hero-enter mx-auto max-w-3xl text-center">
            <h1 className="text-balance text-4xl font-semibold leading-[1.05] tracking-[-0.035em] text-foreground sm:text-5xl lg:text-[4.1rem]">
              See every agent step, token, and cost.
            </h1>

            <p className="mx-auto mt-6 max-w-[62ch] text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
              Hextrail is a local-first flight recorder and read-only monitor for
              AI coding agents. Trace Claude Code, Codex, Antigravity, Gemini CLI,
              OpenCode skills, and custom SDK or OTLP runs in SQLite, keep
              host-side tool policy in the local{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
                agentd
              </code>{" "}
              daemon, and monitor local token/cache/USD stats plus live status
              and diffs from a paired phone over Tailscale or LAN — with zero
              accounts and zero outbound telemetry.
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
              Works across your agent stack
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

          <dl className="mx-auto mt-10 grid w-full max-w-4xl grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border lg:grid-cols-4">
            <div className="bg-background px-3.5 py-3 text-left sm:px-4">
              <dt className="text-[13px] font-medium text-foreground">
                Local SQLite
              </dt>
              <dd className="mt-1 text-pretty text-sm text-muted-foreground">
                One file you can copy or delete.
              </dd>
            </div>
            <div className="bg-background px-3.5 py-3 text-left sm:px-4">
              <dt className="text-[13px] font-medium text-foreground">
                Agent monitor
              </dt>
              <dd className="mt-1 text-pretty text-sm text-muted-foreground">
                Local agentd daemon + read-only stats &amp; status phone monitor.
              </dd>
            </div>
            <div className="bg-background px-3.5 py-3 text-left sm:px-4">
              <dt className="text-[13px] font-medium text-foreground">
                SDK and OTLP
              </dt>
              <dd className="mt-1 text-pretty text-sm text-muted-foreground">
                Bring any agent runtime you already run.
              </dd>
            </div>
            <div className="bg-background px-3.5 py-3 text-left sm:px-4">
              <dt className="text-[13px] font-medium text-foreground">
                No accounts
              </dt>
              <dd className="mt-1 text-pretty text-sm text-muted-foreground">
                Opens on localhost with zero login.
              </dd>
            </div>
          </dl>

          <div className="mx-auto mt-8 flex max-w-3xl flex-col items-center justify-center gap-x-6 gap-y-1 text-center text-sm text-muted-foreground sm:flex-row">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-md px-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
            >
              <Star aria-hidden="true" className="size-4 text-primary" />
              Open source on GitHub
            </a>
            <span aria-hidden="true" className="hidden text-border sm:inline">
              /
            </span>
            <a
              href={CONTRIBUTING_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-md px-1 underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
            >
              <BookOpen aria-hidden="true" className="size-4" />
              Contributing guide
            </a>
            <span aria-hidden="true" className="hidden text-border sm:inline">
              /
            </span>
            <span className="py-1 font-mono text-xs sm:py-0">
              MIT licensed · PRs welcome
            </span>
          </div>
        </div>
      </section>

      {/* Visual product showcase */}
      <section id="showcase" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:pb-24 sm:pt-14 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              One local flight recorder. Six views.
            </h2>
            <p className="max-w-sm text-pretty text-base leading-relaxed text-muted-foreground">
              Real screenshots of the local dashboard, trace waterfall, Skills
              Hub, and Add Skill drawer, plus the read-only agent monitor
              Stats-first phone, thread list, and Phase 3 widget stats preview.
              Demo data shown.
            </p>
          </div>

          <div className="mt-8">
            <ProductShowcase />
          </div>
        </div>
      </section>

      {/* Interactive product frame */}
      <section id="product" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Click any span. See the whole run.
            </h2>
            <p className="max-w-sm text-pretty text-base leading-relaxed text-muted-foreground">
              Interactive preview: pick a span in the waterfall to inspect
              tokens, cache, cost, and redacted attributes.
            </p>
          </div>

          <div className="mt-8">
            <TracePreviewFrame />
          </div>
        </div>
      </section>

      {/* Agent monitor */}
      <section id="monitor" className="scroll-mt-24 bg-card/40 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-7">
              <Badge
                variant="outline"
                className="h-auto max-w-full whitespace-normal gap-2 rounded-full bg-background px-3 py-1 text-left font-mono text-xs font-medium text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-success"
                />
                Agent monitor · read-only stats + phone monitor
              </Badge>
              <h2 className="mt-5 max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                The policy gate stays on your host. The monitor fits in your
                pocket.
              </h2>
              <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  agentd
                </code>{" "}
                is a local-first daemon that supervises coding agent threads in
                SQLite WAL, pauses risky tool calls behind a host-side allow /
                ask / deny policy, aggregates local read-only stats, and streams
                live status and diffs to one paired phone. The phone is
                monitor-only — a Stats-first home (Today / 7d / 30d tokens,
                cache, USD spend, turns, tools, errors) plus read-only status,
                diffs, and settings, with no prompt input, no approve/reject, no
                interrupts, and no remote command execution. Code, git repos,
                provider credentials, approvals, and policy never leave the
                host. No creator backend, no accounts, no cloud relay; remote
                approvals stay in your coding client, like T3 Code.
              </p>

              <ul className="mt-6 space-y-3 border-t border-border pt-5 text-base text-muted-foreground">
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Direct transport over Tailscale WireGuard (recommended) or
                    opt-in LAN with TLS 1.3 + out-of-band SPKI pinning.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Fail closed: auth failures, unknown Host headers, any Origin
                    header, and host-side policy timeouts deny by default.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Single paired read-only viewer: QR + 4-digit SAS confirm,
                    DPoP-style P-256 request signing, and instant revoke that
                    closes live WebSockets.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Local read-only stats:{" "}
                    <code className="rounded-[6px] bg-muted px-1 font-mono text-[0.85em] text-foreground">
                      GET /api/stats?days=1..30
                    </code>{" "}
                    (unlocked phone only, full-scope bearer + DPoP) aggregates
                    tokens, cache hit rate, USD spend, turns, tool calls, and
                    errors by provider, model, and day from SQLite WAL —
                    aggregates only, no prompts, code, paths, or raw commands.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Phone surface is view-only: Stats home, live thread status,
                    diffs, and settings — never prompts, approvals, or
                    interrupts.
                  </span>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-5">
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-md">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[oklch(0.2_0_0)] px-4 py-2 font-mono text-xs text-[oklch(0.75_0_0)]">
                  <span className="inline-flex items-center gap-1.5 text-[oklch(0.97_0_0)]">
                    <Terminal
                      aria-hidden="true"
                      className="size-3.5 text-[oklch(0.78_0_0)]"
                    />
                    shell · agentd (local)
                  </span>
                  <span>~/.hextrail/agentd.db</span>
                </div>
                <pre className="overflow-x-auto bg-[oklch(0.19_0_0)] p-4 font-mono text-xs leading-relaxed text-[oklch(0.95_0_0)] sm:p-5">
                  <code>{`# Build the daemon, mint local TLS + SPKI pin
pnpm --filter @hextrail/daemon build
node apps/daemon/dist/cli.js tls init

# Start on 127.0.0.1:8443 with HTTPS + WSS
node apps/daemon/dist/cli.js start --tls

# Print a 60s QR payload for the phone
node apps/daemon/dist/cli.js pair \\
  --url https://100.88.12.4:8443 \\
  --lan https://mbp.local:8443`}</code>
                </pre>
              </div>
              <p className="mt-3 text-pretty text-sm leading-relaxed text-muted-foreground">
                Loopback bind by default; any non-loopback bind requires{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  --unsafe-bind
                </code>{" "}
                plus an explicit Host allowlist. Pairing requests are confirmed
                locally on the host with{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  agentd pair pending
                </code>{" "}
                and{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  pair approve &lt;pairingId&gt;
                </code>
                .
              </p>
            </div>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-xl border border-border bg-card p-5 shadow-md sm:p-6 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-2 font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                  <BarChart3 aria-hidden="true" className="size-3.5 text-primary" />
                  Stats monitoring · local read-only aggregates
                </p>
                <Badge
                  variant="outline"
                  className="bg-background font-mono text-xs text-muted-foreground"
                >
                  GET /api/stats?days=1..30
                </Badge>
              </div>
              <h3 className="mt-3 max-w-xl text-balance text-xl font-semibold tracking-[-0.02em] text-foreground sm:text-2xl">
                Today&apos;s spend, cache, and tool activity — computed on your
                host.
              </h3>
              <p className="mt-2 max-w-2xl text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  agentd
                </code>{" "}
                aggregates usage and activity straight from its SQLite WAL into
                provider, model, and daily rows with deterministic sorting,
                reported vs. estimated USD cost, and an unpriced-model list. No
                new usage table, no outbound calls, and no raw prompts, code,
                paths, or commands in the response.
              </p>

              <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-y border-border py-4 sm:grid-cols-4 sm:gap-y-0 sm:divide-x sm:divide-border">
                {STATS_HIGHLIGHTS.map((item, idx) => (
                  <div
                    key={item.label}
                    className={idx > 0 ? "sm:pl-4" : undefined}
                  >
                    <dt className="font-mono text-xs uppercase tracking-[0.08em] text-muted-foreground">
                      {item.label}
                    </dt>
                    <dd className="mt-1 font-mono text-xl font-medium tabular-nums text-foreground">
                      {item.value}
                    </dd>
                    <dd className="mt-1 text-xs leading-snug text-muted-foreground">
                      {item.detail}
                    </dd>
                  </div>
                ))}
              </dl>

              <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4 font-mono text-xs text-muted-foreground">
                <span className="rounded-full border border-border bg-background px-2.5 py-1">
                  full-scope bearer + DPoP
                </span>
                <span className="rounded-full border border-border bg-background px-2.5 py-1">
                  widget token → 403
                </span>
                <span className="rounded-full border border-border bg-background px-2.5 py-1">
                  Cache-Control: no-store
                </span>
                <span className="rounded-full border border-border bg-background px-2.5 py-1">
                  aggregates only · no remote control
                </span>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-md lg:col-span-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-3 font-mono text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-2 text-foreground">
                  <Smartphone
                    aria-hidden="true"
                    className="size-3.5 text-primary"
                  />
                  mobile · Stats home (read-only)
                </span>
                <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs">
                  Today / 7d / 30d
                </span>
              </div>
              <div className="aspect-[16/10] bg-background">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/screenshots/mobile-stats.png"
                  alt="Read-only mobile Stats home preview: ocgt-mbp host with Tailscale pill, Today / 7d / 30d toggle, estimated spend $0.42, 1.8M tokens, 68% cache, 14 turns, token breakdown, provider bars, model rows, daily mini chart, top tools, and Stats/Threads/Settings navigation — no prompt input, approve/reject, or interrupt controls."
                  width={1440}
                  height={900}
                  loading="lazy"
                  decoding="async"
                  className="block h-full w-full"
                />
              </div>
              <div className="border-t border-border px-4 py-3 text-pretty text-sm leading-relaxed text-muted-foreground">
                After pairing, the phone opens on Stats with Today / 7d / 30d
                cards, token breakdown, provider bars, model rows, daily mini
                chart, and top tools. Threads and diffs stay read-only views.
              </div>
            </div>
          </div>

          <div className="mt-6 overflow-hidden rounded-xl border border-border bg-card shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-3 font-mono text-xs text-muted-foreground sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
                  <span className="size-2.5 rounded-full bg-destructive/60" />
                  <span className="size-2.5 rounded-full bg-warning/60" />
                  <span className="size-2.5 rounded-full bg-success/60" />
                </span>
                <Smartphone
                  aria-hidden="true"
                  className="ml-1 size-3.5 shrink-0 text-primary"
                />
                <span className="truncate text-foreground">
                  agent monitor · read-only phone threads + widget stats preview
                </span>
              </div>
              <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs">
                Monitor-only · widget preview
              </span>
            </div>
            <div className="aspect-[16/10] bg-background">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/screenshots/agent-widget.png"
                alt="Agent monitor preview: read-only phone thread list with a Tailscale/LAN pill, READ-ONLY banner, and no remote controls; home-screen widget layouts showing 2 running and 1 needs approval plus today's stats strip ($0.42 spend, 1.8M tokens, 68% cache) from status:read summary; and local-only stats details — no approve/reject controls, prompt input, or interrupt button."
                width={1440}
                height={900}
                loading="lazy"
                decoding="async"
                className="block h-full w-full"
              />
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {MONITOR_FEATURES.map((feature) => (
              <article
                key={feature.title}
                className="rounded-xl border border-border bg-background p-5"
              >
                <div className="flex items-start gap-2.5">
                  <feature.icon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-primary"
                  />
                  <h3 className="text-balance text-sm font-semibold leading-snug text-foreground">
                    {feature.title}
                  </h3>
                </div>
                <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
                  {feature.body}
                </p>
              </article>
            ))}
          </div>

          <div className="mt-5 flex flex-col gap-3 text-sm text-muted-foreground">
            <p className="max-w-[72ch] text-pretty leading-relaxed">
              Phase 1, Phase 2, and the read-only stats monitoring extension are
              implemented across{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                apps/daemon
              </code>
              ,{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                packages/protocol
              </code>
              ,{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                packages/policy
              </code>
              ,{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                packages/crypto
              </code>
              , and{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                apps/mobile
              </code>
              : Stats-first read-only phone home plus{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                GET /api/stats
              </code>{" "}
              and today-stats widget aggregates in{" "}
              <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                /api/summary
              </code>
              . Widget and Live Activities code + tests are in place; native
              Xcode/Gradle builds remain pending.
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <a
                href={MONITOR_DESIGN_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-1 rounded-md font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
              >
                Read the design spec
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </a>
              <a
                href={STATS_CONTRACT_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-1 rounded-md font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
              >
                Stats contract
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Product artifacts */}
      <section id="features" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Spend and skills, kept in one ledger.
            </h2>
            <p className="max-w-xs text-pretty text-base leading-relaxed text-muted-foreground">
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
                  <h3 className="text-sm font-medium text-foreground">
                    Today&apos;s local spend
                  </h3>
                </div>
                <span className="font-mono text-xs text-muted-foreground">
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
                  <h3 className="text-sm font-medium text-foreground">
                    Cross-provider SKILL.md matrix
                  </h3>
                </div>
                <Badge
                  variant="outline"
                  className="bg-muted font-mono text-xs text-muted-foreground"
                >
                  /skills
                </Badge>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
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

          {/* Add new skill snapshot */}
          <div className="mt-6 overflow-hidden rounded-xl border border-border bg-card shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-3 font-mono text-xs text-muted-foreground sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
                  <span className="size-2.5 rounded-full bg-destructive/60" />
                  <span className="size-2.5 rounded-full bg-warning/60" />
                  <span className="size-2.5 rounded-full bg-success/60" />
                </span>
                <PlusCircle
                  aria-hidden="true"
                  className="ml-1 size-3.5 shrink-0 text-primary"
                />
                <span className="truncate text-foreground">
                  127.0.0.1:3737/skills → + Add skill
                </span>
              </div>
              <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs">
                Guided · Raw SKILL.md · Folder upload
              </span>
            </div>

            <div className="aspect-[16/10] bg-background">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/screenshots/add-skill.png"
                alt="Hextrail Skills Hub with the Add new skill drawer open on /skills, showing Guided form, Raw SKILL.md, and Upload local files tabs, Live Audit token and frontmatter check, and multi-provider target selection."
                width={1440}
                height={900}
                loading="lazy"
                decoding="async"
                className="block h-full w-full"
              />
            </div>

            <div className="flex flex-col gap-3 border-t border-border px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="space-y-1">
                <h3 className="text-base font-semibold tracking-tight text-foreground">
                  Where to add new skills
                </h3>
                <p className="max-w-[66ch] text-pretty text-sm leading-relaxed text-muted-foreground">
                  Open{" "}
                  <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    /skills
                  </code>{" "}
                  and click{" "}
                  <strong className="font-medium text-foreground">
                    + Add skill
                  </strong>{" "}
                  to create a skill with live frontmatter &amp; token auditing,
                  paste raw{" "}
                  <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    SKILL.md
                  </code>
                  , or upload a local skill folder across your providers — or run{" "}
                  <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    hextrail skills add &lt;source&gt;
                  </code>{" "}
                  in your terminal.
                </p>
              </div>
              <Button
                asChild
                variant="outline"
                size="sm"
                className="btn-step shrink-0 gap-1.5 rounded-full bg-background px-4 text-xs"
              >
                <Link href="/skills">
                  Open Skills Hub
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Three steps */}
      <section id="steps" className="scroll-mt-24 bg-card/40 sm:scroll-mt-28">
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
                <h3 className="mt-3 text-balance text-lg font-semibold tracking-tight text-foreground">
                  {step.title}
                </h3>
                <p className="mt-2 text-pretty text-base leading-relaxed text-muted-foreground">
                  {step.body}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Privacy */}
      <section id="privacy" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-5">
              <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                Your prompts stay yours.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-muted-foreground">
                Hextrail records the shape of an agent run, not the text inside
                it. Prompts, file contents, and tool arguments never reach the
                observability database, and credential patterns are stripped
                before write. agentd adds its own local policy gate, redaction
                on outbound events, local read-only stats aggregation (tokens,
                cache, cost, tools, errors — aggregates only), and a read-only
                status:read token for lock-screen summaries and today&apos;s
                compact widget stats.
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
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-success">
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
                            className="font-mono text-xs text-secondary-foreground"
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
                          <Badge className="bg-accent font-mono text-xs font-medium text-accent-foreground">
                            [redacted]
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 font-mono text-xs text-muted-foreground">
                  <span>~/.hextrail/hextrail.db</span>
                  <span>node:sqlite · WAL</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Agent sources */}
      <section id="agents" className="scroll-mt-24 bg-card/40 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Works with the agents you already run.
            </h2>
            <p className="max-w-xs text-pretty text-base leading-relaxed text-muted-foreground">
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
                    <h3 className="text-lg font-semibold text-foreground">
                      {agent.name}
                    </h3>
                    <p className="mt-1 text-pretty text-base text-muted-foreground">
                      {agent.detail}
                    </p>
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className="w-fit shrink-0 bg-card font-mono text-xs text-muted-foreground"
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
                    className="gap-1 px-2.5 py-1 text-xs font-medium text-secondary-foreground"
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
              <span className="mt-3 inline-flex rounded-full bg-primary px-2.5 py-1 font-mono text-xs text-primary-foreground">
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
      <section id="connect" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
            <div className="lg:col-span-4">
              <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                Connect any runtime in one file.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-muted-foreground">
                Start with{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  npx hextrail
                </code>
                , wrap a TypeScript agent with{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  @hextrail/sdk
                </code>
                , stream spans into the OTLP receiver, or supervise live runs
                with the local{" "}
                <code className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  agentd
                </code>{" "}
                daemon. Ingest is idempotent on (project, traceId).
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
                <li className="flex items-start gap-2.5">
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-success"
                  />
                  <span>
                    Local host-side policy gate, TLS + DPoP pairing, read-only
                    stats + phone monitor, and widget summary with today&apos;s
                    stats.
                  </span>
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
      <section id="deploy" className="scroll-mt-24 bg-card/40 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="max-w-2xl">
            <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
              Run solo on localhost, or self-host for a team.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-muted-foreground">
              Same MIT-licensed codebase, SQLite engine, and local agentd
              daemon. Start with zero authentication on your laptop, or lock
              the dashboard behind HEXTRAIL_PASSWORD in Docker. Read-only phone
              monitoring stays direct host-to-phone over Tailscale or LAN.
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
                  <h3 className="text-lg font-semibold tracking-tight text-foreground">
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
      <section id="faq" className="scroll-mt-24 sm:scroll-mt-28">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
            Questions before you boot it.
          </h2>

          <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
            {FAQS.map((item) => (
              <div key={item.q} className="border-t border-border pt-4">
                <h3 className="text-base font-medium text-foreground">
                  {item.q}
                </h3>
                <p className="mt-2 max-w-[62ch] text-pretty text-base leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Open source / contributors */}
      <section
        id="contributing"
        className="scroll-mt-24 bg-card/40 sm:scroll-mt-28"
      >
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24 md:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <Badge
                variant="outline"
                className="h-auto rounded-full bg-background px-3 py-1 font-mono text-xs font-medium text-muted-foreground"
              >
                Open source · MIT
              </Badge>
              <h2 className="mt-4 max-w-2xl text-balance text-3xl font-semibold tracking-[-0.03em] text-foreground sm:text-4xl">
                Built in the open. Bring your next run.
              </h2>
            </div>
            <p className="max-w-md text-pretty text-base leading-relaxed text-muted-foreground">
              Whether you work on the Next.js dashboard, the agentd daemon,
              protocol, policy, crypto, the read-only Expo monitor, or docs and
              screenshots — issues, fixes, and pull requests are welcome.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
            {CONTRIBUTOR_LINKS.map((link) => (
              <a
                key={link.title}
                href={link.href}
                target="_blank"
                rel="noreferrer"
                className="group flex flex-col justify-between rounded-xl border border-border bg-background p-5 shadow-sm transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div>
                  <div className="flex items-center gap-2.5">
                    <link.icon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-primary"
                    />
                    <h3 className="text-base font-semibold tracking-tight text-foreground">
                      {link.title}
                    </h3>
                  </div>
                  <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
                    {link.body}
                  </p>
                </div>
                <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                  {link.cta}
                  <ArrowRight
                    data-icon="inline-end"
                    aria-hidden="true"
                    className="size-4 transition-transform group-hover:translate-x-0.5"
                  />
                </span>
              </a>
            ))}
          </div>

          <p className="mt-6 text-pretty text-sm text-muted-foreground">
            Not sure where to start? Try a docs fix, add a test fixture, or
            check the{" "}
            <a
              href={GOOD_FIRST_ISSUES_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-sm font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              good first issues
            </a>{" "}
            label. Local-first, privacy-preserving contributions are always
            prioritized.
          </p>
        </div>
      </section>

      {/* Final CTA */}
      <section className="px-4 py-16 sm:py-24 md:px-6">
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-xl bg-primary px-6 py-14 shadow-sm sm:px-12 sm:py-20">
          <div className="relative max-w-2xl">
            <h2 className="text-balance text-3xl font-semibold tracking-[-0.03em] text-primary-foreground sm:text-4xl">
              Give Hextrail a run. It stays on your machine.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-primary-foreground/85">
              One command, one SQLite file, zero accounts. Inspect the first
              trace in under a minute, or clone the repo and help shape what
              comes next.
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Button
                asChild
                className="btn-step h-11 w-full gap-2 rounded-full bg-card px-6 text-sm text-foreground hover:bg-card/90 sm:w-auto"
              >
                <Link href="/overview">
                  Open Dashboard
                  <ArrowRight data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                className="h-11 w-full rounded-full border-primary-foreground/30 bg-transparent px-6 text-sm text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground sm:w-auto"
              >
                <a href={REPO_URL} target="_blank" rel="noreferrer">
                  <Star data-icon="inline-start" aria-hidden="true" />
                  View on GitHub
                </a>
              </Button>
            </div>

            <p className="mt-5 font-mono text-xs text-primary-foreground/75">
              $ npx hextrail · MIT licensed · PRs welcome
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
