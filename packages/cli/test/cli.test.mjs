import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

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
  assert.match(out, /hextrail skills add <source>/);
  assert.match(out, /hextrail sync/);
  assert.match(out, /--password/);
  assert.match(out, /--to <providers>/);
  assert.match(out, /--overwrite/);
  assert.match(out, /--dry-run/);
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

function makeIsolatedEnv(tempHome) {
  return {
    ...process.env,
    HOME: tempHome,
    USERPROFILE: tempHome,
  };
}

function runCliCaptureFailure(args, options = {}) {
  try {
    runCli(args, options);
    assert.fail(`Expected command to fail: ${args.join(" ")}`);
  } catch (err) {
    return {
      status: err.status,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
    };
  }
}

test("skills list preserves existing skills scan output", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-skills-list-home-"));
  const tempCwd = mkdtempSync(join(tmpdir(), "hextrail-cli-skills-list-cwd-"));
  try {
    const claudeSkillDir = join(tempHome, ".claude", "skills", "alpha-skill");
    mkdirSync(claudeSkillDir, { recursive: true });
    writeFileSync(
      join(claudeSkillDir, "SKILL.md"),
      "---\nname: alpha-skill\n---\nAlpha instructions.\n",
      "utf8",
    );

    const outDefault = runCli(["skills"], {
      cwd: tempCwd,
      env: makeIsolatedEnv(tempHome),
    });
    const outList = runCli(["skills", "list"], {
      cwd: tempCwd,
      env: makeIsolatedEnv(tempHome),
    });
    assert.equal(outList, outDefault);
    assert.match(outList, /alpha-skill/);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempCwd, { recursive: true, force: true });
  }
});

