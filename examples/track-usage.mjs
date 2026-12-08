#!/usr/bin/env node
/**
 * Example: Automatic agent tracing with `traceAgent()` from @hextrail/sdk.
 *
 * Wrap your agent function ONCE — every call automatically records nested
 * spans, timings, token usage, estimated cost, and errors.
 *
 * USAGE (PowerShell):
 *   $env:HEXTRAIL_API_KEY="hx_live_..." ; node examples/track-usage.mjs
 */

import {
  HextrailClient,
  LOCAL_ENDPOINT,
  traceAgent,
} from "../packages/sdk/dist/index.js";

const apiKey = process.env.HEXTRAIL_API_KEY;
if (!apiKey) {
  console.error("Set HEXTRAIL_API_KEY=hx_live_... before running.");
  process.exit(1);
}

const hextrail = new HextrailClient({
  apiKey,
  endpoint: process.env.HEXTRAIL_ENDPOINT || LOCAL_ENDPOINT,
});

async function searchDocs(query) {
  await new Promise((r) => setTimeout(r, 60));
  return [`Doc 1 about ${query}`, `Doc 2 about ${query}`];
}

async function myLlmCall(prompt) {
  await new Promise((r) => setTimeout(r, 140));
  return {
    model: "gpt-4o-mini",
    text: `Answer to: ${prompt}`,
    usage: { input: 620, output: 195 },
  };
}

const answer = await traceAgent(
  hextrail,
  "my-chat-agent",
  async (ctx) => {
    ctx.setMetadata({ source: "examples/track-usage.mjs" });

    return ctx.span("agent.answer_question", "agent", async () => {
      const docs = await ctx.span(
        "retriever.search_docs",
        "retriever",
        () => searchDocs("hextrail"),
        { extractAttributes: (d) => ({ hits: d.length }) },
      );

      const res = await ctx.span(
        "llm.generate",
        "llm",
        () => myLlmCall(`Use ${docs.length} docs to explain Hextrail`),
        {
          extractAttributes: (r) => ({
            model: r.model,
            inputTokens: r.usage.input,
            outputTokens: r.usage.output,
          }),
        },
      );

      return res.text;
    });
  },
  {
    environment: "local",
    onIngestError: (err) => console.error("Ingest failed:", err),
  },
);

console.log("Agent replied:", answer);
console.log("Trace sent automatically! Refresh http://localhost:3000");
