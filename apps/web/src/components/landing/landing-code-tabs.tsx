"use client";

import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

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
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("copied");
      window.setTimeout(() => setStatus("idle"), 1800);
    } catch {
      setStatus("error");
      window.setTimeout(() => setStatus("idle"), 2400);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      onClick={handleCopy}
      aria-label={`Copy command ${command}`}
      className="btn-step h-11 gap-2 rounded-full bg-card px-4 text-sm"
    >
      {status === "copied" ? (
        <>
          <Check aria-hidden="true" className="text-success" data-icon="inline-start" />
          Copied
        </>
      ) : status === "error" ? (
        <>
          <Copy aria-hidden="true" className="text-destructive" data-icon="inline-start" />
          Copy failed
        </>
      ) : (
        <>
          <Copy
            aria-hidden="true"
            className="text-muted-foreground"
            data-icon="inline-start"
          />
          Copy
        </>
      )}
      <span className="sr-only" aria-live="polite">
        {status === "copied"
          ? `Copied ${command}`
          : status === "error"
            ? "Could not access clipboard"
            : ""}
      </span>
    </Button>
  );
}

export function LandingCodeTabs() {
  const [activeTab, setActiveTab] = useState<SnippetKey>("cli");
  const [copyState, setCopyState] = useState<{
    id: SnippetKey;
    status: "copied" | "error";
  } | null>(null);

  const current =
    SNIPPETS.find((snippet) => snippet.id === activeTab) ?? SNIPPETS[0];

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopyState({ id: current.id, status: "copied" });
      window.setTimeout(() => {
        setCopyState((prev) => (prev?.id === current.id ? null : prev));
      }, 1800);
    } catch {
      setCopyState({ id: current.id, status: "error" });
      window.setTimeout(() => {
        setCopyState((prev) => (prev?.id === current.id ? null : prev));
      }, 2400);
    }
  }

  const isCopied =
    copyState?.id === current.id && copyState.status === "copied";
  const isError = copyState?.id === current.id && copyState.status === "error";

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => setActiveTab(value as SnippetKey)}
      className="gap-0 overflow-hidden rounded-xl border border-border bg-card shadow-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-2.5 sm:px-4">
        <TabsList
          aria-label="Hextrail integration methods"
          className="h-auto max-w-full gap-1 overflow-x-auto bg-transparent p-0"
        >
          {SNIPPETS.map((snippet) => (
            <TabsTrigger
              key={snippet.id}
              value={snippet.id}
              className="h-9 shrink-0 rounded-full px-3.5 font-mono text-xs font-medium text-muted-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm"
            >
              {snippet.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <Button
          type="button"
          variant="outline"
          onClick={handleCopy}
          aria-label={`Copy ${current.label} snippet`}
          className="btn-step h-9 shrink-0 gap-1.5 rounded-full bg-card px-3 text-[13px]"
        >
          {isCopied ? (
            <>
              <Check aria-hidden="true" className="text-success" data-icon="inline-start" />
              Copied
            </>
          ) : isError ? (
            <>
              <Copy aria-hidden="true" className="text-destructive" data-icon="inline-start" />
              Copy failed
            </>
          ) : (
            <>
              <Copy
                aria-hidden="true"
                className="text-muted-foreground"
                data-icon="inline-start"
              />
              Copy
            </>
          )}
          <span className="sr-only" aria-live="polite">
            {isCopied
              ? `Copied ${current.label} snippet`
              : isError
                ? "Could not access clipboard"
                : ""}
          </span>
        </Button>
      </div>

      {SNIPPETS.map((snippet) => (
        <TabsContent key={snippet.id} value={snippet.id} className="mt-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-code-surface px-4 py-2 font-mono text-[11px] text-code-foreground/75">
            <span className="inline-flex items-center gap-1.5 text-code-foreground">
              <Terminal
                aria-hidden="true"
                className="size-3.5 text-code-foreground/75"
              />
              {snippet.filename}
            </span>
            <span className="truncate">{snippet.note}</span>
          </div>

          <pre className="overflow-x-auto bg-code-surface p-4 font-mono text-xs leading-relaxed text-code-foreground sm:p-5">
            <code>{snippet.code}</code>
          </pre>
        </TabsContent>
      ))}
    </Tabs>
  );
}
