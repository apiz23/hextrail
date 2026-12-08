#!/usr/bin/env node
/**
 * Sends realistic demo AI-agent traces to a running local Hextrail instance.
 *
 * USAGE
 *   pnpm seed:traces -- --key hx_live_...
 *   # or: HEXTRAIL_API_KEY=hx_live_... pnpm seed:traces
 *   # optional: --endpoint http://localhost:3000/api/v1/traces
 */

import { randomBytes } from "node:crypto";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? process.argv[index + 1] : fallback;
}

const apiKey = arg("key", process.env.HEXTRAIL_API_KEY);
const endpoint = arg(
  "endpoint",
  process.env.HEXTRAIL_ENDPOINT || "http://localhost:3000/api/v1/traces",
);

if (!apiKey || !apiKey.startsWith("hx_live_")) {
  console.error(
    "Missing API key. Pass --key hx_live_... or set HEXTRAIL_API_KEY.\n" +
      "Create one in http://localhost:3000/settings after creating a project.",
  );
  process.exit(1);
}

const suffix = randomBytes(4).toString("hex");
const now = Date.now();
const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

const demoTraces = [
  {
    schemaVersion: 1,
    trace: {
      traceId: `trc_support_${suffix}`,
      name: "support-assistant",
      startedAt: iso(-180_000),
      endedAt: iso(-177_850),
      status: "ok",
      environment: "development",
      metadata: { channel: "web-chat", userTier: "pro" },
    },
    spans: [
      {
        spanId: "spn_root",
        name: "agent.handle_ticket",
        kind: "agent",
        startedAt: iso(-180_000),
        endedAt: iso(-177_850),
        status: "ok",
        attributes: { ticketId: "T-4821" },
      },
      {
        spanId: "spn_kb",
        parentSpanId: "spn_root",
        name: "retriever.knowledge_base",
        kind: "retriever",
        startedAt: iso(-179_920),
        endedAt: iso(-179_610),
        status: "ok",
        attributes: { topK: 4, hits: 3, index: "help-docs-v2" },
      },
      {
        spanId: "spn_llm",
        parentSpanId: "spn_root",
        name: "llm.draft_reply",
        kind: "llm",
        startedAt: iso(-179_590),
        endedAt: iso(-178_120),
        status: "ok",
        attributes: { model: "gpt-4o-mini", inputTokens: 612, outputTokens: 184 },
      },
      {
        spanId: "spn_tool",
        parentSpanId: "spn_root",
        name: "tool.post_reply",
        kind: "tool",
        startedAt: iso(-178_100),
        endedAt: iso(-177_880),
        status: "ok",
        attributes: { httpStatus: 200 },
      },
    ],
  },
  {
    schemaVersion: 1,
    trace: {
      traceId: `trc_checkout_${suffix}`,
      name: "checkout-agent",
      startedAt: iso(-95_000),
      endedAt: iso(-91_400),
      status: "error",
      environment: "development",
      metadata: { cartItems: 2, currency: "USD" },
    },
    spans: [
      {
        spanId: "spn_root",
        name: "agent.process_checkout",
        kind: "agent",
        startedAt: iso(-95_000),
        endedAt: iso(-91_400),
        status: "error",
        attributes: { attempt: 1 },
      },
      {
        spanId: "spn_plan",
        parentSpanId: "spn_root",
        name: "llm.select_shipping",
        kind: "llm",
        startedAt: iso(-94_900),
        endedAt: iso(-93_800),
        status: "ok",
        attributes: { model: "claude-3-5-sonnet", inputTokens: 420, outputTokens: 96 },
      },
      {
        spanId: "spn_pay",
        parentSpanId: "spn_root",
        name: "tool.charge_card",
        kind: "tool",
        startedAt: iso(-93_750),
        endedAt: iso(-91_420),
        status: "error",
        attributes: { provider: "stripe-sandbox", timeoutMs: 2300 },
        error: {
          name: "TimeoutError",
          message: "Upstream payment gateway timed out after 2300ms",
          code: "ETIMEDOUT",
        },
      },
    ],
  },
  {
    schemaVersion: 1,
    trace: {
      traceId: `trc_review_${suffix}`,
      name: "pr-code-reviewer",
      startedAt: iso(-42_000),
      endedAt: iso(-39_900),
      status: "ok",
      environment: "development",
      metadata: { repo: "hextrail", prNumber: 42 },
    },
    spans: [
      {
        spanId: "spn_diff",
        name: "tool.fetch_git_diff",
        kind: "tool",
        startedAt: iso(-42_000),
        endedAt: iso(-41_700),
        status: "ok",
        attributes: { filesChanged: 5, linesAdded: 128 },
      },
      {
        spanId: "spn_llm",
        name: "llm.review_changes",
        kind: "llm",
        startedAt: iso(-41_680),
        endedAt: iso(-39_920),
        status: "ok",
        attributes: { model: "gemini-2.5-flash", inputTokens: 1840, outputTokens: 310 },
      },
    ],
  },
  {
    schemaVersion: 1,
    trace: {
      traceId: `trc_research_${suffix}`,
      name: "research-planner",
      startedAt: iso(-8_000),
      status: "running",
      environment: "development",
      metadata: { topic: "agent-observability" },
    },
    spans: [
      {
        spanId: "spn_search",
        name: "retriever.web_search",
        kind: "retriever",
        startedAt: iso(-7_900),
        endedAt: iso(-6_200),
        status: "ok",
        attributes: { results: 8 },
      },
      {
        spanId: "spn_synth",
        name: "llm.synthesize_report",
        kind: "llm",
        startedAt: iso(-6_150),
        status: "running",
        attributes: { model: "gpt-4o" },
      },
    ],
  },
];

let okCount = 0;
for (const payload of demoTraces) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Failed (${res.status}) for ${payload.trace.name}:`, body);
    process.exit(1);
  }
  okCount += 1;
  console.log(`Sent ${payload.trace.name} (${payload.trace.status}) -> ${body.traceId}`);
}

console.log(`\nDone! Sent ${okCount} demo traces. Open http://localhost:3000/traces to inspect them.`);
