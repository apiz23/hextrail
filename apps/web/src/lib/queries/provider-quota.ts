import "server-only";

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Local-only readers for provider plan quotas and OpenCode usage.
 *
 * Reads only local session/cache files and SQLite databases — never makes
 * outbound HTTP requests and never touches credentials.
 */

export interface PlanWindow {
  usedPercent: number | null;
  resetsAt: string | null;
}

export interface ProviderQuota {
  provider: string;
  fiveHour: PlanWindow;
  weekly: PlanWindow;
  limitName: string | null;
  capturedAt: string;
}

export interface OpenCodeWindowUsage {
  costUsd: number;
  tokens: number;
  calls: number;
  sessions: number;
}

export interface OpenCodeUsage {
  fiveHour: OpenCodeWindowUsage;
  weekly: OpenCodeWindowUsage;
  today: OpenCodeWindowUsage;
}

const CACHE_TTL_MS = 30_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_CODEX_FILES = 8;
const MAX_CLAUDE_BACKUPS = 5;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface RawPlanWindow {
  usedPercent: number | null;
  resetsAt: string | null;
}

interface RawProviderQuota {
  provider: string;
  fiveHour: RawPlanWindow;
  weekly: RawPlanWindow;
  limitName: string | null;
  capturedAt: string;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

let codexCache: CacheEntry<RawProviderQuota | null> | null = null;
let claudeCache: CacheEntry<RawProviderQuota | null> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
    return null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Treat values under 1e12 as epoch seconds, otherwise epoch milliseconds.
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return null;
}

function epochSecondsToIso(value: unknown): string | null {
  const num = finiteNumber(value);
  if (num === null || num <= 0) return null;
  const date = new Date(num * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Normalize a plan window against the current time.
 * If `resetsAt` is in the past, the window has rolled over -> 0% used, null reset.
 */
function normalizePlanWindow(raw: RawPlanWindow, nowMs: number): PlanWindow {
  const pct = raw.usedPercent !== null ? clampPercent(raw.usedPercent) : null;
  if (raw.resetsAt) {
    const resetMs = Date.parse(raw.resetsAt);
    if (Number.isFinite(resetMs)) {
      if (resetMs <= nowMs) {
        return { usedPercent: 0, resetsAt: null };
      }
      return { usedPercent: pct, resetsAt: new Date(resetMs).toISOString() };
    }
  }
  return { usedPercent: pct, resetsAt: null };
}

function materializeQuota(
  raw: RawProviderQuota | null,
  nowMs: number,
): ProviderQuota | null {
  if (!raw) return null;
  return {
    provider: raw.provider,
    fiveHour: normalizePlanWindow(raw.fiveHour, nowMs),
    weekly: normalizePlanWindow(raw.weekly, nowMs),
    limitName: raw.limitName,
    capturedAt: raw.capturedAt,
  };
}

// ---------------------------------------------------------------------------
// Codex quota reader (~/.codex/sessions/**/rollout-*.jsonl)
// ---------------------------------------------------------------------------

interface FileCandidate {
  filePath: string;
  mtimeMs: number;
  size: number;
}

function collectCodexRolloutFiles(
  dir: string,
  out: FileCandidate[],
  depth = 0,
): void {
  if (depth > 8) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCodexRolloutFiles(fullPath, out, depth + 1);
    } else if (
      entry.isFile() &&
      entry.name.startsWith("rollout-") &&
      entry.name.endsWith(".jsonl")
    ) {
      try {
        const stats = statSync(fullPath);
        out.push({
          filePath: fullPath,
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
      } catch {
        // Ignore files that disappear or cannot be stat'd.
      }
    }
  }
}

function extractCodexWindow(raw: unknown): RawPlanWindow {
  if (!isRecord(raw)) return { usedPercent: null, resetsAt: null };
  return {
    usedPercent: finiteNumber(raw.used_percent),
    resetsAt: epochSecondsToIso(raw.resets_at),
  };
}

/**
 * Open once and validate size/type via `fstatSync` on the descriptor so the file
 * cannot be swapped or grow past `maxBytes` between check and read.
 */
function readBoundedTextFile(
  filePath: string,
  maxBytes: number = MAX_FILE_BYTES,
): { content: string; mtimeMs: number } | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return {
      content: readFileSync(fd, "utf8"),
      mtimeMs: stats.mtimeMs,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore descriptor close errors on read-only handles.
      }
    }
  }
}

function readBoundedJsonFile(
  filePath: string,
  maxBytes: number = MAX_FILE_BYTES,
): { data: unknown; mtimeMs: number } | null {
  const file = readBoundedTextFile(filePath, maxBytes);
  if (!file) return null;
  try {
    return {
      data: JSON.parse(file.content),
      mtimeMs: file.mtimeMs,
    };
  } catch {
    return null;
  }
}

