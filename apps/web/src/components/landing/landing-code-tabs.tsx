"use client";

import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";

import { cn } from "@/lib/utils";

type SnippetKey = "cli" | "sdk" | "otlp";

interface CodeSnippet {
  id: SnippetKey;
  label: string;
  filename: string;
  note: string;
  code: string;
}

const SNIPPETS: readonly CodeSnippet[] = [
  {
    id: "cli",
    label: "npx hextrail",
    filename: "shell · CLI",
    note: "http://127.0.0.1:3737 · ~/.hextrail/hextrail.db",
    code: `# Boot the local flight recorder & sync coding agent sessions
npx hextrail

# Inspect token spend, cache hit rate, and recent traces in terminal
hextrail stats

# Pull new Claude Code, Codex, Antigravity & Gemini CLI sessions
hextrail sync

# Audit SKILL.md drift across local AI providers
hextrail skills`,
  },
  {
    id: "sdk",
    label: "@hextrail/sdk",
    filename: "src/agent.ts",
    note: "POST http://127.0.0.1:3737/api/v1/traces",
    code: `import { HextrailClient, traceAgent } from "@hextrail/sdk";

const hextrail = new HextrailClient({
  endpoint: "http://127.0.0.1:3737/api/v1/traces",
  apiKey: process.env.HEXTRAIL_API_KEY, // optional in local zero-auth mode
});

await traceAgent(hextrail, "agent.run", async (ctx) => {
  const reply = await ctx.span("llm.claude-sonnet-4", "llm", () => askModel(), {
    extractAttributes: (r) => ({
      model: r.model,
      inputTokens: r.usage.input,
      outputTokens: r.usage.output,
      cacheReadTokens: r.usage.cacheRead,
    }),
  });

  return ctx.span("tool.run_tests", "tool", () => runTests(reply));
});`,
  },
  {
    id: "otlp",
    label: "OTLP/HTTP JSON",
    filename: "shell · OTLP/HTTP JSON",
    note: "POST http://127.0.0.1:3737/api/v1/otlp/v1/traces",
    code: `# Stream OpenTelemetry JSON spans straight into local SQLite
export CLAUDE_CODE_ENABLE_TELEMETRY="1"
export OTEL_TRACES_EXPORTER="otlp"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"
export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:3737/api/v1/otlp"

# Works with Claude Code, Codex, Python, Go, and Rust OTLP exporters
claude`,
  },
];

export function CopyCommandButton({
  command = "npx hextrail",
}: {
  command?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`Copy command ${command}`}
      className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {copied ? (
        <>
          <Check aria-hidden="true" className="size-4 text-success" />
          Copied
        </>
      ) : (
        <>
          <Copy aria-hidden="true" className="size-4 text-muted-foreground" />
          Copy
        </>
      )}
    </button>
  );
}

export function LandingCodeTabs() {
  const [activeTab, setActiveTab] = useState<SnippetKey>("cli");
  const [copiedId, setCopiedId] = useState<SnippetKey | null>(null);

  const current =
    SNIPPETS.find((snippet) => snippet.id === activeTab) ?? SNIPPETS[0];

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopiedId(current.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === current.id ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-2.5 sm:px-4">
        <div
          role="tablist"
          aria-label="Hextrail integration methods"
          className="flex max-w-full items-center gap-1 overflow-x-auto"
        >
          {SNIPPETS.map((snippet) => {
            const selected = snippet.id === activeTab;
            return (
              <button
                key={snippet.id}
                id={`tab-${snippet.id}`}
                role="tab"
                type="button"
                aria-selected={selected}
                aria-controls={`panel-${snippet.id}`}
                onClick={() => setActiveTab(snippet.id)}
                className={cn(
                  "inline-flex h-9 shrink-0 items-center rounded-full px-3.5 font-mono text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
                )}
              >
                {snippet.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copiedId === current.id ? (
            <>
              <Check aria-hidden="true" className="size-3.5 text-success" />
              Copied
            </>
          ) : (
            <>
              <Copy
                aria-hidden="true"
                className="size-3.5 text-muted-foreground"
              />
              Copy
            </>
          )}
        </button>
      </div>

      <div
        id={`panel-${current.id}`}
        role="tabpanel"
        aria-labelledby={`tab-${current.id}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[oklch(0.2_0_0)] px-4 py-2 font-mono text-[11px] text-[oklch(0.72_0_0)]">
          <span className="inline-flex items-center gap-1.5 text-[oklch(0.97_0_0)]">
            <Terminal
              aria-hidden="true"
              className="size-3.5 text-[oklch(0.78_0_0)]"
            />
            {current.filename}
          </span>
          <span className="truncate">{current.note}</span>
        </div>

        <pre className="overflow-x-auto bg-[oklch(0.19_0_0)] p-4 font-mono text-xs leading-relaxed text-[oklch(0.95_0_0)] sm:p-5">
          <code>{current.code}</code>
        </pre>
      </div>
    </div>
  );
}
