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
    fn: (ctx: TraceContext) => Promise<TResult> | TResult,
    options?: SpanOptions<TResult>,
  ): Promise<TResult>;
  /** Merges extra fields into trace-level metadata. */
  setMetadata(metadata: Record<string, unknown>): void;
}

interface AsyncLocalStorageLike<T> {
  getStore(): T | undefined;
  run<R>(store: T, callback: () => R): R;
}

type AsyncLocalStorageCtor = new <T>() => AsyncLocalStorageLike<T>;
type AsyncHooksModule = { AsyncLocalStorage?: AsyncLocalStorageCtor };
type ActiveSpanStore = ReadonlyMap<symbol, string>;

interface ProcessLike {
  getBuiltinModule?: (id: string) => unknown;
  versions?: { node?: string };
}

let cachedAls: AsyncLocalStorageLike<ActiveSpanStore> | null | undefined;
let alsInitPromise: Promise<AsyncLocalStorageLike<ActiveSpanStore> | null> | undefined;

function tryCreateAlsSync(): AsyncLocalStorageLike<ActiveSpanStore> | null {
  try {
    const proc = (globalThis as { process?: ProcessLike }).process;
    const mod = proc?.getBuiltinModule?.("node:async_hooks") as AsyncHooksModule | undefined;
    if (typeof mod?.AsyncLocalStorage === "function") {
      return new mod.AsyncLocalStorage<ActiveSpanStore>();
    }
  } catch {
    // Runtime does not expose node:async_hooks via process.getBuiltinModule.
  }
  return null;
}

/**
 * Lazily resolves a single shared `AsyncLocalStorage` instance when running in
 * a Node-compatible runtime, without adding runtime dependencies or static
 * `node:*` imports that break edge/browser bundlers.
 */
async function getAsyncLocalStorage(): Promise<AsyncLocalStorageLike<ActiveSpanStore> | null> {
  if (cachedAls !== undefined) return cachedAls;

  const syncAls = tryCreateAlsSync();
  if (syncAls) {
    cachedAls = syncAls;
    return cachedAls;
  }

  if (!alsInitPromise) {
    alsInitPromise = (async () => {
      try {
        const proc = (globalThis as { process?: ProcessLike }).process;
        if (typeof proc?.versions?.node !== "string") {
          return null;
        }
        const specifier = ["node", "async_hooks"].join(":");
        const mod = (await import(
          /* webpackIgnore: true */ /* @vite-ignore */ specifier
        )) as AsyncHooksModule;
        if (typeof mod?.AsyncLocalStorage === "function") {
          return new mod.AsyncLocalStorage<ActiveSpanStore>();
        }
      } catch {
        // AsyncLocalStorage unavailable in this runtime (e.g. edge workers without nodejs_compat).
      }
      return null;
    })().then((instance) => {
      cachedAls = instance;
      return instance;
    });
  }

  return alsInitPromise;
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
  const traceToken = Symbol("hextrail.trace");
  const als = cachedAls !== undefined ? cachedAls : await getAsyncLocalStorage();

  let traceStatus: "ok" | "error" = "ok";

  const createContext = (boundParentSpanId?: string): TraceContext => ({
    traceId,
    setMetadata(extra) {
      Object.assign(metadata, extra);
    },
    span<TResult>(
      spanName: string,
      kind: SpanKind,
      stepFn: (ctx: TraceContext) => Promise<TResult> | TResult,
      spanOpts?: SpanOptions<TResult>,
    ): Promise<TResult> {
      const spanId = makeId("spn");
      const parentSpanId = boundParentSpanId ?? als?.getStore()?.get(traceToken);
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

      const childCtx = createContext(spanId);

      const execute = async (): Promise<TResult> => {
        try {
          const result = await stepFn(childCtx);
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
        }
      };

      if (als) {
        const nextStore = new Map(als.getStore());
        nextStore.set(traceToken, spanId);
        return als.run(nextStore, execute);
      }
      return execute();
    },
  });

  const ctx = createContext();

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
