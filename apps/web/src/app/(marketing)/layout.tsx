"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Hexagon, Menu, Moon, Sun, X } from "lucide-react";

const DASHBOARD_MODE_KEY = "hextrail:theme-mode";
const LANDING_MODE_KEY = "hextrail-theme-mode";

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#agents", label: "Agents" },
  { href: "#connect", label: "Connect" },
  { href: "#faq", label: "FAQ" },
] as const;

const FOOTER_LINKS = [
  { href: "/", label: "Open Dashboard" },
  { href: "/traces", label: "Traces" },
  { href: "/skills", label: "Skills" },
  { href: "/settings", label: "Settings" },
] as const;

function applyThemeMode(mode: "dark" | "light") {
  document.documentElement.classList.toggle("dark", mode === "dark");
}

/**
 * Pure public layout for marketing routes (`/landing`).
 *
 * Decoupled from `@/lib/auth/*`, `AppShell`, and database queries so marketing
 * pages render immediately with zero session overhead. The page uses the same
 * neutral theme tokens as the dashboard; only the light-first default differs.
 */
export default function MarketingLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const [mode, setMode] = useState<"dark" | "light">("dark");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const saved =
      localStorage.getItem(LANDING_MODE_KEY) ??
      localStorage.getItem(DASHBOARD_MODE_KEY);
    const initialMode: "dark" | "light" =
      saved === "light" || saved === "dark" ? saved : "light";
    setMode(initialMode);
    applyThemeMode(initialMode);
  }, []);

  useEffect(() => {
    function onScroll() {
      setScrolled(window.scrollY > 8);
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  function toggleMode() {
    const nextMode: "dark" | "light" = mode === "dark" ? "light" : "dark";
    setMode(nextMode);
    localStorage.setItem(LANDING_MODE_KEY, nextMode);
    localStorage.setItem(DASHBOARD_MODE_KEY, nextMode);
    applyThemeMode(nextMode);
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:border focus:border-border focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to content
      </a>

      <header
        className={`fixed inset-x-0 top-0 z-40 transition-colors duration-200 ${
          scrolled || mobileMenuOpen ? "bg-background" : "bg-transparent"
        }`}
      >
        <div className="mx-auto flex h-[68px] max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
          <Link
            href="/landing"
            className="group inline-flex shrink-0 items-center gap-2.5 rounded-full text-base font-semibold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className="grid size-9 place-items-center rounded-md bg-primary text-primary-foreground shadow-sm"
            >
              <Hexagon className="size-4" />
            </span>
            <span className="text-[17px]">hextrail</span>
          </Link>

          <nav
            aria-label="Primary"
            className="hidden items-center gap-7 text-sm text-muted-foreground md:flex"
          >
            {NAV_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="relative py-1 text-foreground/70 transition-colors after:absolute after:-bottom-0.5 after:left-0 after:h-px after:w-0 after:bg-foreground after:transition-all after:duration-200 hover:text-foreground hover:after:w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMode}
              aria-label={
                mode === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
              title={
                mode === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
              className="inline-flex size-9 items-center justify-center rounded-full border border-border bg-card text-muted-foreground btn-step hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {mode === "dark" ? (
                <Sun aria-hidden="true" className="size-4" />
              ) : (
                <Moon aria-hidden="true" className="size-4" />
              )}
            </button>

            <Link
              href="/"
              className="hidden h-10 items-center justify-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground shadow-sm btn-step hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
            >
              Open Dashboard
            </Link>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-marketing-nav"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              className="inline-flex size-10 items-center justify-center rounded-full border border-border bg-card text-foreground btn-step hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
            >
              {mobileMenuOpen ? (
                <X aria-hidden="true" className="size-4" />
              ) : (
                <Menu aria-hidden="true" className="size-4" />
              )}
            </button>
          </div>
        </div>

        {mobileMenuOpen ? (
          <nav
            id="mobile-marketing-nav"
            aria-label="Mobile navigation"
            className="border-t border-border bg-background px-4 py-3 md:hidden"
          >
            <div className="flex flex-col gap-1">
              {NAV_LINKS.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-full px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {item.label}
                </a>
              ))}
              <Link
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                className="mt-2 inline-flex h-11 items-center justify-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Open Dashboard
              </Link>
            </div>
          </nav>
        ) : null}
      </header>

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
                className="rounded-full px-3 py-1.5 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
