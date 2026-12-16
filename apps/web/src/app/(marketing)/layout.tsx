"use client";

import Link from "next/link";
import { ArrowRight, Hexagon } from "lucide-react";

import { ThemeSwitcher } from "@/components/theme-switcher";
import { Button } from "@/components/ui/button";

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#agents", label: "Agents" },
  { href: "#connect", label: "Connect" },
  { href: "#faq", label: "FAQ" },
] as const;

const FOOTER_LINKS = [
  { href: "/overview", label: "Open Dashboard" },
  { href: "/traces", label: "Traces" },
  { href: "/skills", label: "Skills" },
  { href: "/settings", label: "Settings" },
] as const;

function MarketingHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-2.5 rounded-lg text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground shadow-sm"
          >
            <Hexagon className="size-4" />
          </span>
          <span className="tracking-tight">hextrail</span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 md:flex"
        >
          {NAV_LINKS.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1.5">
          <ThemeSwitcher className="size-9 rounded-lg" />
          <Button asChild size="sm" className="h-9 rounded-lg px-3.5 text-sm">
            <Link href="/overview">
              Open Dashboard
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          </Button>
        </div>
      </div>

      <nav
        aria-label="Sections"
        className="flex items-center gap-1 overflow-x-auto border-t border-border/60 px-4 py-1.5 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden"
      >
        {NAV_LINKS.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.label}
          </a>
        ))}
      </nav>
    </header>
  );
}

/**
 * Pure public layout for marketing routes (`/`; `/landing` redirects here).
 *
 * Decoupled from `@/lib/auth/*`, `AppShell`, and database queries so marketing
 * pages render immediately with zero session overhead.
 */
export default function MarketingLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:border focus:border-border focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to content
      </a>

      <MarketingHeader />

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
            <span aria-hidden="true" className="text-muted-foreground/50">
              /
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              MIT License
            </span>
            <span aria-hidden="true" className="text-muted-foreground/50">
              /
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              100% Local · Zero Outbound Telemetry
            </span>
            <span aria-hidden="true" className="text-muted-foreground/50">
              /
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              Sample figures shown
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
                className="rounded-lg px-3 py-1.5 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
