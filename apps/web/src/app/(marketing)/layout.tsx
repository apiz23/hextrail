"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Bot,
  CircleHelp,
  Hexagon,
  LayoutDashboard,
  Moon,
  Smartphone,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const DASHBOARD_MODE_KEY = "hextrail:theme-mode";
const LANDING_MODE_KEY = "hextrail-theme-mode";

const NAV_LINKS = [
  { href: "#features", label: "Features", icon: Sparkles },
  { href: "#monitor", label: "Agent Monitor", icon: Smartphone },
  { href: "#agents", label: "Agents", icon: Bot },
  { href: "#connect", label: "Connect", icon: Terminal },
  { href: "#faq", label: "FAQ", icon: CircleHelp },
] as const;

const FOOTER_LINKS = [
  { href: "/overview", label: "Open Dashboard" },
  { href: "/traces", label: "Traces" },
  { href: "/skills", label: "Skills" },
  { href: "/settings", label: "Settings" },
] as const;

const FOOTER_EXTERNAL_LINKS = [
  { href: "https://github.com/apiz23/hextrail", label: "GitHub" },
  {
    href: "https://github.com/apiz23/hextrail/blob/main/CONTRIBUTING.md",
    label: "Contributing",
  },
] as const;

function applyThemeMode(mode: "dark" | "light") {
  document.documentElement.classList.toggle("dark", mode === "dark");
}

function DockDivider() {
  return (
    <div
      aria-hidden="true"
      className="mx-0.5 h-8 w-px shrink-0 bg-border md:mx-0 md:my-1 md:h-px md:w-8"
    />
  );
}

function MarketingDock({
  mode,
  onToggleMode,
}: {
  mode: "dark" | "light";
  onToggleMode: () => void;
}) {
  return (
    <aside
      aria-label="Primary"
      className="fixed inset-x-0 bottom-3 z-40 flex justify-center px-2 md:inset-x-auto md:bottom-auto md:left-5 md:top-1/2 md:-translate-y-1/2 md:px-0"
    >
      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-border/70 bg-background/80 p-1.5 shadow-xl backdrop-blur-xl [scrollbar-width:none] md:flex-col md:gap-1 md:overflow-visible md:p-2 [&::-webkit-scrollbar]:hidden">
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href="/"
              aria-label="Hextrail home"
              className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11"
            >
              <Hexagon aria-hidden="true" className="size-5" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="hidden md:block">
            Hextrail
          </TooltipContent>
        </Tooltip>

        <DockDivider />

        <nav
          aria-label="Sections"
          className="flex shrink-0 items-center gap-1 md:flex-col"
        >
          {NAV_LINKS.map((item) => {
            const Icon = item.icon;
            return (
              <Tooltip key={item.href}>
                <TooltipTrigger asChild>
                  <a
                    href={item.href}
                    aria-label={item.label}
                    className="grid size-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition-transform hover:scale-110 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11"
                  >
                    <Icon aria-hidden="true" className="size-5" />
                  </a>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  sideOffset={10}
                  className="hidden md:block"
                >
                  {item.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>

        <DockDivider />

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onToggleMode}
              aria-label={
                mode === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              className="grid size-10 shrink-0 place-items-center rounded-xl text-muted-foreground transition-transform hover:scale-110 hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11"
            >
              {mode === "dark" ? (
                <Sun aria-hidden="true" className="size-4" />
              ) : (
                <Moon aria-hidden="true" className="size-4" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="hidden md:block">
            {mode === "dark" ? "Light mode" : "Dark mode"}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href="/overview"
              aria-label="Open Dashboard"
              className={cn(
                "grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground transition-transform",
                "hover:scale-110 hover:bg-accent/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-11",
              )}
            >
              <LayoutDashboard aria-hidden="true" className="size-5" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="hidden md:block">
            Open Dashboard
          </TooltipContent>
        </Tooltip>
      </div>
    </aside>
  );
}

/**
 * Pure public layout for marketing routes (`/`; `/landing` redirects here).
 *
 * Decoupled from `@/lib/auth/*`, `AppShell`, and database queries so marketing
 * pages render immediately with zero session overhead. Navigation now lives in
 * a floating dock; the page keeps the same neutral theme tokens.
 */
export default function MarketingLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const [mode, setMode] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const saved =
      localStorage.getItem(LANDING_MODE_KEY) ??
      localStorage.getItem(DASHBOARD_MODE_KEY);
    const initialMode: "dark" | "light" =
      saved === "light" || saved === "dark" ? saved : "light";
    setMode(initialMode);
    applyThemeMode(initialMode);
  }, []);

  function toggleMode() {
    const nextMode: "dark" | "light" = mode === "dark" ? "light" : "dark";
    setMode(nextMode);
    localStorage.setItem(LANDING_MODE_KEY, nextMode);
    localStorage.setItem(DASHBOARD_MODE_KEY, nextMode);
    applyThemeMode(nextMode);
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-h-screen flex-col bg-background pb-24 text-foreground md:pb-0 md:pl-24">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:border focus:border-border focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Skip to content
        </a>

        <MarketingDock mode={mode} onToggleMode={toggleMode} />

        <main id="main-content" className="flex-1">
          {children}
        </main>

        <footer className="border-t border-border bg-card/40">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between md:px-6">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-2 font-medium text-foreground">
                <span
                  aria-hidden="true"
                  className="grid size-6 place-items-center rounded-sm bg-primary text-primary-foreground"
                >
                  <Hexagon className="size-3.5" />
                </span>
                hextrail
              </span>
              <span aria-hidden="true" className="text-border">
                /
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                MIT License
              </span>
              <span aria-hidden="true" className="text-border">
                /
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                100% Local · Zero Outbound Telemetry
              </span>
              <span aria-hidden="true" className="text-border">
                /
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                Demo data in screenshots
              </span>
            </div>

            <nav
              aria-label="Footer"
              className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm text-muted-foreground"
            >
              {FOOTER_LINKS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="inline-flex min-h-11 items-center rounded-full px-3 py-1.5 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
                >
                  {item.label}
                </Link>
              ))}
              {FOOTER_EXTERNAL_LINKS.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center rounded-full px-3 py-1.5 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
                >
                  {item.label}
                </a>
              ))}
            </nav>
          </div>
        </footer>
      </div>
    </TooltipProvider>
  );
}
