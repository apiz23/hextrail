"use client";

import { useEffect, useState } from "react";
import { Moon, Palette, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const THEME_PRESETS = [
  { id: "amber", label: "Signal Amber", dot: "#f59e0b" },
  { id: "supabase", label: "Supabase Emerald", dot: "#3ecf8e" },
  { id: "claude", label: "Claude Warm", dot: "#d97757" },
  { id: "catppuccin", label: "Catppuccin Mocha", dot: "#cba6f7" },
  { id: "amethyst", label: "Amethyst Haze", dot: "#a855f7" },
  { id: "vercel", label: "Vercel Minimal", dot: "#e5e5e5" },
] as const;

export type ThemePresetId = (typeof THEME_PRESETS)[number]["id"];

const PRESET_KEY = "hextrail:theme-preset";
const MODE_KEY = "hextrail:theme-mode";

function applyTheme(preset: ThemePresetId, mode: "dark" | "light") {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  if (preset === "amber") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", preset);
  }
}

export function ThemeSwitcher() {
  const [preset, setPreset] = useState<ThemePresetId>("amber");
  const [mode, setMode] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const savedPreset =
      (localStorage.getItem(PRESET_KEY) as ThemePresetId | null) ?? "amber";
    const savedMode =
      (localStorage.getItem(MODE_KEY) as "dark" | "light" | null) ?? "dark";
    setPreset(savedPreset);
    setMode(savedMode);
    applyTheme(savedPreset, savedMode);
  }, []);

  function selectPreset(next: ThemePresetId) {
    setPreset(next);
    localStorage.setItem(PRESET_KEY, next);
    applyTheme(next, mode);
  }

  function toggleMode() {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    localStorage.setItem(MODE_KEY, next);
    applyTheme(preset, next);
  }

  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:text-foreground"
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

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground hover:text-foreground"
            aria-label="Choose theme preset"
            title="Choose theme preset"
          >
            <Palette aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuLabel className="text-xs">Theme preset</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {THEME_PRESETS.map((item) => (
            <DropdownMenuItem
              key={item.id}
              onSelect={() => selectPreset(item.id)}
              className="flex items-center justify-between text-xs"
            >
              <span className="flex items-center gap-2">
                <span
                  className="inline-block size-2.5 rounded-full border border-border"
                  style={{ backgroundColor: item.dot }}
                />
                {item.label}
              </span>
              {preset === item.id ? (
                <span className="text-[10px] font-medium text-primary">Active</span>
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
