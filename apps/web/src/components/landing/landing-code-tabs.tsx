"use client";

import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";

import { cn } from "@/lib/utils";

type SnippetKey = "sdk" | "claude" | "sync";

interface CodeSnippet {
  id: SnippetKey;
  label: string;
  filename: string;
  note: string;
  code: string;
}

const SNIPPETS: readonly CodeSnippet[] = [
  {
    id: "sdk",
    label: "TypeScript SDK",
    filename: "src/agent.ts",
    note: "POST http://localhost:3000/api/v1/traces",
    code: `import { HextrailClient, LOCAL_ENDPOINT, traceAgent } from "@hextrail/sdk";

const hextrail = new HextrailClient({
  apiKey: process.env.HEXTRAIL_API_KEY!,
  endpoint: LOCAL_ENDPOINT, // http://localhost:3000/api/v1/traces
});

await traceAgent(hextrail, "agent.handle_ticket", async (ctx) => {
  const docs = await ctx.span("retriever.knowledge_base", "retriever", () =>
    searchDocs(ticket.query),
  );

  const reply = await ctx.span("llm.gpt-4o-mini", "llm", () => draftReply(docs), {
    extractAttributes: (r) => ({
      model: r.model,
      inputTokens: r.usage.input,
      outputTokens: r.usage.output,
      skill: "support-triage",
    }),
  });

  return ctx.span("tool.post_reply", "tool", () => postReply(ticket.id, reply));
});`,
  },
  {
    id: "claude",
    label: "Claude Code OTLP",
    filename: "shell · OTLP/HTTP JSON",
    note: "POST http://localhost:3000/api/v1/otlp/v1/traces",
    code: `# Stream Claude Code OpenTelemetry spans directly into local Hextrail
export CLAUDE_CODE_ENABLE_TELEMETRY="1"
export OTEL_TRACES_EXPORTER="otlp"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"
export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:3000/api/v1/otlp"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer hx_live_YOUR_KEY"

# Works with any OTLP/HTTP JSON client (Claude Code, Python, Go, Rust, Codex)
claude`,
  },
  {
    id: "sync",
    label: "Local Sync",
    filename: "POST /api/sync/local",
    note: "Structural telemetry only — raw prompts stay on disk",
    code: `# Import recent sessions from local coding agents into SQLite
# Scans structural metadata (timestamps, models, token counts, tool names):
#   ~/.claude/projects/**/*.jsonl
#   ~/.codex/sessions/**/*.jsonl
#   ~/.t3/userdata/providers/antigravity/**/transcript.jsonl

curl -X POST http://localhost:3000/api/sync/local \\
  -H "Content-Type: application/json" \\
  -b cookies.txt

# Idempotent — re-running only imports new sessions.`,
  },
];

export function LandingCodeTabs() {
  const [activeTab, setActiveTab] = useState<SnippetKey>("sdk");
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
    <div className="overflow-hidden rounded-xl border border-border/80 bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 bg-muted/35 px-3 py-2.5 sm:px-4">
        <div
          role="tablist"
          aria-label="Hextrail integration methods"
          className="flex flex-wrap items-center gap-1"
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
                  "inline-flex h-9 items-center rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "bg-background text-foreground shadow-xs ring-1 ring-border/80"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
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
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border/80 bg-background px-3 text-xs font-medium text-foreground transition-all duration-200 hover:-translate-y-0.5 hover:bg-muted/70 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copiedId === current.id ? (
            <>
              <Check aria-hidden="true" className="size-3.5 text-success" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="size-3.5 text-muted-foreground" />
              Copy snippet
            </>
          )}
        </button>
      </div>

      <div
        id={`panel-${current.id}`}
        role="tabpanel"
        aria-labelledby={`tab-${current.id}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/40 px-4 py-2 font-mono text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <Terminal aria-hidden="true" className="size-3.5 text-primary" />
            {current.filename}
          </span>
          <span>{current.note}</span>
        </div>

        <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-foreground sm:p-5">
          <code>{current.code}</code>
        </pre>
      </div>
    </div>
  );
}
