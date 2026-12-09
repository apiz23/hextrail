import { NextResponse, type NextRequest } from "next/server";

import { DbConstraintError, ingestTrace } from "@/lib/db";
import { authenticateApiKey, readBearerToken } from "@/lib/ingestion/auth";
import { rateLimitOptionsFromEnv } from "@/lib/ingestion/rate-limit";
import { resolveRateLimitStore } from "@/lib/ingestion/rate-limit-store";
import { redactRecord } from "@/lib/ingestion/redact";
import { ingestPayloadSchema } from "@/lib/ingestion/schema";

/** Ingestion bodies are small; reject anything larger before parsing. */
const MAX_BODY_BYTES = 1_000_000; // ~1 MB

/** Reused across requests within an instance; safe, the store is stateless. */
const rateLimitStore = resolveRateLimitStore();

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  // --- Authentication -----------------------------------------------------
  const token = readBearerToken(request.headers.get("authorization"));
  if (!token) {
    return jsonError(401, "unauthorized", "A bearer API key is required.");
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

  // --- Rate limit ---------------------------------------------------------
  const { limit, windowSeconds } = rateLimitOptionsFromEnv();
  try {
    const decision = await rateLimitStore.consume(
      `ingest:${project.apiKeyId}`,
      limit,
      windowSeconds,
    );

    if (!decision.allowed) {
      return NextResponse.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many requests. Retry after the window resets.",
          },
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(decision.retryAfterSeconds),
            "X-RateLimit-Limit": String(decision.limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(decision.retryAfterSeconds),
          },
        },
      );
    }
  } catch {
    return jsonError(
      503,
      "rate_limiter_unavailable",
      "Ingestion is temporarily unavailable.",
    );
  }

  // --- Request size -------------------------------------------------------
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return jsonError(413, "payload_too_large", "Payload exceeds the 1 MB limit.");
  }

  // --- Parse + validate ---------------------------------------------------
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return jsonError(400, "invalid_json", "Request body must be valid JSON.");
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonError(413, "payload_too_large", "Payload exceeds the 1 MB limit.");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return jsonError(400, "invalid_json", "Request body must be valid JSON.");
  }

  const parsed = ingestPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_payload",
          message: "The payload did not match the expected trace schema.",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      { status: 400 },
    );
  }

  const { trace, spans } = parsed.data;

  // --- Ownership ----------------------------------------------------------
  if (trace.projectId !== undefined && trace.projectId !== project.projectId) {
    return jsonError(
      403,
      "forbidden",
      "This API key is not authorized for the requested project.",
    );
  }

  // --- Atomic SQLite write ------------------------------------------------
  const provider =
    typeof trace.metadata?.provider === "string" && trace.metadata.provider.trim()
      ? trace.metadata.provider.trim()
      : "sdk";

  try {
    const result = ingestTrace({
      projectId: project.projectId,
      externalTraceId: trace.traceId,
      name: trace.name,
      status: trace.status,
      startedAt: trace.startedAt,
      endedAt: trace.endedAt ?? null,
      environment: trace.environment ?? null,
      provider,
      metadata: redactRecord(trace.metadata ?? {}),
      spans: spans.map((span) => ({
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
      allowUpdate: false,
    });

    return NextResponse.json(
      {
        traceId: result.traceId,
        externalTraceId: trace.traceId,
        spansAccepted: spans.length,
        duplicate: !result.inserted && !result.updated,
        ...(result.updated ? { updated: true } : {}),
      },
      { status: result.inserted ? 201 : 200 },
    );
  } catch (err) {
    if (
      err instanceof DbConstraintError &&
      (err.code === "23514" || err.code === "23503")
    ) {
      return jsonError(
        400,
        "invalid_payload",
        "The payload violated a database constraint.",
      );
    }
    return jsonError(500, "internal_error", "Failed to persist the trace.");
  }
}
