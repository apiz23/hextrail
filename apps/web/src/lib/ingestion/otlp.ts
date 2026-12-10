import type { SpanKind, SpanRecord, TraceEnvelope } from "@hextrail/sdk";

/**
 * OpenTelemetry (OTLP/HTTP JSON) -> Hextrail TraceEnvelope converter.
 *
 * Accepts standard `ExportTraceServiceRequest` payloads sent by Claude Code,
 * Codex, Vercel AI SDK, OpenLLMetry, or any OTel SDK targeting
 * `POST /api/v1/otlp/v1/traces`.
 */

interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: OtlpAnyValue[] };
}

interface OtlpKeyValue {
  key?: string;
  value?: OtlpAnyValue;
}

interface OtlpSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  attributes?: OtlpKeyValue[];
  status?: { code?: number | string; message?: string };
}

interface OtlpScopeSpans {
  scope?: { name?: string };
  spans?: OtlpSpan[];
}

interface OtlpResourceSpans {
  resource?: { attributes?: OtlpKeyValue[] };
  scopeSpans?: OtlpScopeSpans[];
}

export interface OtlpExportRequest {
  resourceSpans?: OtlpResourceSpans[];
}

function unwrapValue(v: OtlpAnyValue | undefined): unknown {
  if (!v || typeof v !== "object") return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) {
    const n = Number(v.intValue);
    return Number.isFinite(n) ? n : String(v.intValue);
  }
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.arrayValue?.values) return v.arrayValue.values.map(unwrapValue);
  return undefined;
}

function attrsToRecord(list: OtlpKeyValue[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item?.key !== "string" || !item.key) continue;
    const val = unwrapValue(item.value);
    if (val !== undefined) out[item.key] = val;
  }
  return out;
}

function nanoToIso(raw: string | number | undefined, fallbackMs: number): string {
  if (raw === undefined || raw === null) return new Date(fallbackMs).toISOString();
  const str = String(raw).trim();
  if (!str) return new Date(fallbackMs).toISOString();
  try {
    // Use BigInt when integer nanoseconds to avoid float precision loss.
    if (/^\d+$/.test(str)) {
      const ms = Number(BigInt(str) / BigInt(1_000_000));
      if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
    }
    const num = Number(str);
    if (Number.isFinite(num) && num > 0) {
      const ms = num > 1e15 ? Math.floor(num / 1e6) : Math.floor(num);
      return new Date(ms).toISOString();
    }
  } catch {
    // fall through
  }
  return new Date(fallbackMs).toISOString();
}

function inferSpanKind(name: string, attrs: Record<string, unknown>): SpanKind {
  const op = String(attrs["gen_ai.operation.name"] ?? "").toLowerCase();
  const lower = name.toLowerCase();
  if (
    op.includes("chat") ||
    op.includes("text_completion") ||
    attrs["gen_ai.request.model"] ||
    attrs["gen_ai.response.model"] ||
    attrs.model ||
    lower.includes("llm")
  ) {
    return "llm";
  }
  if (op.includes("execute_tool") || lower.includes("tool") || lower.includes("mcp")) {
    return "tool";
  }
  if (lower.includes("retriev") || lower.includes("search") || lower.includes("vector")) {
    return "retriever";
  }
  if (lower.includes("agent") || lower.includes("session")) return "agent";
  if (lower.includes("chain") || lower.includes("workflow")) return "chain";
  return "custom";
}

function normalizeGenAiAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attrs };
  const model =
    attrs.model ?? attrs["gen_ai.response.model"] ?? attrs["gen_ai.request.model"] ?? attrs["llm.model_name"];
  if (typeof model === "string" && model) next.model = model;

  const inputTokens =
    attrs.inputTokens ??
    attrs["gen_ai.usage.input_tokens"] ??
    attrs["gen_ai.usage.prompt_tokens"] ??
    attrs["llm.token_count.prompt"];
  if (typeof inputTokens === "number") next.inputTokens = inputTokens;

  const outputTokens =
    attrs.outputTokens ??
    attrs["gen_ai.usage.output_tokens"] ??
    attrs["gen_ai.usage.completion_tokens"] ??
    attrs["llm.token_count.completion"];
  if (typeof outputTokens === "number") next.outputTokens = outputTokens;

  const costUsd = attrs.costUsd ?? attrs["gen_ai.usage.cost"] ?? attrs["cost_usd"];
  if (typeof costUsd === "number") next.costUsd = costUsd;

  return next;
}

