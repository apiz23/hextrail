import Link from "next/link";
import { Hexagon } from "lucide-react";

/**
 * Pure public layout for marketing routes (`/landing`).
 *
 * Intentionally synchronous and decoupled from `@/lib/auth/*`, `AppShell`, and
 * database queries so marketing pages render immediately with zero session
 * overhead or hydration mismatch.
 */
export default function MarketingLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-40 border-b border-border/80 bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
          <Link
            href="/landing"
            className="group inline-flex items-center gap-2.5 text-base font-semibold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground transition-transform duration-200 group-hover:-translate-y-0.5"
            >
              <Hexagon className="size-4" />
            </span>
            <span>hextrail</span>
          </Link>

          <nav
            aria-label="Primary"
            className="hidden items-center gap-6 text-sm text-muted-foreground md:flex"
          >
            <a
              href="#workflow"
              className="py-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Workflow
            </a>
            <a
              href="#connect"
              className="py-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              SDK &amp; OTLP
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3">
            <Link
              href="/login"
              className="inline-flex h-9 items-center justify-center rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary/90 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Start locally
            </Link>
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1">
        {children}
      </main>

      <footer className="border-t border-border/80 bg-background">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:flex-row sm:items-center sm:justify-between md:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-2 font-medium text-foreground">
              <span
                aria-hidden="true"
                className="grid size-5 place-items-center rounded bg-primary text-primary-foreground"
              >
                <Hexagon className="size-3" />
              </span>
              hextrail
            </span>
            <span aria-hidden="true" className="text-border">
              /
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              MIT License · Local-first SQLite
            </span>
          </div>

          <nav
            aria-label="Footer"
            className="flex flex-wrap items-center gap-5 text-sm text-muted-foreground"
          >
            <Link
              href="/signup"
              className="py-1 underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Start locally
            </Link>
            <Link
              href="/login"
              className="py-1 underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
