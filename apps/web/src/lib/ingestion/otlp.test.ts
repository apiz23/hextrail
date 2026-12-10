import { describe, expect, it } from "vitest";

import { convertOtlpToEnvelopes } from "./otlp";

describe("convertOtlpToEnvelopes", () => {
  it("normalizes GenAI attributes, nanosecond timestamps, hierarchy, and errors", () => {
    const t0 = String(BigInt(Date.parse("2026-12-06T08:00:00.000Z")) * BigInt(1_000_000));
    const t1 = String(BigInt(Date.parse("2026-12-06T08:00:01.500Z")) * BigInt(1_000_000));

    const envelopes = convertOtlpToEnvelopes({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "claude-code" } },
              { key: "deployment.environment", value: { stringValue: "local" } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "abc123",
                  spanId: "spn-root",
                  name: "agent.turn",
                  startTimeUnixNano: t0,
                  endTimeUnixNano: t1,
                },
                {
                  traceId: "abc123",
                  spanId: "spn-llm",
                  parentSpanId: "spn-root",
                  name: "chat claude-3-5-sonnet",
                  startTimeUnixNano: t0,
                  endTimeUnixNano: t1,
                  attributes: [
                    { key: "gen_ai.request.model", value: { stringValue: "claude-3-5-sonnet" } },
                    { key: "gen_ai.usage.input_tokens", value: { intValue: "1200" } },
                    { key: "gen_ai.usage.output_tokens", value: { intValue: "340" } },
                  ],
                  status: { code: 2, message: "Rate limit exceeded" },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(envelopes).toHaveLength(1);
    const env = envelopes[0];
    expect(env.trace.traceId).toBe("otlp_abc123");
    expect(env.trace.name).toBe("claude-code:agent.turn");
    expect(env.trace.status).toBe("error");
    expect(env.spans).toHaveLength(2);
    expect(env.spans[1].kind).toBe("llm");
    expect(env.spans[1].parentSpanId).toBe("spn-root");
    expect(env.spans[1].attributes).toMatchObject({
      model: "claude-3-5-sonnet",
      inputTokens: 1200,
      outputTokens: 340,
    });
    expect(env.spans[1].error).toEqual({
      name: "OtlpSpanError",
      message: "Rate limit exceeded",
    });
  });

  it("caps identifier and name lengths to the SDK schema limit (200)", () => {
    const long = "x".repeat(500);
    const envelopes = convertOtlpToEnvelopes({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "svc" } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: long,
                  spanId: long,
                  parentSpanId: long,
                  name: long,
                },
              ],
            },
          ],
        },
      ],
    });

    expect(envelopes).toHaveLength(1);
    const span = envelopes[0].spans[0];
    expect(span.name).toHaveLength(200);
    expect(span.spanId).toHaveLength(200);
    expect(span.parentSpanId).toHaveLength(200);
    // Trace id is prefixed with `otlp_`; the raw id is capped at 200.
    expect(envelopes[0].trace.traceId).toBe(`otlp_${"x".repeat(200)}`);
  });
});