test("skills add installs a local skill directory with companion files to default agents and --to agents,claude", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-add-dir-home-"));
  const tempSrc = mkdtempSync(join(tmpdir(), "hextrail-cli-add-dir-src-"));
  try {
    const skillSrc = join(tempSrc, "my-helper");
    mkdirSync(join(skillSrc, "scripts"), { recursive: true });
    mkdirSync(join(skillSrc, ".git"), { recursive: true });
    mkdirSync(join(skillSrc, "node_modules", "pkg"), { recursive: true });
    writeFileSync(
      join(skillSrc, "SKILL.md"),
      "---\nname: my-helper\ndescription: Helper skill\n---\nUse helper.sh.\n",
      "utf8",
    );
    writeFileSync(
      join(skillSrc, "scripts", "helper.sh"),
      "#!/usr/bin/env sh\necho ok\n",
      "utf8",
    );
    writeFileSync(join(skillSrc, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    writeFileSync(join(skillSrc, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8");
    const outsideFile = join(tempSrc, "secret.txt");
    writeFileSync(outsideFile, "secret", "utf8");
    symlinkSync(outsideFile, join(skillSrc, "escape-link.txt"));

    const outDefault = runCli(["skills", "add", skillSrc], {
      env: makeIsolatedEnv(tempHome),
    });
    assert.match(outDefault, /my-helper\s+agents\s+installed/);

    const agentsInstalled = join(tempHome, ".agents", "skills", "my-helper");
    assert.equal(existsSync(join(agentsInstalled, "SKILL.md")), true);
    assert.equal(
      readFileSync(join(agentsInstalled, "scripts", "helper.sh"), "utf8"),
      "#!/usr/bin/env sh\necho ok\n",
    );
    assert.equal(existsSync(join(agentsInstalled, ".git")), false);
    assert.equal(existsSync(join(agentsInstalled, "node_modules")), false);
    assert.equal(existsSync(join(agentsInstalled, "escape-link.txt")), false);

    const outMulti = runCli(["skills", "add", skillSrc, "--to", "agents,claude"], {
      env: makeIsolatedEnv(tempHome),
    });
    assert.match(outMulti, /my-helper\s+agents\s+exists/);
    assert.match(outMulti, /my-helper\s+claude\s+installed/);

    const claudeInstalled = join(tempHome, ".claude", "skills", "my-helper");
    assert.equal(existsSync(join(claudeInstalled, "SKILL.md")), true);
    assert.equal(existsSync(join(claudeInstalled, "scripts", "helper.sh")), true);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempSrc, { recursive: true, force: true });
  }
});

test("skills add installs selected skills from a multi-skill directory via --skill and rejects unknown --skill", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-add-multi-home-"));
  const tempSrc = mkdtempSync(join(tmpdir(), "hextrail-cli-add-multi-src-"));
  try {
    const skillsRoot = join(tempSrc, "skills");
    mkdirSync(join(skillsRoot, "first-skill"), { recursive: true });
    mkdirSync(join(skillsRoot, "second-skill"), { recursive: true });
    mkdirSync(join(skillsRoot, "third-skill"), { recursive: true });

    writeFileSync(
      join(skillsRoot, "first-skill", "SKILL.md"),
      "---\nname: first-skill\n---\nFirst.\n",
      "utf8",
    );
    writeFileSync(
      join(skillsRoot, "second-skill", "SKILL.md"),
      "---\nname: Second Display\n---\nSecond.\n",
      "utf8",
    );
    writeFileSync(
      join(skillsRoot, "third-skill", "SKILL.md"),
      "---\nname: third-skill\n---\nThird.\n",
      "utf8",
    );

    const outsideDir = mkdtempSync(join(tmpdir(), "hextrail-cli-outside-skill-"));
    try {
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(
        join(outsideDir, "SKILL.md"),
        "---\nname: escaped-skill\n---\nEscaped.\n",
        "utf8",
      );
      symlinkSync(outsideDir, join(skillsRoot, "escaped-skill"));

      const out = runCli(
        ["skills", "add", tempSrc, "--skill", "first-skill,Second Display"],
        { env: makeIsolatedEnv(tempHome) },
      );
      assert.match(out, /first-skill\s+agents\s+installed/);
      assert.match(out, /second-skill\s+agents\s+installed/);
      assert.equal(existsSync(join(tempHome, ".agents", "skills", "first-skill", "SKILL.md")), true);
      assert.equal(existsSync(join(tempHome, ".agents", "skills", "second-skill", "SKILL.md")), true);
      assert.equal(existsSync(join(tempHome, ".agents", "skills", "third-skill")), false);
      assert.equal(existsSync(join(tempHome, ".agents", "skills", "escaped-skill")), false);

      const fail = runCliCaptureFailure(
        ["skills", "add", tempSrc, "--skill", "does-not-exist"],
        { env: makeIsolatedEnv(tempHome) },
      );
      assert.equal(fail.status, 1);
      assert.match(fail.stderr, /not found/i);
      assert.match(fail.stderr, /first-skill/);
      assert.match(fail.stderr, /second-skill/);
      assert.match(fail.stderr, /third-skill/);
      assert.doesNotMatch(fail.stderr, /escaped-skill/);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempSrc, { recursive: true, force: true });
  }
});

test("skills add installs a standalone SKILL.md file with --name and validates --name", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-add-file-home-"));
  const tempSrc = mkdtempSync(join(tmpdir(), "hextrail-cli-add-file-src-"));
  try {
    const skillFile = join(tempSrc, "SKILL.md");
    writeFileSync(
      skillFile,
      "---\nname: original-name\n---\nStandalone skill content.\n",
      "utf8",
    );
    writeFileSync(join(tempSrc, "unrelated.txt"), "should not be copied", "utf8");

    const out = runCli(
      ["skills", "add", skillFile, "--name", "custom-slug", "--to", "codex"],
      { env: makeIsolatedEnv(tempHome) },
    );
    assert.match(out, /custom-slug\s+codex\s+installed/);

    const installedDir = join(tempHome, ".codex", "skills", "custom-slug");
    assert.equal(
      readFileSync(join(installedDir, "SKILL.md"), "utf8"),
      "---\nname: original-name\n---\nStandalone skill content.\n",
    );
    assert.equal(existsSync(join(installedDir, "unrelated.txt")), false);

    const invalidFail = runCliCaptureFailure(
      ["skills", "add", skillFile, "--name", "../bad-slug"],
      { env: makeIsolatedEnv(tempHome) },
    );
    assert.equal(invalidFail.status, 1);
    assert.match(invalidFail.stderr, /Invalid --name/);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempSrc, { recursive: true, force: true });
  }
});

test("skills add --dry-run makes no filesystem writes", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-dryrun-home-"));
  const tempSrc = mkdtempSync(join(tmpdir(), "hextrail-cli-dryrun-src-"));
  try {
    const skillSrc = join(tempSrc, "dry-skill");
    mkdirSync(skillSrc, { recursive: true });
    writeFileSync(join(skillSrc, "SKILL.md"), "---\nname: dry-skill\n---\nDry.\n", "utf8");

    const out = runCli(["skills", "add", skillSrc, "--dry-run", "--to", "agents,cursor"], {
      env: makeIsolatedEnv(tempHome),
    });
    assert.match(out, /Dry run: no files were modified/);
    assert.match(out, /dry-skill\s+agents\s+would-install/);
    assert.match(out, /dry-skill\s+cursor\s+would-install/);
    assert.equal(existsSync(join(tempHome, ".agents")), false);
    assert.equal(existsSync(join(tempHome, ".cursor")), false);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempSrc, { recursive: true, force: true });
  }
});

