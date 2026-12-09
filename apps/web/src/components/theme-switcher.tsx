"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";

const MODE_KEY = "hextrail-theme-mode";

function applyMode(mode: "dark" | "light") {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.removeAttribute("data-theme");
}

export function ThemeSwitcher() {
  const [mode, setMode] = useState<"dark" | "light">("dark");

  useEffect(() => {
    let savedMode: "dark" | "light" = "dark";
    try {
      const stored = localStorage.getItem(MODE_KEY);
      savedMode = stored === "light" ? "light" : "dark";
    } catch {
      savedMode = document.documentElement.classList.contains("dark")
        ? "dark"
        : "light";
    }
    setMode(savedMode);
    applyMode(savedMode);
  }, []);

  function toggleMode() {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    applyMode(next);
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-10 rounded-lg text-muted-foreground hover:text-foreground sm:size-8"
      onClick={toggleMode}
      aria-label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
    >
      {mode === "dark" ? (
        <Sun aria-hidden="true" className="size-4" />
      ) : (
        <Moon aria-hidden="true" className="size-4" />
      )}
    </Button>
  );
}