function isErrorStatus(status: OtlpSpan["status"]): boolean {
  if (!status) return false;
  return status.code === 2 || status.code === "STATUS_CODE_ERROR";
}

/** Converts an OTLP JSON export request into grouped Hextrail `TraceEnvelope`s. */
export function convertOtlpToEnvelopes(payload: OtlpExportRequest): TraceEnvelope[] {
  if (!payload || !Array.isArray(payload.resourceSpans)) return [];

  const grouped = new Map<
    string,
    {
      serviceName: string;
      environment: string | undefined;
      metadata: Record<string, unknown>;
      spans: SpanRecord[];
    }
  >();

  const nowMs = Date.now();

  for (const rs of payload.resourceSpans) {
    const resourceAttrs = attrsToRecord(rs.resource?.attributes);
    const serviceName =
      typeof resourceAttrs["service.name"] === "string" && resourceAttrs["service.name"]
        ? resourceAttrs["service.name"]
        : "otlp-service";
    const environment =
      typeof resourceAttrs["deployment.environment"] === "string"
        ? resourceAttrs["deployment.environment"]
        : typeof resourceAttrs["deployment.environment.name"] === "string"
          ? resourceAttrs["deployment.environment.name"]
          : "local";

    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        // Mirror the SDK schema's length caps (200) so the OTLP path cannot
        // persist identifiers/names the `/api/v1/traces` validator would reject.
        const traceId =
          typeof span.traceId === "string" && span.traceId.trim()
            ? span.traceId.trim().slice(0, 200)
            : null;
        const spanId =
          typeof span.spanId === "string" && span.spanId.trim()
            ? span.spanId.trim().slice(0, 200)
            : null;
        if (!traceId || !spanId) continue;

        const startedAt = nanoToIso(span.startTimeUnixNano, nowMs);
        const rawEnd = nanoToIso(span.endTimeUnixNano, Date.parse(startedAt));
        const endedAt = Date.parse(rawEnd) >= Date.parse(startedAt) ? rawEnd : startedAt;
        const rawAttrs = attrsToRecord(span.attributes);
        const attrs = normalizeGenAiAttrs(rawAttrs);
        const name = ((span.name && span.name.trim()) || "otlp.span").slice(0, 200);
        const errored = isErrorStatus(span.status);

        const record: SpanRecord = {
          spanId,
          ...(span.parentSpanId && span.parentSpanId.trim()
            ? { parentSpanId: span.parentSpanId.trim().slice(0, 200) }
            : {}),
          name,
          kind: inferSpanKind(name, attrs),
          startedAt,
          endedAt,
          status: errored ? "error" : "ok",
          attributes: attrs,
          ...(errored
            ? {
                error: {
                  name: "OtlpSpanError",
                  message: span.status?.message || "Span ended with error status",
                },
              }
            : {}),
        };

        let bucket = grouped.get(traceId);
        if (!bucket) {
          bucket = {
            serviceName,
            environment,
            metadata: { source: "otlp", service: serviceName },
            spans: [],
          };
          grouped.set(traceId, bucket);
        }
        if (bucket.spans.length < 500) {
          bucket.spans.push(record);
        }
      }
    }
  }

  const envelopes: TraceEnvelope[] = [];
  for (const [traceId, bucket] of grouped.entries()) {
    if (bucket.spans.length === 0) continue;

    let minStart = Date.parse(bucket.spans[0].startedAt);
    let maxEnd = Date.parse(bucket.spans[0].endedAt ?? bucket.spans[0].startedAt);
    let anyError = false;
    let rootName: string | null = null;

    for (const s of bucket.spans) {
      const st = Date.parse(s.startedAt);
      const en = Date.parse(s.endedAt ?? s.startedAt);
      if (st < minStart) minStart = st;
      if (en > maxEnd) maxEnd = en;
      if (s.status === "error") anyError = true;
      if (!s.parentSpanId && !rootName) rootName = s.name;
    }

    envelopes.push({
      schemaVersion: 1,
      trace: {
        traceId: `otlp_${traceId}`,
        name: (rootName
          ? `${bucket.serviceName}:${rootName}`
          : bucket.serviceName
        ).slice(0, 120),
        startedAt: new Date(minStart).toISOString(),
        endedAt: new Date(Math.max(maxEnd, minStart)).toISOString(),
        status: anyError ? "error" : "ok",
        environment: bucket.environment,
        metadata: bucket.metadata,
      },
      spans: bucket.spans,
    });
  }

  return envelopes;
}
