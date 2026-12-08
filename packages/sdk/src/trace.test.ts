import { describe, expect, it, vi } from "vitest";

import { traceAgent } from "./trace.js";
import type { TraceEnvelope } from "./index.js";

describe("traceAgent", () => {
  it("records nested spans, extracts attributes, and flushes trace", async () => {
    const sent: TraceEnvelope[] = [];
    const client = {
      ingestTrace: vi.fn(async (env: TraceEnvelope) => {
        sent.push(env);
        return {
          traceId: "db-1",
          externalTraceId: env.trace.traceId,
          spansAccepted: env.spans.length,
          duplicate: false,
        };
      }),
    };

    const output = await traceAgent(
      client,
      "support-bot",
      async (ctx) => {
        ctx.setMetadata({ channel: "cli" });
        return ctx.span("agent.run", "agent", async () => {
          const llm = await ctx.span(
            "llm.answer",
            "llm",
            async () => ({ model: "gpt-4o-mini", tokens: 300 }),
            {
              extractAttributes: (r) => ({
                model: r.model,
                inputTokens: r.tokens,
              }),
            },
          );
          return llm.model;
        });
      },
      { environment: "local" },
    );

    expect(output).toBe("gpt-4o-mini");
    expect(sent).toHaveLength(1);
    expect(sent[0].trace.status).toBe("ok");
    expect(sent[0].trace.environment).toBe("local");
    expect(sent[0].trace.metadata).toEqual({ channel: "cli" });
    expect(sent[0].spans).toHaveLength(2);
    expect(sent[0].spans[1].parentSpanId).toBe(sent[0].spans[0].spanId);
    expect(sent[0].spans[1].attributes).toEqual({
      model: "gpt-4o-mini",
      inputTokens: 300,
    });
  });

  it("captures span errors and rethrows original error", async () => {
    const sent: TraceEnvelope[] = [];
    const client = {
      ingestTrace: vi.fn(async (env: TraceEnvelope) => {
        sent.push(env);
        return {
          traceId: "db-2",
          externalTraceId: env.trace.traceId,
          spansAccepted: env.spans.length,
          duplicate: false,
        };
      }),
    };

    await expect(
      traceAgent(client, "failing-agent", async (ctx) => {
        await ctx.span("tool.pay", "tool", async () => {
          throw new Error("Gateway timeout");
        });
      }),
    ).rejects.toThrow("Gateway timeout");

    expect(sent).toHaveLength(1);
    expect(sent[0].trace.status).toBe("error");
    expect(sent[0].spans[0].status).toBe("error");
    expect(sent[0].spans[0].error).toEqual({
      name: "Error",
      message: "Gateway timeout",
    });
  });
});
