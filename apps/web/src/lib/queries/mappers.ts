import { getDurationMs } from "@hextrail/sdk";

import type {
  SpanKind,
  TraceDetail,
  TraceListItem,
  TraceSpan,
  TraceSpanError,
  TraceStatus,
} from "@/lib/queries/types";
import { SPAN_KINDS } from "@/lib/queries/types";

/**
 * Database row -> view model.
 *
 * Normalises raw SQLite rows into UI view models in one place so components
 * never guess column names or crash on malformed JSON payloads.
 */

export interface TraceRow {
  id: string;
  project_id: string;
  external_trace_id: string;
  name: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  environment: string | null;
  metadata?: unknown;
  provider?: string | null;
  total_input_tokens?: number | null;
  total_output_tokens?: number | null;
  total_cache_read_tokens?: number | null;
  total_cache_write_tokens?: number | null;
  total_cost_usd?: number | null;
  skills_used?: unknown;
  project_name?: string | null;
  span_count?: number | null;
  hx_projects?: { name: string | null } | null;
  hx_spans?: { count: number }[] | null;
}

export interface SpanRow {
  id: string;
  external_span_id: string;
  parent_external_span_id: string | null;
  name: string;
  kind: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  attributes: unknown;
  error: unknown;
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Coerces an arbitrary value to a plain JSON object, defaulting to `{}`. */
export function asRecord(value: unknown): Record<string, unknown> {
  const parsed = parseMaybeJson(value);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function asStringArray(value: unknown): string[] {
  const parsed = parseMaybeJson(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** Maps a raw status string onto the known set, defaulting to "running". */
export function asTraceStatus(value: unknown): TraceStatus {
  if (value === "ok" || value === "error" || value === "running") return value;
  return "running";
}

/** Maps a raw span kind onto the known set, defaulting to "custom". */
export function asSpanKind(value: unknown): SpanKind {
  if (
    typeof value === "string" &&
    (SPAN_KINDS as readonly string[]).includes(value)
  ) {
    return value as SpanKind;
  }
  return "custom";
}

/**
 * Narrows the `error` JSON column.
 */
export function asSpanError(value: unknown): TraceSpanError | null {
  const record = asRecord(value);
  const name = record.name;
  const message = record.message;
  if (typeof name !== "string" || typeof message !== "string") return null;
  if (name === "" || message === "") return null;
  return { name, message };
}

/**
 * Duration in whole milliseconds.
 */
export function durationMs(
  startedAt: string,
  endedAt: string | null,
): number {
  if (!endedAt) return 0;
  try {
    return getDurationMs(startedAt, endedAt);
  } catch {
    return 0;
  }
}

function readSpanCount(row: TraceRow): number {
  if (typeof row.span_count === "number" && Number.isFinite(row.span_count)) {
    return row.span_count;
  }
  const embedded = row.hx_spans;
  if (!Array.isArray(embedded) || embedded.length === 0) return 0;
  const first = embedded[0];
  return typeof first?.count === "number" ? first.count : 0;
}

export function mapTraceRow(row: TraceRow): TraceListItem {
  const item: TraceListItem = {
    id: row.id,
    externalId: row.external_trace_id,
    projectId: row.project_id,
    projectName: row.project_name ?? row.hx_projects?.name ?? "Unknown project",
    name: row.name,
    status: asTraceStatus(row.status),
    environment: row.environment,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationMs: durationMs(row.started_at, row.ended_at),
    spanCount: readSpanCount(row),
  };

  if (row.provider !== undefined) item.provider = row.provider ?? null;
  if (typeof row.total_input_tokens === "number") {
    item.totalInputTokens = row.total_input_tokens;
  }
  if (typeof row.total_output_tokens === "number") {
    item.totalOutputTokens = row.total_output_tokens;
  }
  if (typeof row.total_cache_read_tokens === "number") {
    item.totalCacheReadTokens = row.total_cache_read_tokens;
  }
  if (typeof row.total_cache_write_tokens === "number") {
    item.totalCacheWriteTokens = row.total_cache_write_tokens;
  }
  if (typeof row.total_cost_usd === "number") {
    item.totalCostUsd = row.total_cost_usd;
  }
  if (row.skills_used !== undefined) {
    item.skillsUsed = asStringArray(row.skills_used);
  }

  return item;
}

export function mapSpanRow(row: SpanRow, traceStartedAt: string): TraceSpan {
  const startOffsetMs = Math.max(
    Date.parse(row.started_at) - Date.parse(traceStartedAt),
    0,
  );

  return {
    id: row.id,
    externalId: row.external_span_id,
    parentExternalId: row.parent_external_span_id,
    name: row.name,
    kind: asSpanKind(row.kind),
    status: asTraceStatus(row.status),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    startOffsetMs: Number.isFinite(startOffsetMs) ? startOffsetMs : 0,
    durationMs: durationMs(row.started_at, row.ended_at),
    attributes: asRecord(row.attributes),
    error: asSpanError(row.error),
  };
}

export function mapTraceDetail(
  row: TraceRow,
  spans: SpanRow[],
): TraceDetail {
  const base = mapTraceRow({ ...row, span_count: spans.length, hx_spans: null });
  const mapped = spans.map((span) => mapSpanRow(span, row.started_at));

  return {
    ...base,
    spanCount: mapped.length,
    metadata: asRecord(row.metadata),
    spans: mapped,
  };
}

/** Aggregates a trace list into the overview metrics. */
export function computeOverviewStats(
  traces: readonly TraceListItem[],
): {
  totalTraces: number;
  errorCount: number;
  errorRate: number;
  avgLatencyMs: number;
  activeProjects: number;
} {
  const totalTraces = traces.length;
  if (totalTraces === 0) {
    return {
      totalTraces: 0,
      errorCount: 0,
      errorRate: 0,
      avgLatencyMs: 0,
      activeProjects: 0,
    };
  }

  const errorCount = traces.filter((t) => t.status === "error").length;
  const ended = traces.filter((t) => t.endedAt !== null);
  const avgLatencyMs = ended.length
    ? Math.round(ended.reduce((sum, t) => sum + t.durationMs, 0) / ended.length)
    : 0;

  return {
    totalTraces,
    errorCount,
    errorRate: errorCount / totalTraces,
    avgLatencyMs,
    activeProjects: new Set(traces.map((t) => t.projectId)).size,
  };
}
