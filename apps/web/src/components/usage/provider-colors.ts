/**
 * Distinct chart colors per provider.
 *
 * The shared --chart-1..5 ramp is monochrome blue, which makes multi-provider
 * series hard to tell apart. Brand-ish hue tokens live in globals.css so charts
 * can use one stable color per provider in light and dark mode.
 */

const PROVIDER_MATCHES: readonly {
  key: string;
  label: string;
  matches: readonly string[];
}[] = [
  { key: "claude", label: "Claude", matches: ["claude"] },
  { key: "codex", label: "Codex", matches: ["codex", "openai"] },
  { key: "antigravity", label: "Antigravity", matches: ["antigravity", "agy"] },
  { key: "gemini", label: "Gemini", matches: ["gemini"] },
  { key: "opencode", label: "OpenCode", matches: ["opencode"] },
  { key: "cursor", label: "Cursor", matches: ["cursor"] },
];

const KNOWN_COLOR_KEYS = new Set(PROVIDER_MATCHES.map((entry) => entry.key));

/** Canonical display label for a raw provider id ("claude-code", "opencode", ...). */
export function providerLabel(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value === "sdk" || value === "otlp" || value === "custom") {
    return "SDK / OTLP";
  }
  for (const entry of PROVIDER_MATCHES) {
    if (entry.matches.some((match) => value.includes(match))) {
      return entry.label;
    }
  }
  return raw;
}

/** Color for a raw provider id ("claude-code", "antigravity", ...). */
export function providerChartColor(raw: string): string {
  const value = raw.trim().toLowerCase();
  for (const entry of PROVIDER_MATCHES) {
    if (entry.matches.some((match) => value.includes(match))) {
      return `var(--chart-provider-${entry.key})`;
    }
  }
  return "var(--chart-provider-other)";
}

/** Color for an already-normalized series key ("claude", "codex", ...). */
export function providerSeriesColor(key: string): string {
  return KNOWN_COLOR_KEYS.has(key)
    ? `var(--chart-provider-${key})`
    : "var(--chart-provider-other)";
}
