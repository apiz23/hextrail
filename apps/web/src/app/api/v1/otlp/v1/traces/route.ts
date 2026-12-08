import { NextResponse, type NextRequest } from "next/server";

import { authenticateApiKey, readBearerToken } from "@/lib/ingestion/auth";
import { convertOtlpToEnvelopes, type OtlpExportRequest } from "@/lib/ingestion/otlp";
import { rateLimitOptionsFromEnv } from "@/lib/ingestion/rate-limit";
import { resolveRateLimitStore } from "@/lib/ingestion/rate-limit-postgres";
import { redactRecord } from "@/lib/ingestion/redact";
import { getServiceClient } from "@/lib/supabase/service";

const MAX_BODY_BYTES = 2_000_000; // 2 MB for batched OTLP exports
const rateLimitStore = resolveRateLimitStore();

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function readApiKey(request: NextRequest): string | null {
  const bearer = readBearerToken(request.headers.get("authorization"));
  if (bearer) return bearer;
  const headerKey = request.headers.get("x-hextrail-api-key")?.trim();
  return headerKey || null;
}

/**
 * OpenTelemetry OTLP/HTTP JSON trace receiver (`POST /api/v1/otlp/v1/traces`).
 *
 * Compatible with Claude Code, Codex, Vercel AI SDK, and any OTel exporter
 * configured with `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`.
 */
export async function POST(request: NextRequest) {
  const token = readApiKey(request);
  if (!token) {
    return jsonError(
      401,
      "unauthorized",
      "Provide an API key via Authorization: Bearer hx_live_... or x-hextrail-api-key.",
    );
  }

  let project: Awaited<ReturnType<typeof authenticateApiKey>>;
  try {
    project = await authenticateApiKey(token);
  } catch {
    return jsonError(500, "internal_error", "Ingestion is temporarily unavailable.");
  }
  if (!project) {
    return jsonError(401, "unauthorized", "The API key is invalid or revoked.");
  }

  const { limit, windowSeconds } = rateLimitOptionsFromEnv();
  try {
    const decision = await rateLimitStore.consume(
      `otlp:${project.apiKeyId}`,
      limit,
      windowSeconds,
    );
    if (!decision.allowed) {
      return NextResponse.json(
        { error: { code: "rate_limited", message: "Too many OTLP requests." } },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } },
      );
    }
  } catch {
    return jsonError(503, "rate_limiter_unavailable", "Ingestion is temporarily unavailable.");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/x-protobuf")) {
    return jsonError(
      415,
      "unsupported_media_type",
      "Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json — protobuf is not supported yet.",
    );
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return jsonError(400, "invalid_json", "Request body must be valid JSON.");
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonError(413, "payload_too_large", "OTLP payload exceeds 2 MB limit.");
  }

  let parsed: OtlpExportRequest;
  try {
    parsed = JSON.parse(rawText) as OtlpExportRequest;
  } catch {
    return jsonError(400, "invalid_json", "Request body must be valid OTLP JSON.");
  }

  const envelopes = convertOtlpToEnvelopes(parsed);
  if (envelopes.length === 0) {
    return NextResponse.json({ partialSuccess: {}, tracesAccepted: 0, spansAccepted: 0 });
  }

  const supabase = getServiceClient();
  let tracesAccepted = 0;
  let spansAccepted = 0;

  for (const { trace, spans } of envelopes) {
    const { error } = await supabase.rpc("hx_ingest_trace", {
      p_project_id: project.projectId,
      p_external_trace_id: trace.traceId,
      p_name: trace.name,
      p_status: trace.status,
      p_started_at: trace.startedAt,
      p_ended_at: trace.endedAt ?? null,
      p_environment: trace.environment ?? null,
      p_metadata: redactRecord(trace.metadata ?? {}),
      p_spans: spans.map((span) => ({
        externalSpanId: span.spanId,
        parentExternalSpanId: span.parentSpanId ?? null,
        name: span.name,
        kind: span.kind,
        status: span.status,
        startedAt: span.startedAt,
        endedAt: span.endedAt ?? null,
        attributes: redactRecord(span.attributes ?? {}),
        ...(span.error ? { error: redactRecord(span.error) } : {}),
      })),
    });

    if (!error) {
      tracesAccepted += 1;
      spansAccepted += spans.length;
    }
  }

  return NextResponse.json({
    partialSuccess: {},
    tracesAccepted,
    spansAccepted,
  });
}
