import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = resolve(HERE, "..");
const BIN_PATH = join(CLI_ROOT, "bin", "hextrail.mjs");

function runCli(args, options = {}) {
  return execFileSync(process.execPath, [BIN_PATH, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

test("--help prints subcommands and options", () => {
  const out = runCli(["--help"]);
  assert.match(out, /hextrail \[start\]/);
  assert.match(out, /hextrail stats/);
  assert.match(out, /hextrail skills/);
  assert.match(out, /hextrail sync/);
  assert.match(out, /--password/);
});

test("--version prints CLI version", () => {
  const out = runCli(["--version"]).trim();
  assert.equal(out, "0.1.0");
});

test("stats handles missing database gracefully", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hextrail-cli-missing-"));
  try {
    const missingDb = join(tempDir, "does-not-exist.db");
    const out = runCli(["stats", "--db", missingDb]);
    assert.match(out, /No Hextrail database yet/i);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("stats summarizes traces, tokens, cost, providers, and models from SQLite", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hextrail-cli-stats-"));
  try {
    const dbPath = join(tempDir, "hextrail.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE hx_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );
      CREATE TABLE hx_traces (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        external_trace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        environment TEXT,
        metadata TEXT NOT NULL DEFAULT '{}',
        provider TEXT,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        skills_used TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE TABLE hx_spans (
        id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL,
        external_span_id TEXT NOT NULL,
        parent_external_span_id TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        attributes TEXT NOT NULL DEFAULT '{}',
        error TEXT,
        created_at TEXT NOT NULL
      );
    `);

    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 45 * 86_400_000).toISOString();

    db.prepare(`INSERT INTO hx_projects (id, name) VALUES (?, ?)`).run(
      "proj_1",
      "Local AI Agents",
    );

    const insertTrace = db.prepare(`
      INSERT INTO hx_traces (
        id, project_id, external_trace_id, name, status, started_at, ended_at,
        provider, total_input_tokens, total_output_tokens, total_cache_read_tokens,
        total_cache_write_tokens, total_cost_usd, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertTrace.run(
      "trc_1",
      "proj_1",
      "ext_1",
      "claude-session",
      "ok",
      nowIso,
      nowIso,
      "claude",
      1200,
      300,
      500,
      100,
      0.025,
      nowIso,
    );
    insertTrace.run(
      "trc_2",
      "proj_1",
      "ext_2",
      "codex-session",
      "error",
      oldIso,
      oldIso,
      "codex",
      800,
      200,
      0,
      0,
      0.015,
      oldIso,
    );

    const insertSpan = db.prepare(`
      INSERT INTO hx_spans (
        id, trace_id, external_span_id, name, kind, status, started_at, ended_at, attributes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertSpan.run(
      "spn_1",
      "trc_1",
      "s1",
      "llm.turn",
      "llm",
      "ok",
      nowIso,
      nowIso,
      JSON.stringify({
        model: "claude-sonnet-4-20250514",
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 500,
      }),
      nowIso,
    );
    insertSpan.run(
      "spn_2",
      "trc_2",
      "s2",
      "llm.turn",
      "llm",
      "error",
      oldIso,
      oldIso,
      JSON.stringify({
        model: "gpt-5",
        inputTokens: 800,
        outputTokens: 200,
      }),
      oldIso,
    );
    db.close();

    const allOut = runCli(["stats", "--db", dbPath]);
    assert.match(allOut, /Traces:\s+2 \(ok: 1, error: 1, running: 0\)/);
    assert.match(allOut, /Input tokens:\s+2,000/);
    assert.match(allOut, /Output tokens:\s+500/);
    assert.match(allOut, /Cache read:\s+500/);
    assert.match(allOut, /Est\. cost:\s+\$0\.04/);
    assert.match(allOut, /claude/);
    assert.match(allOut, /codex/);
    assert.match(allOut, /claude-sonnet-4-20250514/);
    assert.match(allOut, /gpt-5/);

    const recentOut = runCli(["stats", "--db", dbPath, "--days", "7"]);
    assert.match(recentOut, /Last 7 day\(s\)/);
    assert.match(recentOut, /Traces:\s+1 \(ok: 1, error: 0, running: 0\)/);
    assert.match(recentOut, /claude-sonnet-4-20250514/);
    assert.doesNotMatch(recentOut, /gpt-5/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("skills scans local provider directories and reports drift and missing placements", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-home-"));
  const tempCwd = mkdtempSync(join(tmpdir(), "hextrail-cli-cwd-"));
  try {
    const claudeSkillDir = join(tempHome, ".claude", "skills", "shared-skill");
    const codexSkillDir = join(tempHome, ".codex", "skills", "shared-skill");
    const claudeOnlyDir = join(tempHome, ".claude", "skills", "claude-only");

    mkdirSync(claudeSkillDir, { recursive: true });
    mkdirSync(codexSkillDir, { recursive: true });
    mkdirSync(claudeOnlyDir, { recursive: true });

    writeFileSync(
      join(claudeSkillDir, "SKILL.md"),
      "---\nname: shared-skill\ndescription: Shared skill\n---\nVersion A instructions.\n",
      "utf8",
    );
    writeFileSync(
      join(codexSkillDir, "SKILL.md"),
      "---\nname: shared-skill\ndescription: Shared skill\n---\nVersion B drifted instructions.\n",
      "utf8",
    );
    writeFileSync(
      join(claudeOnlyDir, "SKILL.md"),
      "---\nname: claude-only\ndescription: Only on Claude\n---\nClaude specific.\n",
      "utf8",
    );

    const out = runCli(["skills"], {
      cwd: tempCwd,
      env: {
        ...process.env,
        HOME: tempHome,
        USERPROFILE: tempHome,
      },
    });

    assert.match(out, /Claude Code\s+detected\s+2/);
    assert.match(out, /Codex\s+detected\s+1/);
    assert.match(out, /Detected providers:\s+2/);
    assert.match(out, /Unique skills:\s+2/);
    assert.match(out, /Drifted skills:\s+1/);
    assert.match(out, /Missing placements:\s+1/);
    assert.match(out, /shared-skill.*DRIFT/);
    assert.match(out, /claude-only.*codex/);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempCwd, { recursive: true, force: true });
  }
});

test("stats preserves :memory: DB path from flag and HEXTRAIL_DB_PATH env", () => {
  const outFlag = runCli(["stats", "--db", ":memory:"]);
  assert.match(outFlag, /Database at :memory: has no Hextrail traces yet\./);

  const outEnv = runCli(["stats"], {
    env: {
      ...process.env,
      HEXTRAIL_DB_PATH: ":memory:",
    },
  });
  assert.match(outEnv, /Database at :memory: has no Hextrail traces yet\./);
});

const WIDGET_KEYS = [
  "generatedAt",
  "window",
  "projectId",
  "currency",
  "costUsd",
  "todayCostUsd",
  "tokens",
  "cacheHitPct",
  "traces",
  "burnUsdPerHour",
  "budget",
  "topModel",
  "topProvider",
  "comparison",
  "series",
  "providers",
  "models",
  "syncedAt",
  "stale",
].sort();

function parseSingleJson(out) {
  const lines = out.trim().split("\n");
  assert.equal(lines.length, 1, "expected exactly one line of JSON output");
  return JSON.parse(lines[0]);
}

test("stats --json prints a zeroed snapshot when the database is missing", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hextrail-cli-json-missing-"));
  try {
    const out = runCli(["stats", "--json", "--db", join(tempDir, "none.db")]);
    const snap = parseSingleJson(out);
    assert.deepEqual(Object.keys(snap).sort(), WIDGET_KEYS);
    assert.equal(snap.window, "24h");
    assert.equal(snap.projectId, null);
    assert.equal(snap.currency, "USD");
    assert.equal(snap.costUsd, 0);
    assert.deepEqual(snap.tokens, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(snap.traces, { total: 0, ok: 0, error: 0, running: 0, errorRate: 0 });
    assert.deepEqual(snap.budget, { dailyUsd: 5, spentTodayUsd: 0, remainingUsd: 5, usedPct: 0 });
    assert.equal(snap.topModel, null);
    assert.equal(snap.topProvider, null);
    assert.equal(snap.syncedAt, null);
    assert.equal(snap.stale, true);

    const memOut = runCli(["stats", "--json", "--db", ":memory:"]);
    assert.deepEqual(Object.keys(parseSingleJson(memOut)).sort(), WIDGET_KEYS);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("stats --json reports cost, tokens, budget, top model/provider, and sync freshness", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hextrail-cli-json-"));
  try {
    const dbPath = join(tempDir, "hextrail.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE hx_traces (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        external_trace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        metadata TEXT NOT NULL DEFAULT '{}',
        provider TEXT,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE hx_spans (
        id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        attributes TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE hx_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE hx_sync_state (
        file_path TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        file_size INTEGER NOT NULL,
        last_synced_at TEXT NOT NULL
      );
    `);

    const nowIso = new Date(Date.now() - 1_000).toISOString();
    const oldIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const insertTrace = db.prepare(`
      INSERT INTO hx_traces (
        id, project_id, external_trace_id, name, status, started_at, provider,
        total_input_tokens, total_output_tokens, total_cache_read_tokens,
        total_cache_write_tokens, total_cost_usd, created_at
      ) VALUES (?, 'p', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertTrace.run("t1", "e1", "a", "ok", nowIso, "claude", 1000, 200, 50, 10, 0.2, nowIso);
    insertTrace.run("t2", "e2", "b", "error", nowIso, "codex", 100, 20, 0, 0, 0.6, nowIso);
    insertTrace.run("t3", "e3", "c", "ok", oldIso, "codex", 5, 5, 0, 0, 9, oldIso);

    const insertSpan = db.prepare(`
      INSERT INTO hx_spans (id, trace_id, name, kind, status, started_at, attributes)
      VALUES (?, ?, 'llm', 'llm', 'ok', ?, ?)
    `);
    // Cheap model has the most tokens; pricey model has the most cost.
    insertSpan.run("s1", "t1", nowIso, JSON.stringify({ model: "cheap-model", inputTokens: 1000, outputTokens: 200 }));
    insertSpan.run("s2", "t2", nowIso, JSON.stringify({ model: "pricey-model", inputTokens: 100, costUsd: 0.6 }));
    insertSpan.run("s3", "t3", oldIso, JSON.stringify({ model: "ancient-model", inputTokens: 5, costUsd: 9 }));

    db.prepare(`INSERT INTO hx_settings (key, value, updated_at) VALUES ('dailyBudgetUsd', '2', ?)`).run(nowIso);
    db.prepare(
      `INSERT INTO hx_sync_state (file_path, provider, mtime_ms, file_size, last_synced_at) VALUES ('f', 'claude', 1, 1, ?)`,
    ).run(nowIso);
    db.close();

    const snap = parseSingleJson(runCli(["stats", "--json", "--db", dbPath]));
    assert.deepEqual(Object.keys(snap).sort(), WIDGET_KEYS);
    assert.ok(Number.isFinite(Date.parse(snap.generatedAt)));
    assert.equal(snap.window, "24h");
    assert.equal(snap.projectId, null);
    assert.equal(snap.currency, "USD");
    assert.equal(snap.costUsd, 0.8);
    assert.equal(snap.todayCostUsd, 0.8);
    assert.deepEqual(snap.tokens, { input: 1100, output: 220, cacheRead: 50, cacheWrite: 10 });
    assert.deepEqual(snap.traces, { total: 2, ok: 1, error: 1, running: 0, errorRate: 0.5 });
    assert.equal(snap.burnUsdPerHour, 0.0333);
    assert.deepEqual(snap.budget, { dailyUsd: 2, spentTodayUsd: 0.8, remainingUsd: 1.2, usedPct: 40 });
    assert.deepEqual(snap.topModel, { name: "pricey-model", costUsd: 0.6, sharePct: 75 });
    assert.deepEqual(snap.topProvider, { name: "codex", costUsd: 0.6, sharePct: 75 });
    assert.equal(snap.syncedAt, nowIso);
    assert.equal(snap.stale, false);

    const month = parseSingleJson(runCli(["stats", "--json", "--days", "30", "--db", dbPath]));
    assert.equal(month.window, "30d");
    assert.equal(month.costUsd, 9.8);
    assert.equal(month.traces.total, 3);
    assert.deepEqual(month.topModel, { name: "ancient-model", costUsd: 9, sharePct: 91.8 });
    // Budget always tracks today, independent of the window.
    assert.equal(month.budget.spentTodayUsd, 0.8);

    const odd = parseSingleJson(runCli(["stats", "--json", "--days", "3", "--db", dbPath]));
    assert.equal(odd.window, "24h");
    assert.equal(odd.burnUsdPerHour, roundTo4(0.8 / 72));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function roundTo4(value) {
  return Math.round(value * 10_000) / 10_000;
}