function parseCodexRolloutFile(
  candidate: FileCandidate,
): RawProviderQuota | null {
  const file = readBoundedTextFile(candidate.filePath);
  if (!file) return null;

  const lines = file.content.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line || !line.includes("rate_limits") || !line.includes("token_count")) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(parsed) || parsed.type !== "event_msg") continue;
    const payload = parsed.payload;
    if (!isRecord(payload) || payload.type !== "token_count") continue;
    const rateLimits = payload.rate_limits;
    if (!isRecord(rateLimits)) continue;

    const primary = extractCodexWindow(rateLimits.primary);
    const secondary = extractCodexWindow(rateLimits.secondary);
    if (
      primary.usedPercent === null &&
      primary.resetsAt === null &&
      secondary.usedPercent === null &&
      secondary.resetsAt === null
    ) {
      continue;
    }

    const limitName =
      typeof rateLimits.limit_name === "string" && rateLimits.limit_name.trim()
        ? rateLimits.limit_name.trim()
        : null;
    const capturedAt =
      toIsoTimestamp(parsed.timestamp) ??
      new Date(candidate.mtimeMs).toISOString();

    return {
      provider: "codex",
      fiveHour: primary,
      weekly: secondary,
      limitName,
      capturedAt,
    };
  }

  return null;
}

function loadRawCodexQuota(): RawProviderQuota | null {
  const sessionsDir = join(homedir(), ".codex", "sessions");
  if (!existsSync(sessionsDir)) return null;

  const candidates: FileCandidate[] = [];
  collectCodexRolloutFiles(sessionsDir, candidates);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let inspected = 0;
  for (const candidate of candidates) {
    if (inspected >= MAX_CODEX_FILES) break;
    inspected += 1;
    if (candidate.size > MAX_FILE_BYTES) continue;

    const snapshot = parseCodexRolloutFile(candidate);
    if (snapshot) return snapshot;
  }

  return null;
}

export function readCodexQuota(nowMs: number = Date.now()): ProviderQuota | null {
  if (codexCache && codexCache.expiresAt > nowMs) {
    return materializeQuota(codexCache.value, nowMs);
  }
  const raw = loadRawCodexQuota();
  codexCache = { expiresAt: nowMs + CACHE_TTL_MS, value: raw };
  return materializeQuota(raw, nowMs);
}

// ---------------------------------------------------------------------------
// Claude quota reader (~/.claude.json, backups, /tmp statusline cache)
// ---------------------------------------------------------------------------

function extractClaudeWindow(raw: unknown): RawPlanWindow {
  if (!isRecord(raw)) return { usedPercent: null, resetsAt: null };
  const usedPercent =
    finiteNumber(raw.utilization_precise) ??
    finiteNumber(raw.utilization) ??
    finiteNumber(raw.used_percentage);
  const resetsAt = toIsoTimestamp(raw.resets_at);
  return { usedPercent, resetsAt };
}

function hasAnyWindowData(
  fiveHour: RawPlanWindow,
  weekly: RawPlanWindow,
): boolean {
  return (
    fiveHour.usedPercent !== null ||
    fiveHour.resetsAt !== null ||
    weekly.usedPercent !== null ||
    weekly.resetsAt !== null
  );
}

function parseClaudeConfigFile(filePath: string): RawProviderQuota | null {
  const file = readBoundedJsonFile(filePath);
  if (!file) return null;
  const { data: parsed, mtimeMs } = file;

  if (!isRecord(parsed)) return null;
  const cached = parsed.cachedUsageUtilization;
  if (!isRecord(cached)) return null;
  const utilization = cached.utilization;
  if (!isRecord(utilization)) return null;

  const fiveHour = extractClaudeWindow(utilization.five_hour);
  const weekly = extractClaudeWindow(utilization.seven_day);
  if (!hasAnyWindowData(fiveHour, weekly)) return null;

  const breakdown = isRecord(utilization.seven_day_breakdown)
    ? utilization.seven_day_breakdown
    : null;
  const capturedAt =
    toIsoTimestamp(cached.fetchedAtMs) ??
    toIsoTimestamp(breakdown?.as_of) ??
    new Date(mtimeMs).toISOString();

  return {
    provider: "claude",
    fiveHour,
    weekly,
    limitName: null,
    capturedAt,
  };
}

