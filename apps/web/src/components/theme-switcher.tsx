"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MODE_KEY = "hextrail-theme-mode";

function readInitialDomMode(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function applyMode(mode: "dark" | "light") {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.removeAttribute("data-theme");
}

export function ThemeSwitcher({
  className,
  showLabel = false,
}: {
  className?: string;
  showLabel?: boolean;
}) {
  const [mode, setMode] = useState<"dark" | "light">("dark");

  useEffect(() => {
    let savedMode = readInitialDomMode();
    try {
      const stored = localStorage.getItem(MODE_KEY);
      if (stored === "light" || stored === "dark") {
        savedMode = stored;
      }
    } catch {
      // Fall back to current DOM class when storage is unavailable.
    }
    setMode(savedMode);
    applyMode(savedMode);
  }, []);

  function toggleMode() {
    const current = readInitialDomMode();
    const next = current === "dark" ? "light" : "dark";
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    applyMode(next);
  }

  const label = mode === "dark" ? "Switch to light mode" : "Switch to dark mode";

  return (
    <Button
      type="button"
      variant="ghost"
      size={showLabel ? "default" : "icon"}
      className={cn(
        showLabel
          ? "h-10 w-full justify-start gap-2.5 rounded-lg px-3 text-sm text-muted-foreground hover:text-foreground"
          : "size-11 shrink-0 rounded-xl text-muted-foreground transition-colors hover:text-foreground motion-reduce:transition-none",
        className,
      )}
      onClick={toggleMode}
      aria-label={label}
      title={label}
    >
      <Sun aria-hidden="true" className="hidden size-4 shrink-0 dark:block" />
      <Moon aria-hidden="true" className="block size-4 shrink-0 dark:hidden" />
      {showLabel ? (
        <>
          <span className="hidden dark:inline">Light mode</span>
          <span className="inline dark:hidden">Dark mode</span>
        </>
      ) : null}
    </Button>
  );
}
