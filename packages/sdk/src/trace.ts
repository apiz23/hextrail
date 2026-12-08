import type { HextrailClient } from "./client.js";
import type { SpanKind, SpanRecord, TraceEnvelope } from "./index.js";

/**
 * Automatic tracing helper for AI agents.
 *
 * Wrap your agent function once with `traceAgent(client, name, fn)` and every
 * call automatically records timestamps, nested spans, token/cost attributes,
 * and errors, then flushes the trace in `finally` without breaking your app.
 */

export interface TraceAgentOptions {
  traceId?: string;
  environment?: string;
  metadata?: Record<string, unknown>;
  /** Called if sending the trace fails (defaults to swallowing so agents never crash). */
  onIngestError?: (error: unknown) => void;
}

export interface SpanOptions<TResult> {
  attributes?: Record<string, unknown>;
  /** Extract attributes from the step's return value (e.g. model, inputTokens, outputTokens, costUsd). */
  extractAttributes?: (result: TResult) => Record<string, unknown>;
}

export interface TraceContext {
  readonly traceId: string;
  /** Runs a child span, automatically timing it and capturing errors. */
  span<TResult>(
    name: string,
    kind: SpanKind,
    fn: () => Promise<TResult> | TResult,
    options?: SpanOptions<TResult>,
  ): Promise<TResult>;
  /** Merges extra fields into trace-level metadata. */
  setMetadata(metadata: Record<string, unknown>): void;
}

function makeId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

function toSpanError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name || "Error", message: err.message || "Unknown error" };
  }
  return { name: "Error", message: String(err) };
}

export async function traceAgent<T>(
  client: Pick<HextrailClient, "ingestTrace">,
  name: string,
  fn: (ctx: TraceContext) => Promise<T> | T,
  options: TraceAgentOptions = {},
): Promise<T> {
  const traceId = options.traceId ?? makeId("trc");
  const startedAt = new Date().toISOString();
  const spans: SpanRecord[] = [];
  const metadata: Record<string, unknown> = { ...(options.metadata ?? {}) };
  const parentStack: string[] = [];

  let traceStatus: "ok" | "error" = "ok";

  const ctx: TraceContext = {
    traceId,
    setMetadata(extra) {
      Object.assign(metadata, extra);
    },
    async span<TResult>(
      spanName: string,
      kind: SpanKind,
      stepFn: () => Promise<TResult> | TResult,
      spanOpts?: SpanOptions<TResult>,
    ): Promise<TResult> {
      const spanId = makeId("spn");
      const parentSpanId = parentStack[parentStack.length - 1];
      const spanStart = new Date().toISOString();
      const record: SpanRecord = {
        spanId,
        ...(parentSpanId ? { parentSpanId } : {}),
        name: spanName,
        kind,
        startedAt: spanStart,
        status: "running",
        attributes: { ...(spanOpts?.attributes ?? {}) },
      };
      spans.push(record);
      parentStack.push(spanId);

      try {
        const result = await stepFn();
        record.endedAt = new Date().toISOString();
        record.status = "ok";
        if (spanOpts?.extractAttributes) {
          record.attributes = {
            ...record.attributes,
            ...spanOpts.extractAttributes(result),
          };
        }
        return result;
      } catch (err) {
        record.endedAt = new Date().toISOString();
        record.status = "error";
        record.error = toSpanError(err);
        throw err;
      } finally {
        parentStack.pop();
      }
    },
  };

  try {
    return await fn(ctx);
  } catch (err) {
    traceStatus = "error";
    throw err;
  } finally {
    const endedAt = new Date().toISOString();
    const envelope: TraceEnvelope = {
      schemaVersion: 1,
      trace: {
        traceId,
        name,
        startedAt,
        endedAt,
        status: traceStatus,
        ...(options.environment ? { environment: options.environment } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      },
      spans,
    };

    try {
      await client.ingestTrace(envelope);
    } catch (ingestErr) {
      options.onIngestError?.(ingestErr);
    }
  }
}
