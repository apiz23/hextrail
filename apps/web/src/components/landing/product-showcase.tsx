"use client";

import { Tabs as TabsPrimitive } from "radix-ui";
import {
  Activity,
  BarChart3,
  GitCompareArrows,
  PlusCircle,
  Route,
  Smartphone,
  Terminal,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

interface ShowcaseScreen {
  id: string;
  label: string;
  icon: LucideIcon;
  url: string;
  badge: string;
  image: string;
  alt: string;
  title: string;
  description: string;
}

const SCREENS: readonly ShowcaseScreen[] = [
  {
    id: "overview",
    label: "Overview",
    icon: Activity,
    url: "127.0.0.1:3737/overview",
    badge: "Last 7 days",
    image: "/screenshots/overview.png",
    alt: "Hextrail dashboard overview showing trace activity, token and cache totals, estimated cost, status breakdown, and a daily budget guardrail.",
    title: "Spend, cache, and health on one screen.",
    description:
      "Token and cache totals, estimated USD cost, error rate, p95 latency, status breakdown, and a local daily budget guardrail — all computed from rows in your SQLite file.",
  },
  {
    id: "traces",
    label: "Trace waterfall",
    icon: Route,
    url: "127.0.0.1:3737/traces?trace=…",
    badge: "6 spans · 84.2s",
    image: "/screenshots/traces.png",
    alt: "Trace detail drawer in Hextrail showing a span waterfall for a fix-auth-middleware run with an expanded LLM span listing model, token, cache, and cost attributes.",
    title: "Open a trace and every span lines up.",
    description:
      "Inspect nested agent, LLM, tool, and retriever spans with timing bars, model usage, cache reads, estimated cost, error payloads, exports, and side-by-side diffs.",
  },
  {
    id: "skills",
    label: "Skills Hub",
    icon: GitCompareArrows,
    url: "127.0.0.1:3737/skills",
    badge: "8 skills · 1 drift",
    image: "/screenshots/skills.png",
    alt: "Hextrail Skills Hub showing detected local providers, skills per provider chart, drift counts, and bulk sync controls.",
    title: "One SKILL.md inventory across providers.",
    description:
      "Scan Claude Code, Codex, Antigravity, Shared Agents, Cursor, OpenCode, and the current repo. Spot content drift and missing placements, compare diffs, and sync non-destructively.",
  },
  {
    id: "add-skill",
    label: "Add skill",
    icon: PlusCircle,
    url: "127.0.0.1:3737/skills → + Add skill",
    badge: "Guided · Raw · Upload",
    image: "/screenshots/add-skill.png",
    alt: "Hextrail Skills Hub with the Add new skill drawer open, showing Guided form, Raw SKILL.md, and Upload local files tabs, Live Audit token and frontmatter checks, and multi-provider installation checkboxes.",
    title: "Create or upload a skill once. Install everywhere.",
    description:
      "Open Skills Hub (/skills) and click Add skill to author a SKILL.md with guided frontmatter, paste raw markdown, or upload a local skill folder with companion scripts — then install atomically to Shared (~/.agents), Claude Code, Codex, Antigravity, Cursor, or OpenCode. Or use hextrail skills add from your terminal.",
  },
  {
    id: "monitor",
    label: "Agent monitor",
    icon: Smartphone,
    url: "agentd · TLS 1.3 + DPoP · read-only",
    badge: "Read-only phone · widget stats preview",
    image: "/screenshots/agent-widget.png",
    alt: "Hextrail agent monitor preview: read-only phone thread list with a Tailscale/LAN connection pill, READ-ONLY banner, and no remote controls; home-screen widget previews showing 2 running and 1 needs approval plus today's stats ($0.42 spend, 1.8M tokens, 68% cache) from the read-only status:read summary; and local-only transport details — no approve/reject controls, prompt input, or interrupt button.",
    title: "Local daemon on the host. Read-only monitor in your pocket.",
    description:
      "agentd supervises coding agent threads behind a host-side allow/ask/deny policy gate, aggregates local read-only stats, and streams live status and diffs to one paired phone over Tailscale or opt-in LAN. The phone monitor is read-only — no prompts, approvals, interrupts, or remote command execution. Widget layouts show today's compact stats aggregates from agentd's status:read /api/summary; code + tests are done, while native widget/Live Activities builds remain pending.",
  },
  {
    id: "mobile-stats",
    label: "Mobile stats",
    icon: BarChart3,
    url: "mobile · Stats home · GET /api/stats?days=1",
    badge: "Today / 7d / 30d · read-only",
    image: "/screenshots/mobile-stats.png",
    alt: "Hextrail mobile Stats home preview: ocgt-mbp host with Tailscale pill, read-only monitor label, Today/7d/30d window toggle, estimated spend $0.42, 1.8M tokens, 68% cache, 14 turns, token breakdown, provider bars, model rows, daily token mini chart, top tools, and Stats/Threads/Settings navigation — no remote command controls.",
    title: "Token spend, cache, and tools on your phone.",
    description:
      "After pairing, the unlocked phone opens on Stats: Today / 7d / 30d cards for estimated USD spend, tokens, cache hit rate, turns, and live status counts, plus a token breakdown, provider bars, model rows, daily mini chart, top tools, and unpriced-model note. GET /api/stats requires the full-scope device bearer + P-256 DPoP and aggregates locally from agentd's SQLite WAL — aggregates only, never prompts, code, paths, or commands.",
  },
];

export function ProductShowcase() {
  return (
    <TabsPrimitive.Root
      defaultValue="overview"
      className="flex flex-col gap-1"
    >
      <TabsPrimitive.List
        aria-label="Product screenshots"
        className="flex w-full flex-wrap items-center gap-1.5 rounded-2xl border border-border bg-card p-1.5 shadow-sm lg:inline-flex lg:w-fit lg:max-w-full lg:flex-nowrap lg:gap-1 lg:rounded-full lg:p-1"
      >
        {SCREENS.map((screen) => {
          const Icon = screen.icon;
          return (
            <TabsPrimitive.Trigger
              key={screen.id}
              id={`showcase-tab-${screen.id}`}
              aria-controls={`showcase-panel-${screen.id}`}
              value={screen.id}
              className={cn(
                "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full px-3.5 font-mono text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs sm:min-h-0 sm:h-9",
              )}
            >
              <Icon aria-hidden="true" className="size-3.5" />
              {screen.label}
            </TabsPrimitive.Trigger>
          );
        })}
      </TabsPrimitive.List>

      {SCREENS.map((screen, index) => (
        <TabsPrimitive.Content
          key={screen.id}
          id={`showcase-panel-${screen.id}`}
          aria-labelledby={`showcase-tab-${screen.id}`}
          value={screen.id}
          className="mt-5 overflow-hidden rounded-xl border border-border bg-card shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-3 font-mono text-xs text-muted-foreground sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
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
              <span className="truncate text-foreground">{screen.url}</span>
            </div>
            <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs text-muted-foreground">
              {screen.badge}
            </span>
          </div>

          <div className="aspect-[16/10] bg-background">
            {/* Screenshots are static PNG captures from the local app and demo agent monitor. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={screen.image}
              alt={screen.alt}
              width={1440}
              height={900}
              loading={index === 0 ? "eager" : "lazy"}
              decoding="async"
              className="block h-full w-full"
            />
          </div>

          <div className="border-t border-border px-4 py-4 sm:px-5">
            <h3 className="text-base font-semibold tracking-tight text-foreground sm:text-lg">
              {screen.title}
            </h3>
            <p className="mt-1.5 max-w-[68ch] text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
              {screen.description}
            </p>
          </div>
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}
