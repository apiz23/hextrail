import "server-only";

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import {
  estimateSpanCostUsd,
  type CustomModelPrice as PricingCustomModelPrice,
} from "@/lib/queries/pricing";

/**
 * Direct local-first SQLite backend powered by Node 22+'s built-in `node:sqlite`.
 *
 * Zero external databases, zero Docker, zero native addons. Every query,
 * transaction, aggregate, rate limit, sync watermark, and setting lives in a
 * single local SQLite file (or `:memory:` during tests).
 */

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS hx_users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT NOT NULL,
  display_name   TEXT,
  avatar_url     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hx_sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES hx_users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hx_sessions_user_idx ON hx_sessions (user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS hx_projects (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES hx_users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hx_projects_owner_idx ON hx_projects (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS hx_api_keys (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES hx_projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL DEFAULT 'default' CHECK (length(name) BETWEEN 1 AND 100),
  key_hash     TEXT NOT NULL UNIQUE CHECK (length(key_hash) = 64),
  key_prefix   TEXT NOT NULL CHECK (length(key_prefix) BETWEEN 8 AND 16),
  last_used_at TEXT,
  revoked_at   TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hx_api_keys_project_idx ON hx_api_keys (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hx_api_keys_active_idx ON hx_api_keys (key_hash) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS hx_traces (
  id                       TEXT PRIMARY KEY,
  project_id               TEXT NOT NULL REFERENCES hx_projects(id) ON DELETE CASCADE,
  external_trace_id        TEXT NOT NULL,
  name                     TEXT NOT NULL,
  status                   TEXT NOT NULL CHECK (status IN ('ok', 'error', 'running')),
  started_at               TEXT NOT NULL,
  ended_at                 TEXT,
  environment              TEXT,
  metadata                 TEXT NOT NULL DEFAULT '{}',
  provider                 TEXT,
  total_input_tokens       INTEGER NOT NULL DEFAULT 0,
  total_output_tokens      INTEGER NOT NULL DEFAULT 0,
  total_cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  total_cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  total_cost_usd           REAL NOT NULL DEFAULT 0,
  skills_used              TEXT NOT NULL DEFAULT '[]',
  created_at               TEXT NOT NULL,
  UNIQUE (project_id, external_trace_id),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS hx_traces_project_started_idx ON hx_traces (project_id, started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS hx_traces_project_status_idx ON hx_traces (project_id, status);

CREATE TABLE IF NOT EXISTS hx_spans (
  id                      TEXT PRIMARY KEY,
  trace_id                TEXT NOT NULL REFERENCES hx_traces(id) ON DELETE CASCADE,
  external_span_id        TEXT NOT NULL,
  parent_external_span_id TEXT,
  name                    TEXT NOT NULL,
  kind                    TEXT NOT NULL CHECK (kind IN ('agent', 'llm', 'tool', 'retriever', 'chain', 'custom')),
  status                  TEXT NOT NULL CHECK (status IN ('ok', 'error', 'running')),
  started_at              TEXT NOT NULL,
  ended_at                TEXT,
  attributes              TEXT NOT NULL DEFAULT '{}',
  error                   TEXT,
  created_at              TEXT NOT NULL,
  UNIQUE (trace_id, external_span_id),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS hx_spans_trace_started_idx ON hx_spans (trace_id, started_at, id);
CREATE INDEX IF NOT EXISTS hx_spans_kind_idx ON hx_spans (kind);

CREATE TABLE IF NOT EXISTS hx_rate_limits (
  key          TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  expires_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hx_rate_limits_expires_idx ON hx_rate_limits (expires_at);

CREATE TABLE IF NOT EXISTS hx_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hx_sync_state (
  file_path      TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  mtime_ms       REAL NOT NULL,
  file_size      INTEGER NOT NULL,
  last_synced_at TEXT NOT NULL
);
`;

const TRACE_MIGRATION_COLUMNS: readonly { name: string; ddl: string }[] = [
  { name: "provider", ddl: "ALTER TABLE hx_traces ADD COLUMN provider TEXT" },
  {
    name: "total_input_tokens",
    ddl: "ALTER TABLE hx_traces ADD COLUMN total_input_tokens INTEGER NOT NULL DEFAULT 0",
  },
  {
    name: "total_output_tokens",
    ddl: "ALTER TABLE hx_traces ADD COLUMN total_output_tokens INTEGER NOT NULL DEFAULT 0",
  },
  {
    name: "total_cache_read_tokens",
    ddl: "ALTER TABLE hx_traces ADD COLUMN total_cache_read_tokens INTEGER NOT NULL DEFAULT 0",
  },
  {
    name: "total_cache_write_tokens",
    ddl: "ALTER TABLE hx_traces ADD COLUMN total_cache_write_tokens INTEGER NOT NULL DEFAULT 0",
  },
  {
    name: "total_cost_usd",
    ddl: "ALTER TABLE hx_traces ADD COLUMN total_cost_usd REAL NOT NULL DEFAULT 0",
  },
  {
    name: "skills_used",
    ddl: "ALTER TABLE hx_traces ADD COLUMN skills_used TEXT NOT NULL DEFAULT '[]'",
  },
];

function migrateSchema(db: DatabaseSync): void {
  const columns = db
    .prepare("PRAGMA table_info(hx_traces)")
    .all() as { name: string }[];
  const existing = new Set(columns.map((c) => c.name));

  for (const col of TRACE_MIGRATION_COLUMNS) {
    if (!existing.has(col.name)) {
      db.exec(col.ddl);
    }
  }

  db.exec(
    "CREATE INDEX IF NOT EXISTS hx_traces_project_provider_idx ON hx_traces (project_id, provider);",
  );
}

export class DbConstraintError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DbConstraintError";
    this.code = code;
  }
}

export function mapSqliteConstraintError(err: unknown): Error {
  if (err instanceof DbConstraintError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("UNIQUE constraint failed")) {
    return new DbConstraintError("23505", msg);
  }
  if (msg.includes("FOREIGN KEY constraint failed")) {
    return new DbConstraintError("23503", msg);
  }
  if (msg.includes("CHECK constraint failed")) {
    return new DbConstraintError("23514", msg);
  }
  return err instanceof Error ? err : new Error(msg);
}

export function isUniqueConstraintError(err: unknown): boolean {
  if (err instanceof DbConstraintError) return err.code === "23505";
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed");
}

export function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") {
    return raw !== null && raw !== undefined ? (raw as T) : fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getDbPath(): string {
  const explicit =
    process.env.HEXTRAIL_DB_PATH?.trim() ||
    process.env.HEXTRAIL_SQLITE_PATH?.trim();
  if (explicit) {
    return explicit === ":memory:" ? ":memory:" : resolve(explicit);
  }
  if (process.env.NODE_ENV === "test") {
    return ":memory:";
  }
  const cwdCandidate = resolve(process.cwd(), ".hextrail", "hextrail.db");
  if (existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  return join(homedir(), ".hextrail", "hextrail.db");
}

export function openSqliteDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);
  migrateSchema(db);
  return db;
}

let cachedDb: DatabaseSync | null = null;
let cachedDbPath: string | null = null;

export function getDb(): DatabaseSync {
  const targetPath = getDbPath();
  if (cachedDb && cachedDbPath === targetPath) {
    return cachedDb;
  }
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors when switching paths.
    }
    cachedDb = null;
  }
  cachedDb = openSqliteDatabase(targetPath);
  cachedDbPath = targetPath;
  return cachedDb;
}

export function resetSqliteClient(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore already-closed handles in tests.
    }
  }
  cachedDb = null;
  cachedDbPath = null;
}

export interface DbStats {
  path: string;
  sizeBytes: number;
  traceCount: number;
  spanCount: number;
}

export function getDbStats(db: DatabaseSync = getDb()): DbStats {
  const path = cachedDb === db && cachedDbPath ? cachedDbPath : getDbPath();
  let sizeBytes = 0;
  if (path !== ":memory:" && existsSync(path)) {
    try {
      sizeBytes = statSync(path).size;
    } catch {
      sizeBytes = 0;
    }
  }
  const traceRow = db
    .prepare("SELECT COUNT(*) AS count FROM hx_traces")
    .get() as { count: number } | undefined;
  const spanRow = db
    .prepare("SELECT COUNT(*) AS count FROM hx_spans")
    .get() as { count: number } | undefined;

  return {
    path,
    sizeBytes,
    traceCount: Number(traceRow?.count ?? 0),
    spanCount: Number(spanRow?.count ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Settings persistence (`hx_settings`)
// ---------------------------------------------------------------------------

export interface CustomModelPrice {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
}

export interface LocalSettings {
  dailyBudgetUsd: number;
  retentionDays: number;
  customPricing: Record<string, CustomModelPrice>;
  /** Optional daily spend cap per provider, keyed by provider id. */
  providerLimitsUsd: Record<string, number>;
}

export const DEFAULT_SETTINGS: LocalSettings = {
  dailyBudgetUsd: 5,
  retentionDays: 30,
  customPricing: {},
  providerLimitsUsd: {},
};

export function getSetting<T = unknown>(
  key: string,
  db: DatabaseSync = getDb(),
): T | null {
  const row = db
    .prepare("SELECT value FROM hx_settings WHERE key = ?")
    .get(key) as { value: string } | undefined;
  if (!row) return null;
  return parseJsonSafe<T | null>(row.value, null);
}

export function setSetting(
  key: string,
  value: unknown,
  db: DatabaseSync = getDb(),
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO hx_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), now);
}

export function getAllSettings(db: DatabaseSync = getDb()): LocalSettings {
  const rows = db
    .prepare("SELECT key, value FROM hx_settings")
    .all() as { key: string; value: string }[];

  const map = new Map<string, unknown>();
  for (const row of rows) {
    map.set(row.key, parseJsonSafe<unknown>(row.value, null));
  }

  const budget = map.get("dailyBudgetUsd");
  const retention = map.get("retentionDays");
  const pricing = map.get("customPricing");
  const providerLimits = map.get("providerLimitsUsd");

  return {
    dailyBudgetUsd:
      typeof budget === "number" && Number.isFinite(budget) && budget > 0
        ? budget
        : DEFAULT_SETTINGS.dailyBudgetUsd,
    retentionDays:
      typeof retention === "number" && Number.isFinite(retention) && retention >= 1
        ? Math.floor(retention)
        : DEFAULT_SETTINGS.retentionDays,
    customPricing:
      pricing && typeof pricing === "object" && !Array.isArray(pricing)
        ? (pricing as Record<string, CustomModelPrice>)
        : {},
    providerLimitsUsd: sanitizeProviderLimits(providerLimits),
  };
}

const FORBIDDEN_LIMIT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Keep only `{ provider: positive finite dollars }` entries. */
function sanitizeProviderLimits(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const limits = new Map<string, number>();
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey.trim().toLowerCase();
    if (!key || key.length > 60 || FORBIDDEN_LIMIT_KEYS.has(key)) continue;
    if (typeof rawValue !== "number" || !Number.isFinite(rawValue) || rawValue <= 0) {
      continue;
    }
    limits.set(key, Math.round(rawValue * 100) / 100);
  }
  return Object.fromEntries(limits);
}

export function updateSettings(
  patch: Partial<LocalSettings>,
  db: DatabaseSync = getDb(),
): LocalSettings {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (patch.dailyBudgetUsd !== undefined) {
      setSetting("dailyBudgetUsd", patch.dailyBudgetUsd, db);
    }
    if (patch.retentionDays !== undefined) {
      setSetting("retentionDays", Math.floor(patch.retentionDays), db);
    }
    if (patch.customPricing !== undefined) {
      setSetting("customPricing", patch.customPricing, db);
    }
    if (patch.providerLimitsUsd !== undefined) {
      setSetting(
        "providerLimitsUsd",
        sanitizeProviderLimits(patch.providerLimitsUsd),
        db,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getAllSettings(db);
}

// ---------------------------------------------------------------------------
// Sync state persistence (`hx_sync_state`)
// ---------------------------------------------------------------------------

export interface SyncStateEntry {
  filePath: string;
  provider: string;
  mtimeMs: number;
  fileSize: number;
  lastSyncedAt: string;
}

export function getSyncState(
  filePath: string,
  db: DatabaseSync = getDb(),
): SyncStateEntry | null {
  const row = db
    .prepare(
      `SELECT file_path, provider, mtime_ms, file_size, last_synced_at
       FROM hx_sync_state WHERE file_path = ?`,
    )
    .get(filePath) as
    | {
        file_path: string;
        provider: string;
        mtime_ms: number;
        file_size: number;
        last_synced_at: string;
      }
    | undefined;
  if (!row) return null;
  return {
    filePath: row.file_path,
    provider: row.provider,
    mtimeMs: Number(row.mtime_ms),
    fileSize: Number(row.file_size),
    lastSyncedAt: row.last_synced_at,
  };
}

export function upsertSyncState(
  entry: Omit<SyncStateEntry, "lastSyncedAt"> & { lastSyncedAt?: string },
  db: DatabaseSync = getDb(),
): void {
  const now = entry.lastSyncedAt ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO hx_sync_state (file_path, provider, mtime_ms, file_size, last_synced_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(file_path) DO UPDATE SET
       provider = excluded.provider,
       mtime_ms = excluded.mtime_ms,
       file_size = excluded.file_size,
       last_synced_at = excluded.last_synced_at`,
  ).run(entry.filePath, entry.provider, entry.mtimeMs, entry.fileSize, now);
}

export function listSyncStates(db: DatabaseSync = getDb()): SyncStateEntry[] {
  const rows = db
    .prepare(
      `SELECT file_path, provider, mtime_ms, file_size, last_synced_at
       FROM hx_sync_state ORDER BY last_synced_at DESC`,
    )
    .all() as {
      file_path: string;
      provider: string;
      mtime_ms: number;
      file_size: number;
      last_synced_at: string;
    }[];

  return rows.map((row) => ({
    filePath: row.file_path,
    provider: row.provider,
    mtimeMs: Number(row.mtime_ms),
    fileSize: Number(row.file_size),
    lastSyncedAt: row.last_synced_at,
  }));
}

// ---------------------------------------------------------------------------
// Token/cost/skill summary helpers for trace ingestion
// ---------------------------------------------------------------------------

function readNonNegativeNumber(
  obj: Record<string, unknown>,
  keys: readonly string[],
): number {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return 0;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function estimateCostWithOverrides(
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  explicitCostUsd: number | null,
  customPricing: Record<string, CustomModelPrice>,
): number {
  const customRates: PricingCustomModelPrice[] = Object.entries(customPricing)
    .filter(([pattern]) => pattern.trim().length > 0)
    .sort(([a], [b]) => b.trim().length - a.trim().length)
    .map(([pattern, rates]) => ({
      label: pattern,
      pattern: escapeRegex(pattern.trim()),
      inputPer1M: rates.inputPer1M,
      outputPer1M: rates.outputPer1M,
      ...(typeof rates.cacheReadPer1M === "number"
        ? { cacheReadPer1M: rates.cacheReadPer1M }
        : {}),
      ...(typeof rates.cacheWritePer1M === "number"
        ? { cacheWritePer1M: rates.cacheWritePer1M }
        : {}),
    }));

  return estimateSpanCostUsd(
    model,
    inputTokens,
    outputTokens,
    explicitCostUsd,
    cacheReadTokens,
    cacheWriteTokens,
    customRates.length > 0 ? customRates : undefined,
  );
}

/**
 * Cost that local sync stored on a span, or null when it does not apply.
 *
 * Sync prices every request on its own (prompt length, cache duration). A span
 * can sum many requests, so its token totals alone cannot give that cost. A
 * custom price wins over it.
 */
export function readSyncedCost(
  attrs: Record<string, unknown>,
  model: string | null,
  customPricing: Record<string, CustomModelPrice>,
): number | null {
  const cost = attrs.estimatedCostUsd;
  return typeof cost === "number" &&
    Number.isFinite(cost) &&
    cost >= 0 &&
    !hasCustomPrice(model, customPricing)
    ? cost
    : null;
}

function hasCustomPrice(
  model: string | null,
  customPricing: Record<string, CustomModelPrice>,
): boolean {
  const name = model?.toLowerCase();
  return (
    name !== undefined &&
    Object.keys(customPricing).some((pattern) => {
      const needle = pattern.trim().toLowerCase();
      return needle.length > 0 && name.includes(needle);
    })
  );
}

function extractTraceSummaries(
  params: IngestTraceParams,
  customPricing: Record<string, CustomModelPrice>,
) {
  const metadata = params.metadata ?? {};
  let provider: string | null =
    typeof params.provider === "string" && params.provider.trim()
      ? params.provider.trim()
      : typeof metadata.provider === "string" && metadata.provider.trim()
        ? metadata.provider.trim()
        : null;

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;
  const skills = new Set<string>();

  if (typeof metadata.skill === "string" && metadata.skill.trim()) {
    skills.add(metadata.skill.trim());
  }
  if (Array.isArray(metadata.skills)) {
    for (const s of metadata.skills) {
      if (typeof s === "string" && s.trim()) skills.add(s.trim());
    }
  }
  if (Array.isArray(metadata.skillsUsed)) {
    for (const s of metadata.skillsUsed) {
      if (typeof s === "string" && s.trim()) skills.add(s.trim());
    }
  }

  for (const span of params.spans) {
    const attrs =
      span.attributes && typeof span.attributes === "object"
        ? span.attributes
        : {};

    if (!provider && typeof attrs.provider === "string" && attrs.provider.trim()) {
      provider = attrs.provider.trim();
    }

    if (typeof attrs.skill === "string" && attrs.skill.trim()) {
      skills.add(attrs.skill.trim());
    }
    if (Array.isArray(attrs.skills)) {
      for (const s of attrs.skills) {
        if (typeof s === "string" && s.trim()) skills.add(s.trim());
      }
    }

    const inputTokens = readNonNegativeNumber(attrs, [
      "inputTokens",
      "input_tokens",
      "promptTokens",
      "prompt_tokens",
    ]);
    const outputTokens = readNonNegativeNumber(attrs, [
      "outputTokens",
      "output_tokens",
      "completionTokens",
      "completion_tokens",
    ]);
    const cacheReadTokens = readNonNegativeNumber(attrs, [
      "cacheReadTokens",
      "cache_read_tokens",
      "cache_read_input_tokens",
      "cachedTokens",
      "cached_tokens",
    ]);
    const cacheWriteTokens = readNonNegativeNumber(attrs, [
      "cacheWriteTokens",
      "cache_write_tokens",
      "cache_creation_input_tokens",
      "cache_creation_tokens",
    ]);
    const model =
      typeof attrs.model === "string" && attrs.model.trim()
        ? attrs.model.trim()
        : null;
    const explicitCost =
      typeof attrs.costUsd === "number"
        ? attrs.costUsd
        : typeof attrs.cost_usd === "number"
          ? attrs.cost_usd
          : null;
    const syncedCost = params.allowUpdate
      ? readSyncedCost(attrs, model, customPricing)
      : null;

    totalInputTokens += Math.round(inputTokens);
    totalOutputTokens += Math.round(outputTokens);
    totalCacheReadTokens += Math.round(cacheReadTokens);
    totalCacheWriteTokens += Math.round(cacheWriteTokens);
    totalCostUsd += estimateCostWithOverrides(
      model,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      explicitCost ?? syncedCost,
      customPricing,
    );
  }

  return {
    provider,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalCostUsd,
    skillsUsed: JSON.stringify(Array.from(skills)),
  };
}

// ---------------------------------------------------------------------------
// Atomic trace ingestion (insert / running->final update / sync upsert)
// ---------------------------------------------------------------------------

export interface IngestSpanInput {
  externalSpanId: string;
  parentExternalSpanId?: string | null;
  name: string;
  kind: string;
  status: string;
  startedAt: string;
  endedAt?: string | null;
  attributes?: Record<string, unknown>;
  error?: Record<string, unknown> | null;
}

export interface IngestTraceParams {
  projectId: string;
  externalTraceId: string;
  name: string;
  status: string;
  startedAt: string;
  endedAt?: string | null;
  environment?: string | null;
  provider?: string | null;
  metadata?: Record<string, unknown>;
  spans: readonly IngestSpanInput[];
  /**
   * When `true` (used by local session sync), existing traces with the same
   * `(projectId, externalTraceId)` are updated and their spans replaced
   * atomically.
   *
   * When `false` (default for `POST /api/v1/traces`), duplicates are no-ops
   * EXCEPT when an existing `'running'` trace transitions to `'ok'` or
   * `'error'`.
   */
  allowUpdate?: boolean;
}

export interface IngestTraceResult {
  traceId: string;
  inserted: boolean;
  updated: boolean;
}

export function ingestTrace(
  params: IngestTraceParams,
  db: DatabaseSync = getDb(),
): IngestTraceResult {
  const now = new Date().toISOString();
  const metadataJson = JSON.stringify(params.metadata ?? {});
  const customPricing = getAllSettings(db).customPricing;
  const summary = extractTraceSummaries(params, customPricing);

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare(
        `SELECT id, status FROM hx_traces WHERE project_id = ? AND external_trace_id = ?`,
      )
      .get(params.projectId, params.externalTraceId) as
      | { id: string; status: string }
      | undefined;

    const insertSpan = db.prepare(
      `INSERT INTO hx_spans (
        id, trace_id, external_span_id, parent_external_span_id,
        name, kind, status, started_at, ended_at, attributes, error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    if (existing) {
      const canFinishRunning =
        existing.status === "running" &&
        (params.status === "ok" || params.status === "error");

      if (!params.allowUpdate && !canFinishRunning) {
        db.exec("COMMIT");
        return { traceId: existing.id, inserted: false, updated: false };
      }

      db.prepare(
        `UPDATE hx_traces
         SET name = ?,
             status = ?,
             started_at = ?,
             ended_at = ?,
             environment = ?,
             metadata = ?,
             provider = ?,
             total_input_tokens = ?,
             total_output_tokens = ?,
             total_cache_read_tokens = ?,
             total_cache_write_tokens = ?,
             total_cost_usd = ?,
             skills_used = ?
         WHERE id = ?`,
      ).run(
        params.name,
        params.status,
        params.startedAt,
        params.endedAt ?? null,
        params.environment ?? null,
        metadataJson,
        summary.provider,
        summary.totalInputTokens,
        summary.totalOutputTokens,
        summary.totalCacheReadTokens,
        summary.totalCacheWriteTokens,
        summary.totalCostUsd,
        summary.skillsUsed,
        existing.id,
      );

      db.prepare(`DELETE FROM hx_spans WHERE trace_id = ?`).run(existing.id);

      for (const s of params.spans) {
        insertSpan.run(
          randomUUID(),
          existing.id,
          s.externalSpanId,
          s.parentExternalSpanId ?? null,
          s.name,
          s.kind,
          s.status,
          s.startedAt,
          s.endedAt ?? null,
          JSON.stringify(s.attributes ?? {}),
          s.error ? JSON.stringify(s.error) : null,
          now,
        );
      }

      db.exec("COMMIT");
      return { traceId: existing.id, inserted: false, updated: true };
    }

    const traceId = randomUUID();
    db.prepare(
      `INSERT INTO hx_traces (
        id, project_id, external_trace_id, name, status,
        started_at, ended_at, environment, metadata,
        provider, total_input_tokens, total_output_tokens,
        total_cache_read_tokens, total_cache_write_tokens,
        total_cost_usd, skills_used, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      traceId,
      params.projectId,
      params.externalTraceId,
      params.name,
      params.status,
      params.startedAt,
      params.endedAt ?? null,
      params.environment ?? null,
      metadataJson,
      summary.provider,
      summary.totalInputTokens,
      summary.totalOutputTokens,
      summary.totalCacheReadTokens,
      summary.totalCacheWriteTokens,
      summary.totalCostUsd,
      summary.skillsUsed,
      now,
    );

    for (const s of params.spans) {
      insertSpan.run(
        randomUUID(),
        traceId,
        s.externalSpanId,
        s.parentExternalSpanId ?? null,
        s.name,
        s.kind,
        s.status,
        s.startedAt,
        s.endedAt ?? null,
        JSON.stringify(s.attributes ?? {}),
        s.error ? JSON.stringify(s.error) : null,
        now,
      );
    }

    db.exec("COMMIT");
    return { traceId, inserted: true, updated: false };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Already rolled back.
    }
    throw mapSqliteConstraintError(err);
  }
}

// ---------------------------------------------------------------------------
// Atomic SQLite rate limiting
// ---------------------------------------------------------------------------

export interface ConsumeRateLimitResult {
  allowed: boolean;
  remaining: number;
  resetSeconds: number;
}

export function consumeRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  db: DatabaseSync = getDb(),
): ConsumeRateLimitResult {
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    throw new Error("limit and windowSeconds must be positive numbers");
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextExpiresIso = new Date(nowMs + windowSeconds * 1000).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare(`SELECT count, expires_at FROM hx_rate_limits WHERE key = ?`)
      .get(key) as { count: number; expires_at: string } | undefined;

    let count: number;
    let expiresAt: string;

    if (!existing || Date.parse(existing.expires_at) <= nowMs) {
      count = 1;
      expiresAt = nextExpiresIso;
      db.prepare(
        `INSERT INTO hx_rate_limits (key, window_start, count, expires_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           window_start = excluded.window_start,
           count = 1,
           expires_at = excluded.expires_at`,
      ).run(key, nowIso, expiresAt);
    } else {
      count = existing.count + 1;
      expiresAt = existing.expires_at;
      db.prepare(`UPDATE hx_rate_limits SET count = ? WHERE key = ?`).run(
        count,
        key,
      );
    }

    if (Math.random() < 0.01) {
      const cutoff = new Date(nowMs - 3_600_000).toISOString();
      db.prepare(`DELETE FROM hx_rate_limits WHERE expires_at < ?`).run(cutoff);
    }

    db.exec("COMMIT");

    const resetSeconds = Math.max(
      Math.ceil((Date.parse(expiresAt) - nowMs) / 1000),
      1,
    );
    return {
      allowed: count <= limit,
      remaining: Math.max(limit - count, 0),
      resetSeconds,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors.
    }
    throw mapSqliteConstraintError(err);
  }
}

// ---------------------------------------------------------------------------
// Retention pruning
// ---------------------------------------------------------------------------

/**
 * Deletes traces older than `retentionDays` (cascades to spans) and returns deleted count.
 * When `userId` is provided, only deletes traces in projects owned by that user.
 */
export function pruneOldTraces(
  retentionDays: number,
  dbOrOptions?: DatabaseSync | { userId?: string; db?: DatabaseSync },
  userIdArg?: string,
): number {
  if (!Number.isFinite(retentionDays) || retentionDays < 1) {
    throw new Error("retentionDays must be at least 1");
  }
  const isOptions =
    dbOrOptions !== undefined && !(dbOrOptions instanceof DatabaseSync);
  const db = isOptions
    ? (dbOrOptions.db ?? getDb())
    : (dbOrOptions ?? getDb());
  const userId = isOptions ? dbOrOptions.userId : userIdArg;

  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  if (userId) {
    const result = db
      .prepare(
        `DELETE FROM hx_traces
         WHERE started_at < ?
           AND project_id IN (SELECT id FROM hx_projects WHERE owner_id = ?)`,
      )
      .run(cutoff, userId);
    return Number(result.changes ?? 0);
  }
  const result = db
    .prepare(`DELETE FROM hx_traces WHERE started_at < ?`)
    .run(cutoff);
  return Number(result.changes ?? 0);
}

/** Builds a parameterized `IN (?, ?, ...)` placeholder list safely. */
export function sqlInPlaceholders(values: readonly SQLInputValue[]): string {
  return values.map(() => "?").join(", ");
}