test("skills add skips existing by default, overwrites with --overwrite, and refuses --overwrite on non-skill dir or symlink", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-overwrite-home-"));
  const tempSrc = mkdtempSync(join(tmpdir(), "hextrail-cli-overwrite-src-"));
  try {
    const skillSrc = join(tempSrc, "updatable");
    mkdirSync(skillSrc, { recursive: true });
    writeFileSync(join(skillSrc, "SKILL.md"), "---\nname: updatable\n---\nVersion 1\n", "utf8");

    runCli(["skills", "add", skillSrc], { env: makeIsolatedEnv(tempHome) });

    // Update source to Version 2
    writeFileSync(join(skillSrc, "SKILL.md"), "---\nname: updatable\n---\nVersion 2\n", "utf8");

    const skipOut = runCli(["skills", "add", skillSrc], {
      env: makeIsolatedEnv(tempHome),
    });
    assert.match(skipOut, /updatable\s+agents\s+exists/);
    const installedSkillMd = join(tempHome, ".agents", "skills", "updatable", "SKILL.md");
    assert.match(readFileSync(installedSkillMd, "utf8"), /Version 1/);

    const overwriteOut = runCli(["skills", "add", skillSrc, "--overwrite"], {
      env: makeIsolatedEnv(tempHome),
    });
    assert.match(overwriteOut, /updatable\s+agents\s+overwritten/);
    assert.match(readFileSync(installedSkillMd, "utf8"), /Version 2/);

    // Non-skill directory in target (missing SKILL.md) must not be overwritten
    const nonSkillTarget = join(tempHome, ".claude", "skills", "updatable");
    mkdirSync(nonSkillTarget, { recursive: true });
    writeFileSync(join(nonSkillTarget, "notes.txt"), "keep me safe", "utf8");

    const failNonSkill = runCliCaptureFailure(
      ["skills", "add", skillSrc, "--to", "claude", "--overwrite"],
      { env: makeIsolatedEnv(tempHome) },
    );
    assert.equal(failNonSkill.status, 1);
    assert.match(failNonSkill.stderr, /does not directly contain SKILL\.md/i);
    assert.equal(readFileSync(join(nonSkillTarget, "notes.txt"), "utf8"), "keep me safe");

    // Symlinked target skill directory must be rejected
    const symlinkTargetRoot = join(tempHome, ".cursor", "skills");
    mkdirSync(symlinkTargetRoot, { recursive: true });
    const symlinkSkillTarget = join(symlinkTargetRoot, "updatable");
    symlinkSync(skillSrc, symlinkSkillTarget);

    const failSymlink = runCliCaptureFailure(
      ["skills", "add", skillSrc, "--to", "cursor", "--overwrite"],
      { env: makeIsolatedEnv(tempHome) },
    );
    assert.equal(failSymlink.status, 1);
    assert.match(failSymlink.stderr, /symbolic link/i);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempSrc, { recursive: true, force: true });
  }
});

test("skills add clones and installs skills from a local git repository via file:// URL", () => {
  const tempHome = mkdtempSync(join(tmpdir(), "hextrail-cli-git-home-"));
  const tempRepo = mkdtempSync(join(tmpdir(), "hextrail-cli-git-repo-"));
  try {
    mkdirSync(join(tempRepo, "skills", "git-skill"), { recursive: true });
    writeFileSync(
      join(tempRepo, "skills", "git-skill", "SKILL.md"),
      "---\nname: git-skill\ndescription: From git\n---\nGit skill instructions.\n",
      "utf8",
    );
    writeFileSync(join(tempRepo, "README.md"), "# Skill Repo\n", "utf8");

    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    execFileSync("git", ["init"], { cwd: tempRepo, env: gitEnv, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: tempRepo, env: gitEnv, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tempRepo, env: gitEnv, stdio: "ignore" });

    // Pre-create ~/.claude and ~/.opencode so --to all targets detected providers
    mkdirSync(join(tempHome, ".claude"), { recursive: true });
    mkdirSync(join(tempHome, ".config", "opencode"), { recursive: true });

    const repoUrl = pathToFileURL(tempRepo).href;
    const out = runCli(["skills", "add", repoUrl, "--to", "all"], {
      env: makeIsolatedEnv(tempHome),
    });

    assert.match(out, /git-skill\s+claude\s+installed/);
    assert.match(out, /git-skill\s+opencode\s+installed/);
    assert.equal(
      readFileSync(join(tempHome, ".claude", "skills", "git-skill", "SKILL.md"), "utf8").replace(
        /\r\n/g,
        "\n",
      ),
      "---\nname: git-skill\ndescription: From git\n---\nGit skill instructions.\n",
    );
    assert.equal(
      readFileSync(
        join(tempHome, ".config", "opencode", "skills", "git-skill", "SKILL.md"),
        "utf8",
      ).replace(/\r\n/g, "\n"),
      "---\nname: git-skill\ndescription: From git\n---\nGit skill instructions.\n",
    );
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(tempRepo, { recursive: true, force: true });
  }
});
