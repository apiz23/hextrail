"use client";

import { useState } from "react";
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

const SNIPPETS = {
  sdk: `import { HextrailClient, LOCAL_ENDPOINT, traceAgent } from "@hextrail/sdk";

const hextrail = new HextrailClient({
  apiKey: process.env.HEXTRAIL_API_KEY!,
  endpoint: LOCAL_ENDPOINT, // http://localhost:3000/api/v1/traces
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
# PowerShell:
$env:CLAUDE_CODE_ENABLE_TELEMETRY="1"
$env:OTEL_TRACES_EXPORTER="otlp"
$env:OTEL_EXPORTER_OTLP_PROTOCOL="http/json"
$env:OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:3000/api/v1/otlp"
$env:OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer hx_live_YOUR_KEY"

# Then run Claude Code normally — traces arrive automatically!`,
  otlp: `# Send any OpenTelemetry OTLP/HTTP JSON trace (Python, Go, Rust, Codex, Vercel AI SDK)
curl -X POST http://localhost:3000/api/v1/otlp/v1/traces \\
  -H "Authorization: Bearer hx_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"my-agent"}}]},"scopeSpans":[{"spans":[{"traceId":"t1","spanId":"s1","name":"llm.chat","startTimeUnixNano":"1796544000000000000","endTimeUnixNano":"1796544001200000000","attributes":[{"key":"gen_ai.request.model","value":{"stringValue":"gpt-4o-mini"}},{"key":"gen_ai.usage.input_tokens","value":{"intValue":"500"}},{"key":"gen_ai.usage.output_tokens","value":{"intValue":"120"}}]}]}]}]}'`,
} as const;

type TabKey = keyof typeof SNIPPETS;

export function QuickConnectCard() {
  const [tab, setTab] = useState<TabKey>("sdk");
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    await navigator.clipboard.writeText(SNIPPETS[tab]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <Card>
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
        <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)}>
          <TabsList className="h-8">
            <TabsTrigger value="sdk" className="px-2.5 text-xs">
              TypeScript SDK
            </TabsTrigger>
            <TabsTrigger value="claude" className="px-2.5 text-xs">
              Claude Code (OTLP)
            </TabsTrigger>
            <TabsTrigger value="otlp" className="px-2.5 text-xs">
              OTLP curl
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">
          <code>{SNIPPETS[tab]}</code>
        </pre>
      </CardContent>
    </Card>
  );
}