function parseClaudeStatuslineCache(filePath: string): RawProviderQuota | null {
  // Read directly without pre-checking existence/stat or calling openSync on a
  // `/tmp` path (which triggers temp-file creation / TOCTOU alerts).
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  if (content.length > MAX_FILE_BYTES) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;
  const container = isRecord(parsed.rate_limits)
    ? parsed.rate_limits
    : isRecord(parsed.utilization)
      ? parsed.utilization
      : parsed;

  const fiveHour = extractClaudeWindow(container.five_hour);
  const weekly = extractClaudeWindow(container.seven_day);
  if (!hasAnyWindowData(fiveHour, weekly)) return null;

  let capturedAt =
    toIsoTimestamp(parsed.fetchedAtMs) ??
    toIsoTimestamp(parsed.updated_at) ??
    toIsoTimestamp(parsed.timestamp);
  if (!capturedAt) {
    try {
      capturedAt = new Date(statSync(filePath).mtimeMs).toISOString();
    } catch {
      capturedAt = new Date().toISOString();
    }
  }

  return {
    provider: "claude",
    fiveHour,
    weekly,
    limitName: null,
    capturedAt,
  };
}

function loadRawClaudeQuota(): RawProviderQuota | null {
  const home = homedir();

  // 1. Primary ~/.claude.json
  const primary = parseClaudeConfigFile(join(home, ".claude.json"));
  if (primary) return primary;

  // 2. Newest ~/.claude/backups/.claude.json.backup.* (at most 5)
  const backupsDir = join(home, ".claude", "backups");
  if (existsSync(backupsDir)) {
    try {
      const candidates: { filePath: string; mtimeMs: number }[] = [];
      for (const entry of readdirSync(backupsDir, { withFileTypes: true })) {
        if (
          !entry.isFile() ||
          !entry.name.startsWith(".claude.json.backup.")
        ) {
          continue;
        }
        const fullPath = join(backupsDir, entry.name);
        try {
          candidates.push({
            filePath: fullPath,
            mtimeMs: statSync(fullPath).mtimeMs,
          });
        } catch {
          // Ignore unreadable backup entries.
        }
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const candidate of candidates.slice(0, MAX_CLAUDE_BACKUPS)) {
        const snapshot = parseClaudeConfigFile(candidate.filePath);
        if (snapshot) return snapshot;
      }
    } catch {
      // Ignore backup directory read errors.
    }
  }

  // 3. Fallback /tmp/claude/statusline-usage-cache.json
  return parseClaudeStatuslineCache("/tmp/claude/statusline-usage-cache.json");
}

export function readClaudeQuota(nowMs: number = Date.now()): ProviderQuota | null {
  if (claudeCache && claudeCache.expiresAt > nowMs) {
    return materializeQuota(claudeCache.value, nowMs);
  }
  const raw = loadRawClaudeQuota();
  claudeCache = { expiresAt: nowMs + CACHE_TTL_MS, value: raw };
  return materializeQuota(raw, nowMs);
}

// ---------------------------------------------------------------------------
// OpenCode local SQLite usage reader (~/.local/share/opencode/opencode.db)
// ---------------------------------------------------------------------------

interface OpenCodeAccumulator {
  costUsd: number;
  tokens: number;
  calls: number;
  sessions: Set<string>;
}

function createAccumulator(): OpenCodeAccumulator {
  return { costUsd: 0, tokens: 0, calls: 0, sessions: new Set<string>() };
}

function addToAccumulator(
  acc: OpenCodeAccumulator,
  costUsd: number,
  tokens: number,
  sessionId: string | null,
): void {
  acc.costUsd += costUsd;
  acc.tokens += tokens;
  acc.calls += 1;
  if (sessionId) acc.sessions.add(sessionId);
}

function finalizeAccumulator(acc: OpenCodeAccumulator): OpenCodeWindowUsage {
  return {
    costUsd: acc.costUsd,
    tokens: acc.tokens,
    calls: acc.calls,
    sessions: acc.sessions.size,
  };
}

