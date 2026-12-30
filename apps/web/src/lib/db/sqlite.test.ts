import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import {
  consumeRateLimit,
  estimateCostWithOverrides,
  getAllSettings,
  getDb,
  getDbPath,
  getDbStats,
  getSyncState,
  ingestTrace,
  openSqliteDatabase,
  pruneOldTraces,
  resetSqliteClient,
  updateSettings,
  upsertSyncState,
} from "./sqlite";

afterEach(() => {
  resetSqliteClient();
  delete process.env.HEXTRAIL_DB_PATH;
  delete process.env.HEXTRAIL_SQLITE_PATH;
});

function seedProject(db: DatabaseSync) {
  const now = new Date().toISOString();
  const userId = randomUUID();
  const projectId = randomUUID();
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(userId, `${userId}@example.test`, "hash", "Dev", now, now);
  db.prepare(
    `INSERT INTO hx_projects (id, owner_id, name, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(projectId, userId, "Local Agent", "Test project", now, now);
  return { userId, projectId };
}

describe("native SQLite backend", () => {
  it("resolves :memory: in test mode unless HEXTRAIL_DB_PATH is set", () => {
    delete process.env.HEXTRAIL_DB_PATH;
    expect(getDbPath()).toBe(":memory:");

    const custom = join(tmpdir(), "hextrail-custom-path.db");
    process.env.HEXTRAIL_DB_PATH = custom;
    expect(getDbPath()).toBe(custom);
  });

  it("migrates legacy hx_traces tables safely via ALTER TABLE", () => {
    const dir = mkdtempSync(join(tmpdir(), "hextrail-mig-"));
    const dbFile = join(dir, "legacy.db");
    try {
      const legacy = new DatabaseSync(dbFile);
      legacy.exec(`
        CREATE TABLE hx_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT, avatar_url TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE hx_projects (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE hx_traces (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, external_trace_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, environment TEXT, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
      `);
      legacy.close();

      const upgraded = openSqliteDatabase(dbFile);
      const cols = upgraded
        .prepare("PRAGMA table_info(hx_traces)")
        .all() as { name: string }[];
      const names = new Set(cols.map((c) => c.name));
      expect(names.has("provider")).toBe(true);
      expect(names.has("total_input_tokens")).toBe(true);
      expect(names.has("total_output_tokens")).toBe(true);
      expect(names.has("total_cache_read_tokens")).toBe(true);
      expect(names.has("total_cache_write_tokens")).toBe(true);
      expect(names.has("total_cost_usd")).toBe(true);
      expect(names.has("skills_used")).toBe(true);
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports idempotent ingest, running->final transition, and sync UPSERT", () => {
    const db = openSqliteDatabase(":memory:");
    const { projectId } = seedProject(db);
    const startedAt = new Date(Date.now() - 2000).toISOString();
    const endedAt = new Date(Date.now() - 500).toISOString();

    // 1. Insert running trace
    const first = ingestTrace(
      {
        projectId,
        externalTraceId: "trc_live_1",
        name: "coding-session",
        status: "running",
        startedAt,
        endedAt: null,
        environment: "local",
        provider: "claude",
        metadata: { provider: "claude", skills: ["code-review"] },
        spans: [
          {
            externalSpanId: "spn_1",
            name: "llm.turn1",
            kind: "llm",
            status: "running",
            startedAt,
            attributes: { model: "claude-sonnet", inputTokens: 100, outputTokens: 20 },
          },
        ],
      },
      db,
    );
    expect(first.inserted).toBe(true);
    expect(first.updated).toBe(false);

    // 2. Finalizing a running trace with allowUpdate=false IS allowed
    const finished = ingestTrace(
      {
        projectId,
        externalTraceId: "trc_live_1",
        name: "coding-session",
        status: "ok",
        startedAt,
        endedAt,
        environment: "local",
        provider: "claude",
        metadata: { provider: "claude", skills: ["code-review"] },
        spans: [
          {
            externalSpanId: "spn_1",
            name: "llm.turn1",
            kind: "llm",
            status: "ok",
            startedAt,
            endedAt,
            attributes: {
              model: "claude-sonnet",
              inputTokens: 1000,
              outputTokens: 250,
              cacheReadTokens: 400,
              cacheWriteTokens: 120,
            },
          },
        ],
        allowUpdate: false,
      },
      db,
    );
    expect(finished.traceId).toBe(first.traceId);
    expect(finished.inserted).toBe(false);
    expect(finished.updated).toBe(true);

    // 3. Re-submitting an already-final trace with allowUpdate=false is a no-op
    const dup = ingestTrace(
      {
        projectId,
        externalTraceId: "trc_live_1",
        name: "should-not-overwrite",
        status: "error",
        startedAt,
        endedAt,
        spans: [],
        allowUpdate: false,
      },
      db,
    );
    expect(dup.inserted).toBe(false);
    expect(dup.updated).toBe(false);

    // 4. Local sync UPSERT (allowUpdate=true) updates trace and replaces spans atomically
    const upserted = ingestTrace(
      {
        projectId,
        externalTraceId: "trc_live_1",
        name: "coding-session-updated",
        status: "ok",
        startedAt,
        endedAt,
        provider: "claude",
        spans: [
          {
            externalSpanId: "spn_1",
            name: "llm.turn1",
            kind: "llm",
            status: "ok",
            startedAt,
            endedAt,
            attributes: { model: "claude-sonnet", inputTokens: 2000, outputTokens: 500 },
          },
          {
            externalSpanId: "spn_2",
            name: "tool.read_file",
            kind: "tool",
            status: "ok",
            startedAt,
            endedAt,
            attributes: { skill: "refactor" },
          },
        ],
        allowUpdate: true,
      },
      db,
    );
    expect(upserted.updated).toBe(true);

    const row = db
      .prepare(
        `SELECT name, provider, total_input_tokens, total_output_tokens, skills_used
         FROM hx_traces WHERE id = ?`,
      )
      .get(first.traceId) as {
      name: string;
      provider: string;
      total_input_tokens: number;
      total_output_tokens: number;
      skills_used: string;
    };
    expect(row.name).toBe("coding-session-updated");
    expect(row.provider).toBe("claude");
    expect(row.total_input_tokens).toBe(2000);
    expect(row.total_output_tokens).toBe(500);
    expect(JSON.parse(row.skills_used)).toContain("refactor");

    const stats = getDbStats(db);
    expect(stats.traceCount).toBe(1);
    expect(stats.spanCount).toBe(2);
    db.close();
  });

  it("persists settings, sync state, rate limits, and prunes old traces", () => {
    const db = getDb();
    const { projectId } = seedProject(db);

    const updated = updateSettings(
      {
        dailyBudgetUsd: 12.5,
        retentionDays: 14,
        customPricing: { "my-model": { inputPer1M: 1, outputPer1M: 2 } },
        providerLimitsUsd: {
          Claude: 3.5,
          codex: 0,
          broken: -2,
          ["__proto__"]: 10,
          constructor: 10,
          prototype: 10,
        },
      },
      db,
    );
    expect(updated.dailyBudgetUsd).toBe(12.5);
    expect(updated.retentionDays).toBe(14);
    expect(getAllSettings(db).customPricing["my-model"]?.outputPer1M).toBe(2);
    expect(getAllSettings(db).providerLimitsUsd).toEqual({ claude: 3.5 });

    upsertSyncState(
      {
        filePath: "/tmp/session.jsonl",
        provider: "codex",
        mtimeMs: 123456,
        fileSize: 987,
      },
      db,
    );
    expect(getSyncState("/tmp/session.jsonl", db)?.provider).toBe("codex");

    // Rate limit enforcement
    expect(consumeRateLimit("k1", 2, 60, db).allowed).toBe(true);
    expect(consumeRateLimit("k1", 2, 60, db).allowed).toBe(true);
    expect(consumeRateLimit("k1", 2, 60, db).allowed).toBe(false);

    // Retention pruning
    const oldStart = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recentStart = new Date(Date.now() - 60_000).toISOString();
    ingestTrace(
      {
        projectId,
        externalTraceId: "old_1",
        name: "old-agent",
        status: "ok",
        startedAt: oldStart,
        endedAt: oldStart,
        spans: [],
      },
      db,
    );
    ingestTrace(
      {
        projectId,
        externalTraceId: "new_1",
        name: "new-agent",
        status: "ok",
        startedAt: recentStart,
        endedAt: recentStart,
        spans: [],
      },
      db,
    );

    const deleted = pruneOldTraces(30, db);
    expect(deleted).toBe(1);
    expect(getDbStats(db).traceCount).toBe(1);
  });

  it("applies customPricing with cache tokens without double-counting and escapes regex patterns", () => {
    // 1M total input = 500k uncached + 400k cacheRead + 100k cacheWrite; 200k output
    const customPricing = {
      "gpt-4.1": {
        inputPer1M: 10,
        outputPer1M: 20,
        cacheReadPer1M: 1,
        cacheWritePer1M: 5,
      },
    };

    const customCost = estimateCostWithOverrides(
      "gpt-4.1-2026",
      1_000_000,
      200_000,
      400_000,
      100_000,
      null,
      customPricing,
    );
    // Expected: 0.5*10 + 0.2*20 + 0.4*1 + 0.1*5 = 5 + 4 + 0.4 + 0.5 = 9.9
    // (Double-counting would have charged 1.0*10 + 4 + 0.4 + 0.5 = 14.9)
    expect(customCost).toBeCloseTo(9.9, 6);

    // Escaped literal `.`: "gpt-4.1" must NOT match "gpt-4x1"
    const nonMatching = estimateCostWithOverrides(
      "gpt-4x1",
      1_000_000,
      0,
      0,
      0,
      null,
      customPricing,
    );
    expect(nonMatching).toBe(0);

    // Built-in fallback must pass cacheReadTokens & cacheWriteTokens
    // claude-sonnet-4: input $3/1M, output $15/1M, cacheRead $0.3/1M, cacheWrite $3.75/1M
    const fallbackWithCache = estimateCostWithOverrides(
      "claude-sonnet-4",
      1_000_000,
      0,
      800_000,
      0,
      null,
      {},
    );
    // 0.2*3 + 0.8*0.3 = 0.6 + 0.24 = 0.84 (instead of $3.00 without cache)
    expect(fallbackWithCache).toBeCloseTo(0.84, 6);
  });

  it("keeps the per-request cost of synced sessions unless a custom price applies", () => {
    const db = openSqliteDatabase(":memory:");
    const { projectId } = seedProject(db);
    const storedCost = (externalTraceId: string, allowUpdate: boolean) => {
      const at = new Date().toISOString();
      const { traceId } = ingestTrace(
        {
          projectId,
          externalTraceId,
          name: "synced",
          status: "ok",
          startedAt: at,
          endedAt: at,
          allowUpdate,
          spans: [
            {
              externalSpanId: "s1",
              name: "llm",
              kind: "llm",
              status: "ok",
              startedAt: at,
              endedAt: at,
              attributes: { model: "gpt-6.2-sol", inputTokens: 1_000_000, estimatedCostUsd: 3.5 },
            },
          ],
        },
        db,
      );
      const row = db
        .prepare(`SELECT total_cost_usd AS cost FROM hx_traces WHERE id = ?`)
        .get(traceId) as { cost: number };
      return row.cost;
    };

    expect(storedCost("synced", true)).toBeCloseTo(3.5, 6);
    expect(storedCost("api", false)).toBeCloseTo(2, 6); // Only local sync is trusted.
    updateSettings({ customPricing: { "GPT-6.2": { inputPer1M: 7, outputPer1M: 7 } } }, db);
    expect(storedCost("custom", true)).toBeCloseTo(7, 6);
  });

  it("merges metadata.skills and metadata.skillsUsed and scopes pruneOldTraces by userId", () => {
    const db = openSqliteDatabase(":memory:");
    const userA = seedProject(db);
    const userB = seedProject(db);

    const oldStart = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const recentStart = new Date(Date.now() - 60_000).toISOString();

    const { traceId } = ingestTrace(
      {
        projectId: userA.projectId,
        externalTraceId: "a_recent_skills",
        name: "skills-merge",
        status: "ok",
        startedAt: recentStart,
        endedAt: recentStart,
        metadata: {
          skills: ["hyperframes", "shared-skill"],
          skillsUsed: ["taste-skill", "shared-skill"],
        },
        spans: [],
      },
      db,
    );

    const row = db
      .prepare(`SELECT skills_used FROM hx_traces WHERE id = ?`)
      .get(traceId) as { skills_used: string };
    expect(JSON.parse(row.skills_used).sort()).toEqual([
      "hyperframes",
      "shared-skill",
      "taste-skill",
    ]);

    ingestTrace(
      {
        projectId: userA.projectId,
        externalTraceId: "a_old",
        name: "old-a",
        status: "ok",
        startedAt: oldStart,
        endedAt: oldStart,
        spans: [],
      },
      db,
    );
    ingestTrace(
      {
        projectId: userB.projectId,
        externalTraceId: "b_old",
        name: "old-b",
        status: "ok",
        startedAt: oldStart,
        endedAt: oldStart,
        spans: [],
      },
      db,
    );

    // Pruning as userA must only delete userA's old trace, never userB's.
    const deletedA = pruneOldTraces(30, { userId: userA.userId, db });
    expect(deletedA).toBe(1);

    const remainingIds = (
      db
        .prepare(`SELECT external_trace_id FROM hx_traces ORDER BY external_trace_id`)
        .all() as { external_trace_id: string }[]
    ).map((r) => r.external_trace_id);
    expect(remainingIds).toEqual(["a_recent_skills", "b_old"]);
    db.close();
  });
});
