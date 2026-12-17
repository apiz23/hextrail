"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const DEFAULT_ORIGIN = "http://127.0.0.1:3737";

function buildSnippets(origin: string) {
  return {
    sdk: `import { HextrailClient, traceAgent } from "@hextrail/sdk";

const hextrail = new HextrailClient({
  apiKey: process.env.HEXTRAIL_API_KEY!,
  endpoint: "${origin}/api/v1/traces",
});

await traceAgent(hextrail, "my-agent", async (ctx) => {
  return ctx.span("llm.reply", "llm", () => callMyLlm(), {
    extractAttributes: (r) => ({
      model: r.model,
      inputTokens: r.usage.input,
      outputTokens: r.usage.output,
      skill: "code-review", // tag any skill, tool, or MCP name
    }),
  });
});`,
    claude: `# Export live Claude Code telemetry directly to local Hextrail (OTLP/HTTP JSON)
# macOS / Linux (bash / zsh):
export CLAUDE_CODE_ENABLE_TELEMETRY="1"
export OTEL_TRACES_EXPORTER="otlp"
export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"
export OTEL_EXPORTER_OTLP_ENDPOINT="${origin}/api/v1/otlp"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer hx_live_YOUR_KEY"

# PowerShell equivalent: replace \`export KEY="VAL"\` with \`$env:KEY="VAL"\`
# Then run Claude Code normally — traces arrive automatically!`,
    otlp: `# Send any OpenTelemetry OTLP/HTTP JSON trace (Python, Go, Rust, Codex, Vercel AI SDK)
curl -X POST ${origin}/api/v1/otlp/v1/traces \\
  -H "Authorization: Bearer hx_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"my-agent"}}]},"scopeSpans":[{"spans":[{"traceId":"t1","spanId":"s1","name":"llm.chat","startTimeUnixNano":"1796544000000000000","endTimeUnixNano":"1796544001200000000","attributes":[{"key":"gen_ai.request.model","value":{"stringValue":"gpt-4o-mini"}},{"key":"gen_ai.usage.input_tokens","value":{"intValue":"500"}},{"key":"gen_ai.usage.output_tokens","value":{"intValue":"120"}}]}]}]}]}'`,
  } as const;
}

type TabKey = "sdk" | "claude" | "otlp";

export function QuickConnectCard() {
  const [origin, setOrigin] = useState(DEFAULT_ORIGIN);
  const [tab, setTab] = useState<TabKey>("sdk");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const snippets = useMemo(() => buildSnippets(origin), [origin]);

  async function onCopy() {
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(snippets[tab]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
      setCopyError(true);
    }
  }

  return (
    <Card id="quick-connect" className="scroll-mt-20">
      <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Terminal aria-hidden="true" className="size-4 text-muted-foreground" />
            Quick connect (SDK &amp; OTLP)
          </CardTitle>
          <CardDescription>
            Connect your agents via 1-line TypeScript SDK or standard OpenTelemetry (OTLP/HTTP JSON).
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5 self-start" onClick={onCopy}>
          {copied ? (
            <>
              <Check aria-hidden="true" className="size-3.5 text-success" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="size-3.5" />
              Copy
            </>
          )}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v as TabKey);
            setCopied(false);
            setCopyError(false);
          }}
        >
          <div className="overflow-x-auto">
            <TabsList className="h-8 rounded-lg">
              <TabsTrigger value="sdk" className="rounded-lg px-2.5 text-xs">
                TypeScript SDK
              </TabsTrigger>
              <TabsTrigger value="claude" className="rounded-lg px-2.5 text-xs">
                Claude Code (OTLP)
              </TabsTrigger>
              <TabsTrigger value="otlp" className="rounded-lg px-2.5 text-xs">
                OTLP curl
              </TabsTrigger>
            </TabsList>
          </div>
        </Tabs>

        <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">
          <code>{snippets[tab]}</code>
        </pre>

        <p aria-live="polite" className={copyError ? "text-xs text-destructive" : "sr-only"}>
          {copied
            ? "Snippet copied to clipboard."
            : copyError
              ? "Clipboard access was blocked. Select the snippet above and copy it manually."
              : ""}
        </p>
      </CardContent>
    </Card>
  );
}
