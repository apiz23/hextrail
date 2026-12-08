import "server-only";

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/**
 * Local-first SQLite backend powered by Node's built-in `node:sqlite`.
 *
 * Zero external services, zero Docker, zero native compilation. Exposes a
 * Supabase-compatible query & RPC surface so the entire dashboard, auth,
 * API-key, rate-limit, and ingestion stack runs locally against a single
 * `.hextrail/hextrail.db` file (or `:memory:` in tests).
 */

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type DbResponse<T = unknown> = { data: T | null; error: DbError | null };

const JSON_COLUMNS = new Set(["metadata", "attributes", "error"]);

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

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
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES hx_projects(id) ON DELETE CASCADE,
  external_trace_id TEXT NOT NULL,
  name              TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('ok', 'error', 'running')),
  started_at        TEXT NOT NULL,
  ended_at          TEXT,
  environment       TEXT,
  metadata          TEXT NOT NULL DEFAULT '{}',
  created_at        TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS hx_rate_limits (
  key          TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  expires_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hx_rate_limits_expires_idx ON hx_rate_limits (expires_at);
`;

const ALLOWED_TABLES = new Set([
  "hx_users",
  "hx_sessions",
  "hx_projects",
  "hx_api_keys",
  "hx_traces",
  "hx_spans",
  "hx_rate_limits",
]);

function assertIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) {
    throw new Error(`Invalid SQL identifier: ${name}`);
  }
  return name;
}

function mapSqliteError(err: unknown): DbError {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("UNIQUE constraint failed")) {
    return { code: "23505", message: msg };
  }
  if (msg.includes("FOREIGN KEY constraint failed")) {
    return { code: "23503", message: msg };
  }
  if (msg.includes("CHECK constraint failed")) {
    return { code: "23514", message: msg };
  }
  return { code: "P0001", message: msg };
}

function toSqlValue(value: unknown, col?: string): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (col && JSON_COLUMNS.has(col) && typeof value === "object") {
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number") return value;
  return JSON.stringify(value);
}

function hydrateRow(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (JSON_COLUMNS.has(k) && typeof v === "string") {
      try {
        out[k] = JSON.parse(v);
      } catch {
        out[k] = v;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

interface ParsedSelect {
  columns: string[];
  relations: { table: string; spec: string }[];
}

function parseSelect(spec: string): ParsedSelect {
  const columns: string[] = [];
  const relations: { table: string; spec: string }[] = [];

  let depth = 0;
  let current = "";
  const parts: string[] = [];

  for (const ch of spec) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  for (const part of parts) {
    const rel = /^([a-z_][a-z0-9_]*)\((.*)\)$/i.exec(part);
    if (rel) {
      relations.push({ table: rel[1], spec: rel[2].trim() });
    } else if (part === "*") {
      columns.push("*");
    } else {
      columns.push(assertIdent(part));
    }
  }

  return { columns, relations };
}

function parseOrClause(expr: string, params: SQLInputValue[]): string {
  // Split top-level commas (outside parentheses).
  const branches: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of expr) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      branches.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) branches.push(current.trim());

  const sqlBranches = branches.map((branch) => {
    const andMatch = /^and\((.*)\)$/i.exec(branch);
    if (andMatch) {
      const subParts = andMatch[1].split(",").map((s) => s.trim());
      const subSql = subParts.map((p) => parseAtomicFilter(p, params));
      return `(${subSql.join(" AND ")})`;
    }
    return parseAtomicFilter(branch, params);
  });

  return `(${sqlBranches.join(" OR ")})`;
}

function parseAtomicFilter(token: string, params: SQLInputValue[]): string {
  const firstDot = token.indexOf(".");
  const secondDot = token.indexOf(".", firstDot + 1);
  if (firstDot === -1 || secondDot === -1) {
    throw new Error(`Unsupported PostgREST filter token: ${token}`);
  }
  const col = assertIdent(token.slice(0, firstDot));
  const op = token.slice(firstDot + 1, secondDot);
  const val = token.slice(secondDot + 1);

  switch (op) {
    case "eq":
      params.push(val);
      return `"${col}" = ?`;
    case "lt":
      params.push(val);
      return `"${col}" < ?`;
    case "lte":
      params.push(val);
      return `"${col}" <= ?`;
    case "gt":
      params.push(val);
      return `"${col}" > ?`;
    case "gte":
      params.push(val);
      return `"${col}" >= ?`;
    case "ilike":
      params.push(val.toLowerCase());
      return `LOWER("${col}") LIKE ?`;
    default:
      throw new Error(`Unsupported PostgREST filter operator: ${op}`);
  }
}

class SqliteQueryBuilder {
  private readonly db: DatabaseSync;
  private readonly table: string;
  private mode: "select" | "insert" | "update" | "delete" = "select";
  private selectSpec = "*";
  private insertRows: Row[] = [];
  private updatePatch: Row = {};
  private wheres: { sql: string; params: SQLInputValue[] }[] = [];
  private orders: string[] = [];
  private limitCount: number | null = null;
  private expectMode: "many" | "single" | "maybeSingle" = "many";

  constructor(db: DatabaseSync, table: string) {
    if (!ALLOWED_TABLES.has(table)) {
      throw new Error(`Unknown table: ${table}`);
    }
    this.db = db;
    this.table = table;
  }

  select(columns = "*") {
    this.selectSpec = columns;
    return this;
  }

  insert(values: Row | Row[]) {
    this.mode = "insert";
    this.insertRows = Array.isArray(values) ? values : [values];
    return this;
  }

  update(patch: Row) {
    this.mode = "update";
    this.updatePatch = patch;
    return this;
  }

  delete() {
    this.mode = "delete";
    return this;
  }

  eq(col: string, val: unknown) {
    const c = assertIdent(col);
    this.wheres.push({ sql: `"${c}" = ?`, params: [toSqlValue(val, c)] });
    return this;
  }

  is(col: string, val: null) {
    const c = assertIdent(col);
    if (val === null) {
      this.wheres.push({ sql: `"${c}" IS NULL`, params: [] });
    }
    return this;
  }

  in(col: string, vals: unknown[]) {
    const c = assertIdent(col);
    if (vals.length === 0) {
      this.wheres.push({ sql: "1 = 0", params: [] });
    } else {
      const placeholders = vals.map(() => "?").join(", ");
      this.wheres.push({
        sql: `"${c}" IN (${placeholders})`,
        params: vals.map((v) => toSqlValue(v, c)),
      });
    }
    return this;
  }

  gte(col: string, val: unknown) {
    const c = assertIdent(col);
    this.wheres.push({ sql: `"${c}" >= ?`, params: [toSqlValue(val, c)] });
    return this;
  }

  or(expr: string) {
    const params: SQLInputValue[] = [];
    const sql = parseOrClause(expr, params);
    this.wheres.push({ sql, params });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    const c = assertIdent(col);
    const dir = opts?.ascending === false ? "DESC" : "ASC";
    this.orders.push(`"${c}" ${dir}`);
    return this;
  }

  limit(n: number) {
    this.limitCount = n;
    return this;
  }

  single<T = Row>(): Promise<DbResponse<T>> {
    this.expectMode = "single";
    return Promise.resolve(this.execute() as DbResponse<T>);
  }

  maybeSingle<T = Row>(): Promise<DbResponse<T>> {
    this.expectMode = "maybeSingle";
    return Promise.resolve(this.execute() as DbResponse<T>);
  }

  then<TResult1 = DbResponse<Row[]>, TResult2 = never>(
    onfulfilled?: ((value: DbResponse<Row[]>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute() as DbResponse<Row[]>).then(
      onfulfilled,
      onrejected,
    );
  }

  private buildWhere(): { clause: string; params: SQLInputValue[] } {
    if (this.wheres.length === 0) return { clause: "", params: [] };
    return {
      clause: ` WHERE ${this.wheres.map((w) => w.sql).join(" AND ")}`,
      params: this.wheres.flatMap((w) => w.params),
    };
  }

  private attachRelations(
    rows: Row[],
    relations: { table: string; spec: string }[],
  ): Row[] {
    if (rows.length === 0 || relations.length === 0) return rows;

    return rows.map((row) => {
      const next: Row = { ...row };
      for (const rel of relations) {
        if (this.table === "hx_sessions" && rel.table === "hx_users") {
          const cols = parseSelect(rel.spec).columns.map((c) => `"${c}"`).join(", ");
          const user = this.db
            .prepare(`SELECT ${cols} FROM hx_users WHERE id = ?`)
            .get(row.user_id as string) as Row | undefined;
          next.hx_users = user ? hydrateRow(user) : null;
        } else if (this.table === "hx_projects" && rel.table === "hx_traces") {
          const cols = parseSelect(rel.spec).columns.map((c) => `"${c}"`).join(", ");
          const traces = this.db
            .prepare(`SELECT ${cols} FROM hx_traces WHERE project_id = ?`)
            .all(row.id as string) as Row[];
          next.hx_traces = traces.map(hydrateRow);
        } else if (this.table === "hx_traces" && rel.table === "hx_projects") {
          const cols = parseSelect(rel.spec).columns.map((c) => `"${c}"`).join(", ");
          const project = this.db
            .prepare(`SELECT ${cols} FROM hx_projects WHERE id = ?`)
            .get(row.project_id as string) as Row | undefined;
          next.hx_projects = project ? hydrateRow(project) : null;
        } else if (this.table === "hx_traces" && rel.table === "hx_spans") {
          if (rel.spec === "count") {
            const res = this.db
              .prepare(`SELECT COUNT(*) AS count FROM hx_spans WHERE trace_id = ?`)
              .get(row.id as string) as { count: number } | undefined;
            next.hx_spans = [{ count: Number(res?.count ?? 0) }];
          } else {
            const cols = parseSelect(rel.spec).columns.map((c) => `"${c}"`).join(", ");
            const spans = this.db
              .prepare(`SELECT ${cols} FROM hx_spans WHERE trace_id = ?`)
              .all(row.id as string) as Row[];
            next.hx_spans = spans.map(hydrateRow);
          }
        }
      }
      return next;
    });
  }

  private execute(): DbResponse<unknown> {
    try {
      if (this.mode === "select") {
        const parsed = parseSelect(this.selectSpec);
        const selectCols = new Set(parsed.columns);
        // Ensure foreign keys needed for nested relations are selected.
        if (parsed.relations.some((r) => r.table === "hx_users") && !selectCols.has("*")) {
          selectCols.add("user_id");
        }
        if (
          (parsed.relations.some((r) => r.table === "hx_traces") ||
            parsed.relations.some((r) => r.table === "hx_spans")) &&
          !selectCols.has("*")
        ) {
          selectCols.add("id");
        }
        if (
          parsed.relations.some((r) => r.table === "hx_projects") &&
          !selectCols.has("*")
        ) {
          selectCols.add("project_id");
        }

        const colSql = selectCols.has("*")
          ? "*"
          : Array.from(selectCols)
              .map((c) => `"${c}"`)
              .join(", ");
        const { clause, params } = this.buildWhere();
        const orderSql =
          this.orders.length > 0 ? ` ORDER BY ${this.orders.join(", ")}` : "";
        const limitSql =
          this.limitCount !== null ? ` LIMIT ${Math.max(0, Math.floor(this.limitCount))}` : "";

        const rawRows = this.db
          .prepare(`SELECT ${colSql} FROM "${this.table}"${clause}${orderSql}${limitSql}`)
          .all(...params) as Row[];
        const rows = this.attachRelations(
          rawRows.map(hydrateRow),
          parsed.relations,
        );

        if (this.expectMode === "single") {
          if (rows.length !== 1) {
            return { data: null, error: { code: "PGRST116", message: "Row not found" } };
          }
          return { data: rows[0], error: null };
        }
        if (this.expectMode === "maybeSingle") {
          return { data: rows[0] ?? null, error: null };
        }
        return { data: rows, error: null };
      }

      if (this.mode === "insert") {
        const now = new Date().toISOString();
        const inserted: Row[] = [];

        for (const rawRow of this.insertRows) {
          const row: Row = { ...rawRow };
          if (!row.id && this.table !== "hx_rate_limits") {
            row.id = randomUUID();
          }
          if (!row.created_at && this.table !== "hx_rate_limits") {
            row.created_at = now;
          }
          if (
            !row.updated_at &&
            (this.table === "hx_users" || this.table === "hx_projects")
          ) {
            row.updated_at = now;
          }

          const keys = Object.keys(row).map(assertIdent);
          const placeholders = keys.map(() => "?").join(", ");
          const vals = keys.map((k) => toSqlValue(row[k], k));

          this.db
            .prepare(
              `INSERT INTO "${this.table}" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${placeholders})`,
            )
            .run(...vals);

          if (row.id) {
            const parsed = parseSelect(this.selectSpec);
            const colSql =
              parsed.columns.length === 0 || parsed.columns.includes("*")
                ? "*"
                : parsed.columns.map((c) => `"${c}"`).join(", ");
            const created = this.db
              .prepare(`SELECT ${colSql} FROM "${this.table}" WHERE id = ?`)
              .get(row.id as string) as Row | undefined;
            if (created) inserted.push(hydrateRow(created));
          }
        }

        if (this.expectMode === "single") {
          return { data: inserted[0] ?? null, error: null };
        }
        if (this.expectMode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (this.mode === "update") {
        const patch: Row = { ...this.updatePatch };
        if (this.table === "hx_users" || this.table === "hx_projects") {
          patch.updated_at = new Date().toISOString();
        }
        const keys = Object.keys(patch).map(assertIdent);
        const setSql = keys.map((k) => `"${k}" = ?`).join(", ");
        const setParams = keys.map((k) => toSqlValue(patch[k], k));
        const { clause, params } = this.buildWhere();

        this.db
          .prepare(`UPDATE "${this.table}" SET ${setSql}${clause}`)
          .run(...setParams, ...params);

        return { data: null, error: null };
      }

      if (this.mode === "delete") {
        const { clause, params } = this.buildWhere();
        this.db
          .prepare(`DELETE FROM "${this.table}"${clause}`)
          .run(...params);
        return { data: null, error: null };
      }

      return { data: null, error: null };
    } catch (err) {
      return { data: null, error: mapSqliteError(err) };
    }
  }
}

export interface SqliteServiceClient {
  from: (table: string) => SqliteQueryBuilder;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<DbResponse<unknown>>;
  /** Direct handle for fast local analytics queries. */
  readonly rawDb: DatabaseSync;
}

export function createSqliteClient(dbPath: string): SqliteServiceClient {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);

  async function rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<DbResponse<unknown>> {
    try {
      if (fn === "hx_ingest_trace") {
        const now = new Date().toISOString();
        const projectId = String(args.p_project_id);
        const externalTraceId = String(args.p_external_trace_id);
        const name = String(args.p_name);
        const status = String(args.p_status);
        const startedAt = String(args.p_started_at);
        const endedAt = args.p_ended_at ? String(args.p_ended_at) : null;
        const environment = args.p_environment ? String(args.p_environment) : null;
        const metadata = JSON.stringify(args.p_metadata ?? {});
        const spans = Array.isArray(args.p_spans) ? (args.p_spans as Row[]) : [];

        db.exec("BEGIN IMMEDIATE");
        try {
          const existing = db
            .prepare(
              `SELECT id FROM hx_traces WHERE project_id = ? AND external_trace_id = ?`,
            )
            .get(projectId, externalTraceId) as { id: string } | undefined;

          if (existing) {
            db.exec("COMMIT");
            return {
              data: [{ trace_id: existing.id, inserted: false }],
              error: null,
            };
          }

          const traceId = randomUUID();
          db.prepare(
            `INSERT INTO hx_traces (
              id, project_id, external_trace_id, name, status,
              started_at, ended_at, environment, metadata, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            traceId,
            projectId,
            externalTraceId,
            name,
            status,
            startedAt,
            endedAt,
            environment,
            metadata,
            now,
          );

          const insertSpan = db.prepare(
            `INSERT INTO hx_spans (
              id, trace_id, external_span_id, parent_external_span_id,
              name, kind, status, started_at, ended_at, attributes, error, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );

          for (const s of spans) {
            insertSpan.run(
              randomUUID(),
              traceId,
              String(s.externalSpanId),
              s.parentExternalSpanId ? String(s.parentExternalSpanId) : null,
              String(s.name),
              String(s.kind),
              String(s.status),
              String(s.startedAt),
              s.endedAt ? String(s.endedAt) : null,
              JSON.stringify(s.attributes ?? {}),
              s.error ? JSON.stringify(s.error) : null,
              now,
            );
          }

          db.exec("COMMIT");
          return {
            data: [{ trace_id: traceId, inserted: true }],
            error: null,
          };
        } catch (innerErr) {
          db.exec("ROLLBACK");
          throw innerErr;
        }
      }

      if (fn === "hx_rate_limit_consume") {
        const key = String(args.p_key);
        const limit = Number(args.p_limit);
        const windowSeconds = Number(args.p_window_seconds);

        if (limit <= 0 || windowSeconds <= 0) {
          return {
            data: null,
            error: {
              code: "22023",
              message: "p_limit and p_window_seconds must be positive",
            },
          };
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
            const cutoff = new Date(nowMs - 3600_000).toISOString();
            db.prepare(`DELETE FROM hx_rate_limits WHERE expires_at < ?`).run(cutoff);
          }

          db.exec("COMMIT");

          const resetSeconds = Math.max(
            Math.ceil((Date.parse(expiresAt) - nowMs) / 1000),
            1,
          );
          return {
            data: [
              {
                allowed: count <= limit,
                remaining: Math.max(limit - count, 0),
                reset_seconds: resetSeconds,
              },
            ],
            error: null,
          };
        } catch (innerErr) {
          db.exec("ROLLBACK");
          throw innerErr;
        }
      }

      return {
        data: null,
        error: { code: "42883", message: `Unknown RPC: ${fn}` },
      };
    } catch (err) {
      return { data: null, error: mapSqliteError(err) };
    }
  }

  return {
    from: (table: string) => new SqliteQueryBuilder(db, table),
    rpc,
    rawDb: db,
  };
}

let cachedSqlite: SqliteServiceClient | null = null;

export function getDefaultSqlitePath(): string {
  if (process.env.HEXTRAIL_SQLITE_PATH) {
    return process.env.HEXTRAIL_SQLITE_PATH;
  }
  return resolve(process.cwd(), ".hextrail", "hextrail.db");
}

export function getSqliteClient(): SqliteServiceClient {
  if (!cachedSqlite) {
    cachedSqlite = createSqliteClient(getDefaultSqlitePath());
  }
  return cachedSqlite;
}
