#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(CLI_ROOT, "..", "..");

function readCliVersion() {
  try {
    const pkg = JSON.parse(
      readFileSync(join(CLI_ROOT, "package.json"), "utf8"),
    );
    return typeof pkg.version === "string" ? pkg.version : "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function printHelp() {
  const version = readCliVersion();
  console.log(`hextrail v${version} — 100% local-first AI agent, token, and skills monitor

Usage:
  hextrail [start] [options]      Start the local dashboard & ingestion server
  hextrail stats [options]        Show token, cost, provider & model stats from SQLite
  hextrail skills                 Scan local AI provider skills and check drift
  hextrail sync [options]         Trigger local session sync on a running server
  hextrail --help                 Show this help message
  hextrail --version              Show CLI version

Start options:
  --port, -p <n>                  Port to listen on (default: 3737)
  --host <addr>                   Host address to bind (default: 127.0.0.1)
  --db <path>                     SQLite database path (default: ~/.hextrail/hextrail.db)
  --password <pw>                 Enable self-hosted login lock (HEXTRAIL_PASSWORD)
  --allow-insecure-bind           Allow a non-loopback --host without a password
  --no-open                       Do not automatically open the browser
  --no-sync                       Disable automatic startup session sync

Stats options:
  --db <path>                     SQLite database path
  --days <n>                      Only include traces from the last <n> days
  --json                          Print one JSON widget snapshot (same shape as GET /api/widget).
                                  Window defaults to the last 24h; --days 1|7|30 label it
                                  24h|7d|30d, any other <n> keeps the "24h" label while cost,
                                  tokens, traces and burn rate cover <n> days.

Sync options:
  --url <baseUrl>                 Base URL of running Hextrail server (default: http://127.0.0.1:3737)
`);
}

function parseVersionTuple(versionStr) {
  const [maj = "0", min = "0", patch = "0"] = versionStr.split(".");
  return {
    major: Number.parseInt(maj, 10) || 0,
    minor: Number.parseInt(min, 10) || 0,
    patch: Number.parseInt(patch, 10) || 0,
  };
}

async function requireNodeSqlite() {
  const { major, minor } = parseVersionTuple(process.versions.node);
  const versionOk = major > 22 || (major === 22 && minor >= 5);
  if (!versionOk) {
    console.error(
      `Hextrail requires Node.js >= 22.5.0 (for built-in node:sqlite).\nCurrent version: v${process.versions.node}\nPlease upgrade Node.js at https://nodejs.org/ and try again.`,
    );
    process.exit(1);
  }
  try {
    return await import("node:sqlite");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      `Hextrail could not load Node's built-in "node:sqlite" module (${detail}).\nPlease upgrade to Node.js >= 22.5.0 from https://nodejs.org/ and try again.`,
    );
    process.exit(1);
  }
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        if (
          key === "no-open" ||
          key === "no-sync" ||
          key === "help" ||
          key === "version" ||
          key === "json" ||
          key === "allow-insecure-bind"
        ) {
          flags[key] = true;
        } else {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith("-")) {
            console.error(`Missing value for --${key}`);
            process.exit(1);
          }
          flags[key] = next;
          i += 1;
        }
      }
      continue;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg === "-p") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        console.error("Missing value for -p");
        process.exit(1);
      }
      flags.port = next;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
    positionals.push(arg);
  }

  return { flags, positionals };
}

