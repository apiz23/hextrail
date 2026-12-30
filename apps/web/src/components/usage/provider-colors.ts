/**
 * Distinct chart colors per provider.
 *
 * The hue tokens live in globals.css, so a provider keeps one stable color in
 * every chart, in light and dark mode.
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

/** Normalized series key for a raw provider id; unknown providers share "other". */
export function providerKey(raw: string): string {
  const value = raw.trim().toLowerCase();
  return (
    PROVIDER_MATCHES.find((entry) =>
      entry.matches.some((match) => value.includes(match)),
    )?.key ?? "other"
  );
}

/** Stack and legend order for provider series. */
export const PROVIDER_KEYS = [...PROVIDER_MATCHES.map((entry) => entry.key), "other"];

/** Label for a key returned by `providerKey`. */
export function providerKeyLabel(key: string): string {
  return key === "other" ? "Other" : providerLabel(key);
}

/** Color for a raw provider id ("claude-code", "antigravity", ...). */
export function providerChartColor(raw: string): string {
  return `var(--chart-provider-${providerKey(raw)})`;
}

/** Color for an already-normalized series key ("claude", "codex", ...). */
export function providerSeriesColor(key: string): string {
  return KNOWN_COLOR_KEYS.has(key)
    ? `var(--chart-provider-${key})`
    : "var(--chart-provider-other)";
}
