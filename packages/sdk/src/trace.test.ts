import { afterEach, describe, expect, it, vi } from "vitest";

import { traceAgent } from "./trace.js";
import type { SpanRecord, TraceEnvelope } from "./index.js";

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function createMockClient() {
  const sent: TraceEnvelope[] = [];
  const client = {
    ingestTrace: vi.fn(async (env: TraceEnvelope) => {
      sent.push(env);
      return {
        traceId: `db-${sent.length}`,
        externalTraceId: env.trace.traceId,
        spansAccepted: env.spans.length,
        duplicate: false,
      };
    }),
  };
  return { client, sent };
}

function spanByName(spans: SpanRecord[], name: string): SpanRecord {
  const found = spans.find((s) => s.name === name);
  if (!found) {
    throw new Error(`Expected span "${name}" in [${spans.map((s) => s.name).join(", ")}]`);
  }
  return found;
}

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

  it("parents top-level Promise.all spans as sibling root spans with no parentSpanId", async () => {
    const { client, sent } = createMockClient();

    const result = await traceAgent(client, "parallel-roots", async (ctx) => {
      return Promise.all([
        ctx.span("tool.slow", "tool", async () => {
          await delay(30);
          return "slow";
        }),
        ctx.span("tool.fast", "tool", async () => {
          await delay(5);
          return "fast";
        }),
        ctx.span("tool.sync", "tool", () => "sync"),
      ]);
    });

    expect(result).toEqual(["slow", "fast", "sync"]);
    expect(sent).toHaveLength(1);
    const spans = sent[0].spans;
    expect(spans).toHaveLength(3);
    for (const name of ["tool.slow", "tool.fast", "tool.sync"]) {
      const span = spanByName(spans, name);
      expect(span.parentSpanId).toBeUndefined();
      expect(span.status).toBe("ok");
    }
  });

  it("parents nested Promise.all children under outer span via implicit ctx.span", async () => {
    const { client, sent } = createMockClient();

    await traceAgent(client, "implicit-parallel", async (ctx) => {
      await ctx.span("outer", "agent", async () => {
        await Promise.all([
          ctx.span("branch.a", "tool", async () => {
            await delay(25);
          }),
          ctx.span("branch.b", "tool", async () => {
            await delay(5);
          }),
        ]);
        await ctx.span("after", "llm", async () => "done");
      });
    });

    const spans = sent[0].spans;
    const outer = spanByName(spans, "outer");
    const branchA = spanByName(spans, "branch.a");
    const branchB = spanByName(spans, "branch.b");
    const after = spanByName(spans, "after");

    expect(outer.parentSpanId).toBeUndefined();
    expect(branchA.parentSpanId).toBe(outer.spanId);
    expect(branchB.parentSpanId).toBe(outer.spanId);
    expect(after.parentSpanId).toBe(outer.spanId);
  });

  it("parents nested Promise.all children under outer span via explicit childCtx.span", async () => {
    const { client, sent } = createMockClient();

    await traceAgent(client, "explicit-parallel", async (ctx) => {
      await ctx.span("outer", "agent", async (outerCtx) => {
        expect(outerCtx.traceId).toBe(ctx.traceId);
        await Promise.all([
          outerCtx.span("branch.a", "tool", async (aCtx) => {
            await delay(25);
            await aCtx.span("branch.a.leaf", "llm", async () => "a");
          }),
          outerCtx.span("branch.b", "tool", async (bCtx) => {
            await delay(5);
            await bCtx.span("branch.b.leaf", "llm", async () => "b");
          }),
        ]);
      });
    });

    const spans = sent[0].spans;
    const outer = spanByName(spans, "outer");
    const branchA = spanByName(spans, "branch.a");
    const branchALeaf = spanByName(spans, "branch.a.leaf");
    const branchB = spanByName(spans, "branch.b");
    const branchBLeaf = spanByName(spans, "branch.b.leaf");

    expect(outer.parentSpanId).toBeUndefined();
    expect(branchA.parentSpanId).toBe(outer.spanId);
    expect(branchB.parentSpanId).toBe(outer.spanId);
    expect(branchALeaf.parentSpanId).toBe(branchA.spanId);
    expect(branchBLeaf.parentSpanId).toBe(branchB.spanId);
  });

  it("preserves exact trees across deeply interleaved async spans with varying delays", async () => {
    const { client, sent } = createMockClient();

    await traceAgent(client, "deep-interleaved", async (ctx) => {
      await ctx.span("root", "agent", async (rootCtx) => {
        await Promise.all([
          // Branch 1 uses implicit `ctx` all the way down
          ctx.span("b1", "chain", async () => {
            await delay(30);
            await Promise.all([
              ctx.span("b1.c1", "tool", async () => {
                await delay(20);
                await ctx.span("b1.c1.d1", "llm", async () => "1-1-1");
              }),
              ctx.span("b1.c2", "tool", async () => {
                await delay(5);
                await ctx.span("b1.c2.d1", "llm", async () => "1-2-1");
              }),
            ]);
          }),
          // Branch 2 uses explicit child contexts all the way down
          rootCtx.span("b2", "chain", async (b2Ctx) => {
            await delay(10);
            await Promise.all([
              b2Ctx.span("b2.c1", "retriever", async (b2c1Ctx) => {
                await delay(35);
                await b2c1Ctx.span("b2.c1.d1", "custom", async () => "2-1-1");
              }),
              b2Ctx.span("b2.c2", "retriever", async (b2c2Ctx) => {
                await delay(5);
                await b2c2Ctx.span("b2.c2.d1", "custom", async () => "2-2-1");
              }),
            ]);
          }),
        ]);
      });
    });

    const spans = sent[0].spans;
    const root = spanByName(spans, "root");
    const b1 = spanByName(spans, "b1");
    const b1c1 = spanByName(spans, "b1.c1");
    const b1c1d1 = spanByName(spans, "b1.c1.d1");
    const b1c2 = spanByName(spans, "b1.c2");
    const b1c2d1 = spanByName(spans, "b1.c2.d1");
    const b2 = spanByName(spans, "b2");
    const b2c1 = spanByName(spans, "b2.c1");
    const b2c1d1 = spanByName(spans, "b2.c1.d1");
    const b2c2 = spanByName(spans, "b2.c2");
    const b2c2d1 = spanByName(spans, "b2.c2.d1");

    expect(root.parentSpanId).toBeUndefined();
    expect(b1.parentSpanId).toBe(root.spanId);
    expect(b2.parentSpanId).toBe(root.spanId);
    expect(b1c1.parentSpanId).toBe(b1.spanId);
    expect(b1c2.parentSpanId).toBe(b1.spanId);
    expect(b1c1d1.parentSpanId).toBe(b1c1.spanId);
    expect(b1c2d1.parentSpanId).toBe(b1c2.spanId);
    expect(b2c1.parentSpanId).toBe(b2.spanId);
    expect(b2c2.parentSpanId).toBe(b2.spanId);
    expect(b2c1d1.parentSpanId).toBe(b2c1.spanId);
    expect(b2c2d1.parentSpanId).toBe(b2c2.spanId);
  });

  it("does not corrupt sibling parent pointers when a parallel branch throws", async () => {
    const { client, sent } = createMockClient();

    await traceAgent(client, "parallel-errors", async (ctx) => {
      await ctx.span("outer", "agent", async () => {
        const results = await Promise.allSettled([
          ctx.span("branch.sync-fail", "tool", () => {
            throw new Error("sync boom");
          }),
          ctx.span("branch.async-fail", "tool", async () => {
            await delay(5);
            throw new Error("async boom");
          }),
          ctx.span("branch.ok", "tool", async () => {
            await delay(25);
            await ctx.span("branch.ok.child", "llm", async () => "survived");
          }),
        ]);
        expect(results.map((r) => r.status)).toEqual([
          "rejected",
          "rejected",
          "fulfilled",
        ]);
        await ctx.span("after.recovery", "chain", async () => "recovered");
      });
    });

    const spans = sent[0].spans;
    const outer = spanByName(spans, "outer");
    const syncFail = spanByName(spans, "branch.sync-fail");
    const asyncFail = spanByName(spans, "branch.async-fail");
    const branchOk = spanByName(spans, "branch.ok");
    const branchOkChild = spanByName(spans, "branch.ok.child");
    const afterRecovery = spanByName(spans, "after.recovery");

    expect(sent[0].trace.status).toBe("ok");
    expect(outer.parentSpanId).toBeUndefined();
    expect(syncFail.parentSpanId).toBe(outer.spanId);
    expect(syncFail.status).toBe("error");
    expect(syncFail.error).toEqual({ name: "Error", message: "sync boom" });
    expect(asyncFail.parentSpanId).toBe(outer.spanId);
    expect(asyncFail.status).toBe("error");
    expect(asyncFail.error).toEqual({ name: "Error", message: "async boom" });
    expect(branchOk.parentSpanId).toBe(outer.spanId);
    expect(branchOk.status).toBe("ok");
    expect(branchOkChild.parentSpanId).toBe(branchOk.spanId);
    expect(branchOkChild.status).toBe("ok");
    expect(afterRecovery.parentSpanId).toBe(outer.spanId);
    expect(afterRecovery.status).toBe("ok");
  });

  it("isolates concurrent traceAgent calls from one another", async () => {
    const { client, sent } = createMockClient();

    await Promise.all([
      traceAgent(client, "agent-1", async (ctx) => {
        await ctx.span("a1.outer", "agent", async () => {
          await delay(20);
          await ctx.span("a1.inner", "llm", async () => "1");
        });
      }),
      traceAgent(client, "agent-2", async (ctx) => {
        await ctx.span("a2.outer", "agent", async () => {
          await delay(5);
          await ctx.span("a2.inner", "llm", async () => "2");
        });
      }),
    ]);

    expect(sent).toHaveLength(2);
    const trace1 = sent.find((t) => t.trace.name === "agent-1")!;
    const trace2 = sent.find((t) => t.trace.name === "agent-2")!;

    const a1Outer = spanByName(trace1.spans, "a1.outer");
    const a1Inner = spanByName(trace1.spans, "a1.inner");
    const a2Outer = spanByName(trace2.spans, "a2.outer");
    const a2Inner = spanByName(trace2.spans, "a2.inner");

    expect(a1Outer.parentSpanId).toBeUndefined();
    expect(a1Inner.parentSpanId).toBe(a1Outer.spanId);
    expect(a2Outer.parentSpanId).toBeUndefined();
    expect(a2Inner.parentSpanId).toBe(a2Outer.spanId);
  });

  describe("without AsyncLocalStorage (edge runtime fallback)", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    it("keeps parallel root spans separate and supports explicit childCtx trees", async () => {
      vi.resetModules();
      vi.stubGlobal("process", undefined);

      const { traceAgent: edgeTraceAgent } = await import("./trace.js");
      const { client, sent } = createMockClient();

      await edgeTraceAgent(client, "edge-agent", async (ctx) => {
        await Promise.all([
          ctx.span("root.a", "agent", async (aCtx) => {
            await delay(20);
            await Promise.all([
              aCtx.span("root.a.child1", "tool", async () => {
                await delay(10);
              }),
              aCtx.span("root.a.child2", "tool", async () => {
                await delay(5);
              }),
            ]);
          }),
          ctx.span("root.b", "agent", async (bCtx) => {
            await delay(5);
            await bCtx.span("root.b.child", "llm", async () => "ok");
          }),
        ]);
      });

      const spans = sent[0].spans;
      const rootA = spanByName(spans, "root.a");
      const rootAChild1 = spanByName(spans, "root.a.child1");
      const rootAChild2 = spanByName(spans, "root.a.child2");
      const rootB = spanByName(spans, "root.b");
      const rootBChild = spanByName(spans, "root.b.child");

      expect(rootA.parentSpanId).toBeUndefined();
      expect(rootB.parentSpanId).toBeUndefined();
      expect(rootAChild1.parentSpanId).toBe(rootA.spanId);
      expect(rootAChild2.parentSpanId).toBe(rootA.spanId);
      expect(rootBChild.parentSpanId).toBe(rootB.spanId);
    });
  });
});