function resolveDefaultDbPath(explicitDbFlag) {
  if (explicitDbFlag) {
    return explicitDbFlag === ":memory:" ? ":memory:" : resolve(explicitDbFlag);
  }
  const envPath =
    process.env.HEXTRAIL_DB_PATH?.trim() ||
    process.env.HEXTRAIL_SQLITE_PATH?.trim();
  if (envPath) {
    return envPath === ":memory:" ? ":memory:" : resolve(envPath);
  }
  const cwdCandidate = resolve(process.cwd(), ".hextrail", "hextrail.db");
  if (existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  return join(homedir(), ".hextrail", "hextrail.db");
}

function resolveServerEntry() {
  const candidates = [
    join(CLI_ROOT, "dist", "web", "apps", "web", "server.js"),
    join(CLI_ROOT, "dist", "web", "server.js"),
    join(REPO_ROOT, "apps", "web", ".next", "standalone", "apps", "web", "server.js"),
    join(REPO_ROOT, "apps", "web", ".next", "standalone", "server.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function openBrowser(url) {
  try {
    let cmd;
    let args;
    if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else {
      cmd = "xdg-open";
      args = [url];
    }
    const child = spawn(cmd, args, {
      stdio: "ignore",
      detached: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Non-fatal if running headless.
  }
}

async function waitForHealth(healthUrl, childExitedRef, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childExitedRef.exited) return false;
    try {
      const res = await fetch(healthUrl, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) return true;
    } catch {
      // Server still booting.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function formatUrlHost(host) {
  if (host.includes(":") && !(host.startsWith("[") && host.endsWith("]"))) {
    return `[${host}]`;
  }
  return host;
}

/**
 * True when `host` only accepts connections from this machine.
 *
 * Local mode auto-authenticates every request (`getSession()` returns the
 * local user when auth is off), so binding to anything reachable off-machine
 * without a password exposes full read access to traces and write access to
 * the local skills directories under `~`.
 */
function isLoopbackHost(host) {
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  // IPv4 loopback is the entire 127.0.0.0/8 block.
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

function ensureDirLink(sourceDir, linkPath) {
  try {
    const existing = lstatSync(linkPath);
    if (existing.isSymbolicLink() || existing.isDirectory() || existing.isFile()) {
      rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // Link path does not exist yet.
  }
  symlinkSync(
    sourceDir,
    linkPath,
    process.platform === "win32" ? "junction" : "dir",
  );
}

function prepareStandaloneRuntime(serverEntry) {
  const appDir = dirname(serverEntry);
  const runtimeModulesDir = join(appDir, "_node_modules");
  if (!existsSync(runtimeModulesDir)) {
    return { launchEntry: serverEntry, launchCwd: appDir, nodePath: null };
  }

  const nodeModulesDir = join(appDir, "node_modules");
  let hasNodeModulesEntry = false;
  try {
    lstatSync(nodeModulesDir);
    hasNodeModulesEntry = true;
  } catch {
    hasNodeModulesEntry = false;
  }

  if (hasNodeModulesEntry) {
    if (existsSync(nodeModulesDir)) {
      return { launchEntry: serverEntry, launchCwd: appDir, nodePath: null };
    }
    try {
      rmSync(nodeModulesDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors and fall through to staging/NODE_PATH.
    }
  }

  try {
    symlinkSync(
      runtimeModulesDir,
      nodeModulesDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    return { launchEntry: serverEntry, launchCwd: appDir, nodePath: null };
  } catch {
    // Install dir may be read-only; stage a runtime directory under ~/.hextrail/runtime.
  }

  try {
    const runtimeDir = join(homedir(), ".hextrail", "runtime", readCliVersion());
    mkdirSync(runtimeDir, { recursive: true });
    const stagedServerEntry = join(runtimeDir, "server.js");
    copyFileSync(serverEntry, stagedServerEntry);
    const pkgJson = join(appDir, "package.json");
    if (existsSync(pkgJson)) {
      copyFileSync(pkgJson, join(runtimeDir, "package.json"));
    }
    const dotNext = join(appDir, ".next");
    if (existsSync(dotNext)) {
      ensureDirLink(dotNext, join(runtimeDir, ".next"));
    }
    const pubDir = join(appDir, "public");
    if (existsSync(pubDir)) {
      ensureDirLink(pubDir, join(runtimeDir, "public"));
    }
    ensureDirLink(runtimeModulesDir, join(runtimeDir, "node_modules"));
    return {
      launchEntry: stagedServerEntry,
      launchCwd: runtimeDir,
      nodePath: runtimeModulesDir,
    };
  } catch {
    return {
      launchEntry: serverEntry,
      launchCwd: appDir,
      nodePath: runtimeModulesDir,
    };
  }
}

async function runStart(flags) {
  await requireNodeSqlite();

  const portRaw = flags.port ?? process.env.PORT ?? "3737";
  const port = Number.parseInt(String(portRaw), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid port "${portRaw}". Expected an integer between 1 and 65535.`);
    process.exit(1);
  }

  const host = String(flags.host ?? process.env.HOSTNAME ?? "127.0.0.1");

  // In local mode every request is treated as the local user, so binding off
  // loopback without a password would hand the dashboard (and the file-writing
  // skills endpoints) to anyone who can reach the port. Require an explicit
  // password or an explicit opt-in override.
  const authConfigured =
    (typeof flags.password === "string" && flags.password.length > 0) ||
    Boolean(process.env.HEXTRAIL_PASSWORD?.trim()) ||
    process.env.HEXTRAIL_AUTH_MODE === "required";

  if (!isLoopbackHost(host) && !authConfigured) {
    const allowInsecure =
      flags["allow-insecure-bind"] === true ||
      process.env.HEXTRAIL_ALLOW_INSECURE_BIND === "true" ||
      process.env.HEXTRAIL_ALLOW_INSECURE_BIND === "1";
    if (!allowInsecure) {
      console.error(
        `Refusing to bind to non-loopback host "${host}" without authentication.\n\n` +
          `Hextrail runs in local mode by default, where every request is trusted as\n` +
          `the local user. Bound to "${host}", anyone who can reach this port could read\n` +
          `your traces and write skill files under your home directory.\n\n` +
          `Choose one:\n` +
          `  --password <pw>          enable the login lock (also HEXTRAIL_PASSWORD)\n` +
          `  --host 127.0.0.1         bind to localhost only\n` +
          `  --allow-insecure-bind    override deliberately (also HEXTRAIL_ALLOW_INSECURE_BIND=true)`,
      );
      process.exit(1);
    }
    console.warn(
      `\n  WARNING: binding to "${host}" without authentication (--allow-insecure-bind).\n` +
        `  Anyone who can reach this port has full access. Use --password in production.\n`,
    );
  }

  const workspaceDir =
    process.env.HEXTRAIL_WORKSPACE_DIR?.trim() || process.cwd();
  const dbPath = resolveDefaultDbPath(
    flags.db !== undefined ? String(flags.db) : undefined,
  );

  const serverEntry = resolveServerEntry();
  if (!serverEntry) {
    console.error(
      "Could not find bundled Hextrail web server.\nIf running from source inside the monorepo, build the CLI bundle first:\n  pnpm build:cli",
    );
    process.exit(1);
  }

  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const { launchEntry, launchCwd, nodePath } =
    prepareStandaloneRuntime(serverEntry);

  const env = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    HOSTNAME: host,
    PORT: String(port),
    HEXTRAIL_DB_PATH: dbPath,
    HEXTRAIL_WORKSPACE_DIR: workspaceDir,
  };

  if (nodePath) {
    env.NODE_PATH = env.NODE_PATH
      ? `${nodePath}${delimiter}${env.NODE_PATH}`
      : nodePath;
  }

  if (typeof flags.password === "string" && flags.password.length > 0) {
    env.HEXTRAIL_PASSWORD = flags.password;
    env.HEXTRAIL_AUTH_MODE = "required";
  }

  if (flags["no-sync"]) {
    env.HEXTRAIL_SYNC_DISABLED = "1";
    env.HEXTRAIL_AUTO_SYNC = "false";
  }

  const child = spawn(process.execPath, [launchEntry], {
    cwd: launchCwd,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });

  const childState = { exited: false, code: null, stderr: "" };
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    childState.stderr += text;
    if (childState.stderr.length > 8192) {
      childState.stderr = childState.stderr.slice(-8192);
    }
  });

  child.on("exit", (code) => {
    childState.exited = true;
    childState.code = code;
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (childState.exited) {
      process.exit(0);
      return;
    }
    const forceTimer = setTimeout(() => {
      if (!childState.exited) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Child already exited.
        }
      }
      process.exit(0);
    }, 3000);
    forceTimer.unref();
    child.once("exit", () => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    try {
      child.kill(signal);
    } catch {
      clearTimeout(forceTimer);
      process.exit(0);
    }
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  const connectHost =
    host === "0.0.0.0" || host === "::" || host === "[::]"
      ? "127.0.0.1"
      : host;
  const displayUrl = `http://${formatUrlHost(connectHost)}:${port}`;
  const healthy = await waitForHealth(`${displayUrl}/api/health`, childState);

  if (childState.exited) {
    console.error(`Hextrail server exited unexpectedly (code ${childState.code}).`);
    if (childState.stderr.trim()) {
      console.error(childState.stderr.trim());
    }
    process.exit(childState.code || 1);
  }

  console.log("");
  console.log("  Hextrail — 100% Local AI Agent & Skills Monitor");
  console.log(`  URL:       ${displayUrl}${host !== connectHost ? ` (bound to ${host})` : ""}`);
  console.log(`  Database:  ${dbPath}`);
  console.log("  Privacy:   Zero cloud telemetry");
  if (env.HEXTRAIL_AUTH_MODE === "required") {
    console.log("  Auth:      Password lock enabled (HEXTRAIL_AUTH_MODE=required)");
  }
  if (!healthy) {
    console.log("  Status:    Server starting (health probe timed out; check logs if unreachable)");
  }
  console.log("  Press Ctrl+C to stop.");
  console.log("");

  if (!flags["no-open"]) {
    openBrowser(displayUrl);
  }

  await new Promise((resolveExit) => {
    child.on("exit", (code) => {
      if (shuttingDown) {
        resolveExit();
        return;
      }
      if (code && code !== 0 && childState.stderr.trim()) {
        console.error(childState.stderr.trim());
      }
      resolveExit();
      process.exit(code ?? 0);
    });
  });
}

function formatInt(n) {
  return Math.round(Number(n || 0)).toLocaleString("en-US");
}

function formatUsd(amount) {
  const val = Number(amount || 0);
  if (val === 0) return "$0.00";
  if (val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

function readNum(obj, keys) {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return 0;
}

function printTable(headers, rows) {
  const widths = headers.map((h, idx) =>
    Math.max(h.length, ...rows.map((r) => String(r[idx] ?? "").length)),
  );
  const fmtRow = (cols) =>
    cols.map((c, idx) => String(c ?? "").padEnd(widths[idx])).join("  ");
  console.log(`  ${fmtRow(headers)}`);
  console.log(`  ${widths.map((w) => "-".repeat(w)).join("  ")}`);
  for (const row of rows) {
    console.log(`  ${fmtRow(row)}`);
  }
}

// ---------------------------------------------------------------------------
// `hextrail stats --json`: the widget snapshot contract shared with
// GET /api/widget (apps/web/src/lib/queries/widget.ts). Keep field names in
// sync. The CLI cannot import the web pricing code, so cost comes from the
// per-trace `total_cost_usd` written at ingest time.
// ---------------------------------------------------------------------------

const WIDGET_WINDOW_HOURS = { "1h": 1, "24h": 24, "7d": 168, "30d": 720 };
const WIDGET_STALE_AFTER_MS = 30 * 60_000;
const DEFAULT_DAILY_BUDGET_USD = 5;

function roundTo(value, places) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** places;
  return Math.round(num * factor) / factor;
}

const roundMoney = (value) => roundTo(value, 4);

function sharePct(part, whole) {
  return whole > 0 ? roundTo((part / whole) * 100, 1) : 0;
}

/** --days 1|7|30 maps onto a contract window; anything else keeps "24h". */
function widgetWindowForDays(days) {
  if (days === 7) return "7d";
  if (days === 30) return "30d";
  return "24h";
}

const WIDGET_SERIES_BUCKETS = 8;

function deltaPct(curr, prev) {
  if (prev <= 0) return curr > 0 ? null : 0;
  return roundTo(((curr - prev) / prev) * 100, 1);
}

function computeCacheHitPct(input, cacheRead, cacheWrite) {
  const denom = Math.max(input, cacheRead + cacheWrite);
  if (denom <= 0) return 0;
  return roundTo(Math.min(100, Math.max(0, (cacheRead / denom) * 100)), 1);
}

function formatSeriesLabel(ms, window) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  if (window === "1h" || window === "24h") {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}`;
}

function emptySeries(window, nowMs, hours) {
  const windowMs = hours * 3_600_000;
  const startMs = nowMs - windowMs;
  const bucketMs = windowMs / WIDGET_SERIES_BUCKETS;
  return Array.from({ length: WIDGET_SERIES_BUCKETS }, (_, i) => ({
    label: formatSeriesLabel(startMs + i * bucketMs, window),
    costUsd: 0,
    traces: 0,
    tokens: 0,
  }));
}

function emptyStatsSnapshot(window, nowMs, dailyUsd = DEFAULT_DAILY_BUDGET_USD, hours = WIDGET_WINDOW_HOURS[window]) {
  return {
    generatedAt: new Date(nowMs).toISOString(),
    window,
    projectId: null,
    currency: "USD",
    costUsd: 0,
    todayCostUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    cacheHitPct: 0,
    traces: { total: 0, ok: 0, error: 0, running: 0, errorRate: 0 },
    burnUsdPerHour: 0,
    budget: {
      dailyUsd: roundMoney(dailyUsd),
      spentTodayUsd: 0,
      remainingUsd: roundMoney(dailyUsd),
      usedPct: 0,
    },
    topModel: null,
    topProvider: null,
    comparison: {
      prevCostUsd: 0,
      costDeltaPct: 0,
      prevTraces: 0,
      tracesDeltaPct: 0,
      prevTokens: 0,
      tokensDeltaPct: 0,
    },
    series: emptySeries(window, nowMs, hours),
    providers: [],
    models: [],
    syncedAt: null,
    stale: true,
  };
}

function tableColumns(db, table) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set(rows.map((row) => row.name));
  } catch {
    return new Set();
  }
}

function readDailyBudget(db) {
  if (!tableColumns(db, "hx_settings").has("value")) {
    return DEFAULT_DAILY_BUDGET_USD;
  }
  const row = db
    .prepare(`SELECT value FROM hx_settings WHERE key = 'dailyBudgetUsd'`)
    .get();
  if (!row) return DEFAULT_DAILY_BUDGET_USD;
  let parsed;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return DEFAULT_DAILY_BUDGET_USD;
  }
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_DAILY_BUDGET_USD;
}

function readSyncedAt(db) {
  if (!tableColumns(db, "hx_sync_state").has("last_synced_at")) return null;
  const row = db
    .prepare(`SELECT MAX(last_synced_at) AS synced_at FROM hx_sync_state`)
    .get();
  return typeof row?.synced_at === "string" && row.synced_at
    ? row.synced_at
    : null;
}

function spanUsage(attrs) {
  const input = readNum(attrs, [
    "inputTokens",
    "input_tokens",
    "promptTokens",
    "prompt_tokens",
  ]);
  const output = readNum(attrs, [
    "outputTokens",
    "output_tokens",
    "completionTokens",
    "completion_tokens",
  ]);
  const cacheRead = readNum(attrs, [
    "cacheReadTokens",
    "cache_read_tokens",
    "cache_read_input_tokens",
    "cachedTokens",
    "cached_tokens",
  ]);
  const cacheWrite = readNum(attrs, [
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
  const tokens = input + output + cacheRead + cacheWrite;
  const hasUsage = model !== null || tokens > 0 || explicitCost !== null;
  return { model: model ?? "unknown", tokens, explicitCost, hasUsage };
}

/**
 * Cost per model. Spans with an explicit cost keep it; the rest of each
 * trace's `total_cost_usd` is split across its other usage spans by token
 * count, so the model costs add up to the trace totals.
 */
function modelCosts(db, whereSql, params) {
  const rows = db
    .prepare(
      `SELECT s.trace_id, s.attributes, t.total_cost_usd AS trace_cost
       FROM hx_spans s
       INNER JOIN hx_traces t ON t.id = s.trace_id
       WHERE ${whereSql}`,
    )
    .all(...params);

  const traces = new Map();
  for (const row of rows) {
    let attrs;
    try {
      attrs = JSON.parse(row.attributes || "{}");
    } catch {
      continue;
    }
    if (!attrs || typeof attrs !== "object") continue;
    const usage = spanUsage(attrs);
    if (!usage.hasUsage) continue;
    const entry = traces.get(row.trace_id) ?? {
      cost: Number(row.trace_cost) || 0,
      spans: [],
    };
    entry.spans.push(usage);
    traces.set(row.trace_id, entry);
  }

  const stats = new Map();
  const add = (model, cost, tokens) => {
    const cur = stats.get(model) ?? { cost: 0, tokens: 0 };
    cur.cost += cost;
    cur.tokens += tokens;
    stats.set(model, cur);
  };
  for (const { cost, spans } of traces.values()) {
    let explicitSum = 0;
    const estimated = [];
    for (const span of spans) {
      if (span.explicitCost !== null) {
        explicitSum += span.explicitCost;
        add(span.model, span.explicitCost, span.tokens);
      } else {
        estimated.push(span);
      }
    }
    const remainder = Math.max(0, cost - explicitSum);
    if (estimated.length === 0) continue;
    const weight = estimated.reduce((sum, span) => sum + span.tokens, 0);
    for (const span of estimated) {
      const shareCost =
        remainder === 0
          ? 0
          : weight > 0
            ? (remainder * span.tokens) / weight
            : remainder / estimated.length;
      add(span.model, shareCost, span.tokens);
    }
  }
  return stats;
}

function buildStatsSnapshot(DatabaseSync, dbPath, days) {
  const nowMs = Date.now();
  const window = widgetWindowForDays(days);
  const hours = days ? days * 24 : WIDGET_WINDOW_HOURS[window];

  if (dbPath !== ":memory:" && !existsSync(dbPath)) {
    return emptyStatsSnapshot(window, nowMs, DEFAULT_DAILY_BUDGET_USD, hours);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const dailyUsd = readDailyBudget(db);
    const snapshot = emptyStatsSnapshot(window, nowMs, dailyUsd, hours);
    snapshot.syncedAt = readSyncedAt(db);
    if (snapshot.syncedAt) {
      const syncedMs = Date.parse(snapshot.syncedAt);
      snapshot.stale =
        !Number.isFinite(syncedMs) || nowMs - syncedMs >= WIDGET_STALE_AFTER_MS;
    }

    const traceCols = tableColumns(db, "hx_traces");
    if (!traceCols.has("started_at") || !traceCols.has("status")) {
      return snapshot;
    }
    const sumCol = (col) =>
      traceCols.has(col) ? `COALESCE(SUM(t.${col}), 0)` : "0";

    const windowMs = hours * 3_600_000;
    const startMs = nowMs - windowMs;
    const sinceIso = new Date(startMs).toISOString();
    const prevSinceIso = new Date(startMs - windowMs).toISOString();
    const startOfToday = new Date(nowMs);
    startOfToday.setHours(0, 0, 0, 0);
    const todayIso = startOfToday.toISOString();

    const summary = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN t.status = 'ok' THEN 1 ELSE 0 END), 0) AS ok,
           COALESCE(SUM(CASE WHEN t.status = 'error' THEN 1 ELSE 0 END), 0) AS error,
           COALESCE(SUM(CASE WHEN t.status = 'running' THEN 1 ELSE 0 END), 0) AS running,
           ${sumCol("total_input_tokens")} AS input,
           ${sumCol("total_output_tokens")} AS output,
           ${sumCol("total_cache_read_tokens")} AS cache_read,
           ${sumCol("total_cache_write_tokens")} AS cache_write,
           ${sumCol("total_cost_usd")} AS cost
         FROM hx_traces t
         WHERE t.started_at >= ?`,
      )
      .get(sinceIso);

    const prevSummary = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           ${sumCol("total_input_tokens")} AS input,
           ${sumCol("total_output_tokens")} AS output,
           ${sumCol("total_cache_read_tokens")} AS cache_read,
           ${sumCol("total_cache_write_tokens")} AS cache_write,
           ${sumCol("total_cost_usd")} AS cost
         FROM hx_traces t
         WHERE t.started_at >= ? AND t.started_at < ?`,
      )
      .get(prevSinceIso, sinceIso);

    const todayRow = db
      .prepare(
        `SELECT ${sumCol("total_cost_usd")} AS cost
         FROM hx_traces t
         WHERE t.started_at >= ?`,
      )
      .get(todayIso);

    const total = Number(summary.total) || 0;
    const errorCount = Number(summary.error) || 0;
    const costUsd = Number(summary.cost) || 0;
    const todayCostUsd = Number(todayRow?.cost) || 0;
    const input = Number(summary.input) || 0;
    const output = Number(summary.output) || 0;
    const cacheRead = Number(summary.cache_read) || 0;
    const cacheWrite = Number(summary.cache_write) || 0;
    const totalTokens = input + output + cacheRead + cacheWrite;

    const prevCostUsd = Number(prevSummary?.cost) || 0;
    const prevTraces = Number(prevSummary?.total) || 0;
    const prevTokens =
      (Number(prevSummary?.input) || 0) +
      (Number(prevSummary?.output) || 0) +
      (Number(prevSummary?.cache_read) || 0) +
      (Number(prevSummary?.cache_write) || 0);

    snapshot.costUsd = roundMoney(costUsd);
    snapshot.todayCostUsd = roundMoney(todayCostUsd);
    snapshot.tokens = { input, output, cacheRead, cacheWrite };
    snapshot.cacheHitPct = computeCacheHitPct(input, cacheRead, cacheWrite);
    snapshot.traces = {
      total,
      ok: Number(summary.ok) || 0,
      error: errorCount,
      running: Number(summary.running) || 0,
      errorRate: total > 0 ? roundTo(errorCount / total, 4) : 0,
    };
    snapshot.burnUsdPerHour = roundMoney(costUsd / hours);
    snapshot.budget = {
      dailyUsd: roundMoney(dailyUsd),
      spentTodayUsd: roundMoney(todayCostUsd),
      remainingUsd: roundMoney(Math.max(0, dailyUsd - todayCostUsd)),
      usedPct: sharePct(todayCostUsd, dailyUsd),
    };
    snapshot.comparison = {
      prevCostUsd: roundMoney(prevCostUsd),
      costDeltaPct: deltaPct(costUsd, prevCostUsd),
      prevTraces,
      tracesDeltaPct: deltaPct(total, prevTraces),
      prevTokens,
      tokensDeltaPct: deltaPct(totalTokens, prevTokens),
    };

    // 8-bucket time series
    const bucketRows = db
      .prepare(
        `SELECT t.started_at,
                ${traceCols.has("total_cost_usd") ? "COALESCE(t.total_cost_usd, 0)" : "0"} AS cost,
                ${traceCols.has("total_input_tokens") ? "COALESCE(t.total_input_tokens, 0)" : "0"} +
                ${traceCols.has("total_output_tokens") ? "COALESCE(t.total_output_tokens, 0)" : "0"} +
                ${traceCols.has("total_cache_read_tokens") ? "COALESCE(t.total_cache_read_tokens, 0)" : "0"} +
                ${traceCols.has("total_cache_write_tokens") ? "COALESCE(t.total_cache_write_tokens, 0)" : "0"} AS tokens
         FROM hx_traces t
         WHERE t.started_at >= ?`,
      )
      .all(sinceIso);
    const bucketMs = windowMs / WIDGET_SERIES_BUCKETS;
    const rawBuckets = snapshot.series.map((b) => ({ ...b }));
    for (const row of bucketRows) {
      const ts = Date.parse(row.started_at);
      if (!Number.isFinite(ts)) continue;
      const idx = Math.min(
        WIDGET_SERIES_BUCKETS - 1,
        Math.max(0, Math.floor((ts - startMs) / bucketMs)),
      );
      rawBuckets[idx].costUsd += Number(row.cost) || 0;
      rawBuckets[idx].traces += 1;
      rawBuckets[idx].tokens += Number(row.tokens) || 0;
    }
    snapshot.series = rawBuckets.map((b) => ({
      ...b,
      costUsd: roundMoney(b.costUsd),
    }));

    if (traceCols.has("total_cost_usd")) {
      const providerParts = [];
      if (traceCols.has("provider")) {
        providerParts.push(`NULLIF(TRIM(t.provider), '')`);
      }
      if (traceCols.has("metadata")) {
        providerParts.push(
          `CASE WHEN json_valid(t.metadata) THEN NULLIF(TRIM(json_extract(t.metadata, '$.provider')), '') END`,
        );
      }
      providerParts.push(`'custom'`);
      const providerRows = db
        .prepare(
          `SELECT COALESCE(${providerParts.join(", ")}) AS name,
                  COALESCE(SUM(t.total_cost_usd), 0) AS cost,
                  ${sumCol("total_input_tokens")} + ${sumCol("total_output_tokens")} + ${sumCol("total_cache_read_tokens")} + ${sumCol("total_cache_write_tokens")} AS tokens
           FROM hx_traces t
           WHERE t.started_at >= ?
           GROUP BY 1
           ORDER BY cost DESC, COUNT(*) DESC
           LIMIT 4`,
        )
        .all(sinceIso);
      snapshot.providers = providerRows.map((row) => {
        const cost = Number(row.cost) || 0;
        return {
          name: String(row.name),
          costUsd: roundMoney(cost),
          tokens: Number(row.tokens) || 0,
          sharePct: sharePct(cost, costUsd),
        };
      });
      if (snapshot.providers.length > 0) {
        const top = snapshot.providers[0];
        snapshot.topProvider = {
          name: top.name,
          costUsd: top.costUsd,
          sharePct: top.sharePct,
        };
      }

      const spanCols = tableColumns(db, "hx_spans");
      if (spanCols.has("trace_id") && spanCols.has("attributes")) {
        const sortedModels = Array.from(
          modelCosts(db, "t.started_at >= ?", [sinceIso]).entries(),
        )
          .map(([name, m]) => ({
            name,
            costUsd: roundMoney(m.cost),
            tokens: m.tokens,
            sharePct: sharePct(m.cost, costUsd),
            rawCost: m.cost,
          }))
          .sort((a, b) => b.rawCost - a.rawCost || b.tokens - a.tokens)
          .slice(0, 4);
        snapshot.models = sortedModels.map(({ name, costUsd: c, tokens: t, sharePct: s }) => ({
          name,
          costUsd: c,
          tokens: t,
          sharePct: s,
        }));
        if (snapshot.models.length > 0) {
          const top = snapshot.models[0];
          snapshot.topModel = {
            name: top.name,
            costUsd: top.costUsd,
            sharePct: top.sharePct,
          };
        }
      }
    }

    return snapshot;
  } finally {
    db.close();
  }
}

async function runStats(flags) {
  const { DatabaseSync } = await requireNodeSqlite();
  const dbPath = resolveDefaultDbPath(flags.db);

  if (!flags.json && dbPath !== ":memory:" && !existsSync(dbPath)) {
    console.log(`No Hextrail database yet at ${dbPath}.`);
    console.log("Run `hextrail` to start capturing local AI agent traces.");
    return;
  }

  let days = null;
  if (flags.days !== undefined) {
    days = Number.parseInt(String(flags.days), 10);
    if (!Number.isInteger(days) || days < 1) {
      console.error(`Invalid --days "${flags.days}". Expected a positive integer.`);
      process.exit(1);
    }
  }

  if (flags.json) {
    const snapshot = buildStatsSnapshot(DatabaseSync, dbPath, days);
    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
    return;
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const hasTraces = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hx_traces'`,
      )
      .get();
    if (!hasTraces) {
      console.log(`Database at ${dbPath} has no Hextrail traces yet.`);
      return;
    }

    const cutoffIso = days
      ? new Date(Date.now() - days * 86_400_000).toISOString()
      : null;
    const whereClause = cutoffIso ? "WHERE started_at >= ?" : "";
    const params = cutoffIso ? [cutoffIso] : [];

    const summary = db
      .prepare(
        `SELECT
           COUNT(*) AS trace_count,
           COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok_count,
           COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS error_count,
           COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) AS running_count,
           COALESCE(SUM(total_input_tokens), 0) AS input_tokens,
           COALESCE(SUM(total_output_tokens), 0) AS output_tokens,
           COALESCE(SUM(total_cache_read_tokens), 0) AS cache_read_tokens,
           COALESCE(SUM(total_cache_write_tokens), 0) AS cache_write_tokens,
           COALESCE(SUM(total_cost_usd), 0) AS cost_usd
         FROM hx_traces ${whereClause}`,
      )
      .get(...params);

    const windowLabel = days ? `Last ${days} day(s)` : "All time";
    console.log("");
    console.log(`Hextrail Stats (${windowLabel})`);
    console.log(`Database: ${dbPath}`);
    console.log("");
    console.log(
      `  Traces:        ${formatInt(summary.trace_count)} (ok: ${formatInt(summary.ok_count)}, error: ${formatInt(summary.error_count)}, running: ${formatInt(summary.running_count)})`,
    );
    console.log(`  Input tokens:  ${formatInt(summary.input_tokens)}`);
    console.log(`  Output tokens: ${formatInt(summary.output_tokens)}`);
    console.log(`  Cache read:    ${formatInt(summary.cache_read_tokens)}`);
    console.log(`  Cache write:   ${formatInt(summary.cache_write_tokens)}`);
    console.log(`  Est. cost:     ${formatUsd(summary.cost_usd)}`);

    const providers = db
      .prepare(
        `SELECT
           COALESCE(NULLIF(TRIM(provider), ''), 'unknown') AS provider,
           COUNT(*) AS traces,
           COALESCE(SUM(total_input_tokens), 0) AS input_tokens,
           COALESCE(SUM(total_output_tokens), 0) AS output_tokens,
           COALESCE(SUM(total_cache_read_tokens), 0) AS cache_read_tokens,
           COALESCE(SUM(total_cost_usd), 0) AS cost_usd
         FROM hx_traces ${whereClause}
         GROUP BY 1
         ORDER BY traces DESC, cost_usd DESC`,
      )
      .all(...params);

    if (providers.length > 0) {
      console.log("");
      console.log("By Provider:");
      printTable(
        ["Provider", "Traces", "Input", "Output", "Cache Read", "Est. Cost"],
        providers.map((p) => [
          p.provider,
          formatInt(p.traces),
          formatInt(p.input_tokens),
          formatInt(p.output_tokens),
          formatInt(p.cache_read_tokens),
          formatUsd(p.cost_usd),
        ]),
      );
    }

    const hasSpans = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hx_spans'`,
      )
      .get();

    if (hasSpans) {
      const spanRows = db
        .prepare(
          `SELECT s.attributes
           FROM hx_spans s
           INNER JOIN hx_traces t ON t.id = s.trace_id
           ${cutoffIso ? "WHERE t.started_at >= ?" : ""}`,
        )
        .all(...params);

      const models = new Map();
      for (const row of spanRows) {
        let attrs;
        try {
          attrs = JSON.parse(row.attributes || "{}");
        } catch {
          continue;
        }
        if (!attrs || typeof attrs !== "object") continue;
        const model =
          typeof attrs.model === "string" && attrs.model.trim()
            ? attrs.model.trim()
            : null;
        if (!model) continue;

        const entry = models.get(model) ?? {
          spans: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cost: 0,
        };
        entry.spans += 1;
        entry.input += readNum(attrs, [
          "inputTokens",
          "input_tokens",
          "promptTokens",
          "prompt_tokens",
        ]);
        entry.output += readNum(attrs, [
          "outputTokens",
          "output_tokens",
          "completionTokens",
          "completion_tokens",
        ]);
        entry.cacheRead += readNum(attrs, [
          "cacheReadTokens",
          "cache_read_tokens",
          "cache_read_input_tokens",
          "cachedTokens",
          "cached_tokens",
        ]);
        entry.cost += readNum(attrs, ["costUsd", "cost_usd"]);
        models.set(model, entry);
      }

      if (models.size > 0) {
        const sortedModels = Array.from(models.entries()).sort(
          (a, b) => b[1].spans - a[1].spans || b[1].input - a[1].input,
        );
        console.log("");
        console.log("By Model:");
        printTable(
          ["Model", "Spans", "Input", "Output", "Cache Read", "Reported Cost"],
          sortedModels.map(([model, m]) => [
            model,
            formatInt(m.spans),
            formatInt(m.input),
            formatInt(m.output),
            formatInt(m.cacheRead),
            formatUsd(m.cost),
          ]),
        );
      }
    }
    console.log("");
  } finally {
    db.close();
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function findSkillFiles(root, maxDepth = 3) {
  if (!existsSync(root) || !isDir(root)) return [];
  const results = [];
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    for (const entry of safeReaddir(dir)) {
      if (
        entry === "node_modules" ||
        entry === ".git" ||
        entry === ".trash" ||
        entry.startsWith(".hx-stage-") ||
        entry.startsWith(".hx-backup-")
      ) {
        continue;
      }
      const full = join(dir, entry);
      if (entry.toLowerCase() === "skill.md") {
        results.push(full);
      } else if (depth < maxDepth && isDir(full)) {
        walk(full, depth + 1);
      }
    }
  }
  walk(root, 0);
  return results;
}

function parseSkillName(content, fallbackName) {
  const blockMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!blockMatch) return fallbackName;
  const fieldMatch = /^name:\s*(.*)$/m.exec(blockMatch[1]);
  if (!fieldMatch) return fallbackName;
  const cleaned = fieldMatch[1].trim().replace(/^["']|["']$/g, "").trim();
  return cleaned || fallbackName;
}

function collectAntigravitySkillDirs(home) {
  const dirs = [
    join(home, ".gemini", "config", "skills"),
    join(home, ".gemini", "antigravity", "skills"),
    join(home, ".gemini", "skills"),
  ];
  const t3AgyRoot = join(home, ".t3", "userdata", "providers", "antigravity");
  if (existsSync(t3AgyRoot) && isDir(t3AgyRoot)) {
    for (const hashDir of safeReaddir(t3AgyRoot)) {
      const base = join(t3AgyRoot, hashDir);
      if (!isDir(base)) continue;
      dirs.push(join(base, "config", "skills"));
      dirs.push(join(base, "config", "plugins"));
      dirs.push(join(base, "antigravity-acp", "builtin", "skills"));
    }
  }
  return dirs;
}

function runSkills() {
  const home = homedir();
  const cwd = process.cwd();

  const specs = [
    {
      id: "claude",
      label: "Claude Code",
      detectDirs: [join(home, ".claude")],
      skillDirs: [join(home, ".claude", "skills"), join(home, ".claude", "plugins")],
    },
    {
      id: "codex",
      label: "Codex",
      detectDirs: [join(home, ".codex")],
      skillDirs: [join(home, ".codex", "skills")],
    },
    {
      id: "antigravity",
      label: "Antigravity",
      detectDirs: [
        join(home, ".gemini"),
        join(home, ".t3", "userdata", "providers", "antigravity"),
      ],
      skillDirs: collectAntigravitySkillDirs(home),
    },
    {
      id: "agents",
      label: "Shared (~/.agents)",
      detectDirs: [join(home, ".agents")],
      skillDirs: [join(home, ".agents", "skills")],
    },
    {
      id: "cursor",
      label: "Cursor",
      detectDirs: [join(home, ".cursor")],
      skillDirs: [join(home, ".cursor", "skills")],
    },
    {
      id: "opencode",
      label: "OpenCode",
      detectDirs: [join(home, ".config", "opencode"), join(home, ".opencode")],
      skillDirs: [
        join(home, ".config", "opencode", "skills"),
        join(home, ".opencode", "skills"),
      ],
    },
    {
      id: "workspace",
      label: "This Repo",
      detectDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
        join(cwd, ".cursor", "skills"),
        join(cwd, ".opencode", "skills"),
      ],
      skillDirs: [
        join(cwd, ".claude", "skills"),
        join(cwd, ".codex", "skills"),
        join(cwd, ".agents", "skills"),
        join(cwd, ".agent", "skills"),
        join(cwd, ".cursor", "skills"),
        join(cwd, ".opencode", "skills"),
      ],
    },
  ];

  const skillMap = new Map();
  const providers = [];

  for (const spec of specs) {
    const existingRoots = spec.skillDirs.filter((d) => existsSync(d) && isDir(d));
    const detected =
      existingRoots.length > 0 ||
      spec.detectDirs.some((d) => existsSync(d) && isDir(d));
    const seenInProvider = new Set();

    for (const root of existingRoots) {
      for (const skillFile of findSkillFiles(root, 3)) {
        const folderName = basename(dirname(skillFile));
        let name = folderName;
        let contentHash = null;

        try {
          const text = readFileSync(skillFile, "utf8");
          name = parseSkillName(text, folderName);
          contentHash = createHash("sha256")
            .update(text.replace(/\r\n/g, "\n").trim(), "utf8")
            .digest("hex");
        } catch {
          // Keep fallback folder name.
        }

        const key = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
        if (!key) continue;
        seenInProvider.add(key);

        let entry = skillMap.get(key);
        if (!entry) {
          entry = { name, providers: new Map() };
          skillMap.set(key, entry);
        }
        if (!entry.providers.has(spec.id)) {
          entry.providers.set(spec.id, { contentHash, sourcePath: skillFile });
        }
      }
    }

    providers.push({
      id: spec.id,
      label: spec.label,
      detected,
      skillCount: seenInProvider.size,
    });
  }

  const detectedNonWorkspaceIds = providers
    .filter((p) => p.detected && p.id !== "workspace")
    .map((p) => p.id);

  const skills = Array.from(skillMap.entries())
    .map(([id, entry]) => {
      const installedIds = Array.from(entry.providers.keys());
      const hashes = new Set(
        Array.from(entry.providers.values())
          .map((v) => v.contentHash)
          .filter(Boolean),
      );
      const hasDrift = installedIds.length >= 2 && hashes.size > 1;
      const missingProviders = detectedNonWorkspaceIds.filter(
        (pid) => !entry.providers.has(pid),
      );
      return {
        id,
        name: entry.name,
        installedIds,
        hasDrift,
        missingProviders,
      };
    })
    .sort((a, b) => b.installedIds.length - a.installedIds.length || a.name.localeCompare(b.name));

  const detectedProvidersCount = providers.filter((p) => p.detected).length;
  const driftedCount = skills.filter((s) => s.hasDrift).length;
  const totalMissingPlacements = skills.reduce(
    (sum, s) => sum + s.missingProviders.length,
    0,
  );

  console.log("");
  console.log("Hextrail Local Skills Inventory");
  console.log("");
  console.log("Providers:");
  printTable(
    ["Provider", "Status", "Skills"],
    providers.map((p) => [
      p.label,
      p.detected ? "detected" : "not found",
      formatInt(p.skillCount),
    ]),
  );

  console.log("");
  console.log("Summary:");
  console.log(`  Detected providers: ${detectedProvidersCount}`);
  console.log(`  Unique skills:      ${skills.length}`);
  console.log(`  Drifted skills:     ${driftedCount}`);
  console.log(`  Missing placements: ${totalMissingPlacements}`);

  if (skills.length > 0) {
    console.log("");
    console.log("Skills:");
    printTable(
      ["Skill", "Installed On", "Drift", "Missing On"],
      skills.map((s) => [
        s.name,
        s.installedIds.join(", "),
        s.hasDrift ? "DRIFT" : "ok",
        s.missingProviders.length > 0 ? s.missingProviders.join(", ") : "-",
      ]),
    );
  }
  console.log("");
}

async function runSync(flags) {
  const baseUrl = String(
    flags.url ?? process.env.HEXTRAIL_BASE_URL ?? "http://127.0.0.1:3737",
  ).replace(/\/+$/, "");
  const endpoint = `${baseUrl}/api/sync/local`;

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `Could not reach Hextrail at ${baseUrl} (${msg}).\nStart the server first with \`hextrail\` (or pass --url <baseUrl>).`,
    );
    process.exit(1);
  }

  if (res.status === 401) {
    console.error(
      `Authentication required at ${endpoint}. Sign in through the web UI or disable password lock for local CLI sync.`,
    );
    process.exit(1);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`Sync failed (${res.status}) at ${endpoint}: ${text}`);
    process.exit(1);
  }

  const data = await res.json();
  console.log("");
  console.log(`Hextrail Sync (${baseUrl})`);
  console.log(
    `  Scanned: ${formatInt(data.scanned)} | Imported: ${formatInt(data.imported)} | Updated: ${formatInt(data.updated)} | Skipped: ${formatInt(data.skipped)}`,
  );

  if (data.byProvider && typeof data.byProvider === "object") {
    const rows = Object.entries(data.byProvider).map(([provider, counts]) => [
      provider,
      formatInt(counts?.imported ?? 0),
      formatInt(counts?.updated ?? 0),
      formatInt(counts?.skipped ?? 0),
    ]);
    if (rows.length > 0) {
      console.log("");
      printTable(["Provider", "Imported", "Updated", "Skipped"], rows);
    }
  }
  console.log("");
}

async function main() {
  const { flags, positionals } = parseFlags(process.argv.slice(2));

  if (flags.help || positionals[0] === "help") {
    printHelp();
    return;
  }

  if (flags.version || positionals[0] === "version") {
    console.log(readCliVersion());
    return;
  }

  const command = positionals[0] ?? "start";

  switch (command) {
    case "start":
      await runStart(flags);
      break;
    case "stats":
      await runStats(flags);
      break;
    case "skills":
      runSkills();
      break;
    case "sync":
      await runSync(flags);
      break;
    default:
      console.error(`Unknown command: ${command}\nRun \`hextrail --help\` for usage.`);
      process.exit(1);
  }
}

await main();