export function readOpenCodeUsage(
  nowMs: number = Date.now(),
): OpenCodeUsage | null {
  const dbPath = join(homedir(), ".local", "share", "opencode", "opencode.db");
  if (!existsSync(dbPath)) return null;

  const fiveHourCutoffMs = nowMs - FIVE_HOURS_MS;
  const weeklyCutoffMs = nowMs - SEVEN_DAYS_MS;
  const startOfDay = new Date(nowMs);
  startOfDay.setHours(0, 0, 0, 0);
  const todayCutoffMs = startOfDay.getTime();
  const minCutoffMs = Math.min(fiveHourCutoffMs, weeklyCutoffMs, todayCutoffMs);

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });

    const fiveHour = createAccumulator();
    const weekly = createAccumulator();
    const today = createAccumulator();
    const windows = [
      { cutoff: fiveHourCutoffMs, acc: fiveHour },
      { cutoff: weeklyCutoffMs, acc: weekly },
      { cutoff: todayCutoffMs, acc: today },
    ];

    // Newer OpenCode builds store per-session aggregates in `session_v2` and
    // message rows in `session_message`; older builds used `message`/`part`.
    const hasSessionV2 = Boolean(
      db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'`,
        )
        .get(),
    );

    if (hasSessionV2) {
      const sessions = db
        .prepare(
          `SELECT id, cost, tokens_input, tokens_output, tokens_reasoning,
                  tokens_cache_read, tokens_cache_write, time_updated
           FROM session_v2
           WHERE time_updated >= ?`,
        )
        .all(minCutoffMs) as {
        id: string;
        cost: number | null;
        tokens_input: number | null;
        tokens_output: number | null;
        tokens_reasoning: number | null;
        tokens_cache_read: number | null;
        tokens_cache_write: number | null;
        time_updated: number | null;
      }[];

      for (const session of sessions) {
        const updatedMs = Number(session.time_updated);
        if (!Number.isFinite(updatedMs)) continue;
        const costUsd = nonNegativeNumber(session.cost);
        const tokens =
          nonNegativeNumber(session.tokens_input) +
          nonNegativeNumber(session.tokens_output) +
          nonNegativeNumber(session.tokens_reasoning) +
          nonNegativeNumber(session.tokens_cache_read) +
          nonNegativeNumber(session.tokens_cache_write);
        if (costUsd <= 0 && tokens <= 0) continue;

        for (const window of windows) {
          if (updatedMs < window.cutoff) continue;
          addToAccumulator(window.acc, costUsd, tokens, session.id);
        }
      }

      // Session aggregates carry no per-message call count; count assistant
      // messages instead (reset the per-session increments first).
      fiveHour.calls = 0;
      weekly.calls = 0;
      today.calls = 0;

      const messages = db
        .prepare(
          `SELECT session_id, time_created
           FROM session_message
           WHERE type = 'assistant' AND time_created >= ?`,
        )
        .all(minCutoffMs) as {
        session_id: string | null;
        time_created: number | null;
      }[];

      for (const message of messages) {
        const createdMs = Number(message.time_created);
        if (!Number.isFinite(createdMs)) continue;
        for (const window of windows) {
          if (createdMs < window.cutoff) continue;
          window.acc.calls += 1;
        }
      }

      return {
        fiveHour: finalizeAccumulator(fiveHour),
        weekly: finalizeAccumulator(weekly),
        today: finalizeAccumulator(today),
      };
    }

    const rows = db
      .prepare(
        `SELECT session_id, time_created, data
         FROM message
         WHERE time_created >= ?`,
      )
      .all(minCutoffMs) as {
      session_id: string | null;
      time_created: number;
      data: string;
    }[];

    for (const row of rows) {
      const createdMs = Number(row.time_created);
      if (!Number.isFinite(createdMs) || typeof row.data !== "string") {
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(row.data);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;

      const costUsd = nonNegativeNumber(parsed.cost);
      const tokensObj = isRecord(parsed.tokens) ? parsed.tokens : null;

      // Skip prompt/user rows that carry neither token metrics nor cost.
      if (!tokensObj && costUsd <= 0) continue;

      let tokens = 0;
      if (tokensObj) {
        const cacheObj = isRecord(tokensObj.cache) ? tokensObj.cache : null;
        const summed =
          nonNegativeNumber(tokensObj.input) +
          nonNegativeNumber(tokensObj.output) +
          nonNegativeNumber(tokensObj.reasoning) +
          (cacheObj ? nonNegativeNumber(cacheObj.read) : 0) +
          (cacheObj ? nonNegativeNumber(cacheObj.write) : 0);
        tokens = summed > 0 ? summed : nonNegativeNumber(tokensObj.total);
      }

      const sessionId =
        typeof row.session_id === "string" && row.session_id.trim()
          ? row.session_id
          : null;

      if (createdMs >= fiveHourCutoffMs) {
        addToAccumulator(fiveHour, costUsd, tokens, sessionId);
      }
      if (createdMs >= weeklyCutoffMs) {
        addToAccumulator(weekly, costUsd, tokens, sessionId);
      }
      if (createdMs >= todayCutoffMs) {
        addToAccumulator(today, costUsd, tokens, sessionId);
      }
    }

    return {
      fiveHour: finalizeAccumulator(fiveHour),
      weekly: finalizeAccumulator(weekly),
      today: finalizeAccumulator(today),
    };
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors on read-only handles.
      }
    }
  }
}
