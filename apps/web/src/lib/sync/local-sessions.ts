import "server-only";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SpanRecord, TraceEnvelope } from "@hextrail/sdk";

/**
 * Privacy-safe local session importer for Claude Code, Codex, and Antigravity.
 *
 * Reads ONLY structural telemetry (timestamps, model, token counts, tool names,
 * workspace basename, error flags) from local JSONL logs. Never stores raw user
 * prompts, file contents, or tool arguments.
 */

export type SyncProvider = "claude" | "codex" | "antigravity";

export interface SyncedSession {
  provider: SyncProvider;
  envelope: TraceEnvelope;
}

const MAX_FILES_PER_PROVIDER = 15;
const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB safety guard
const MAX_SPANS_PER_SESSION = 60;

interface FileEntry {
  path: string;
  mtimeMs: number;
  size: number;
}

function collectFiles(
  root: string,
  predicate: (name: string) => boolean,
  maxDepth: number,
): FileEntry[] {
  if (!existsSync(root)) return [];
  const out: FileEntry[] = [];

  function walk(dir: string, depth: number) {
    if (depth < 0) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isFile() && predicate(entry.name)) {
        try {
          const st = statSync(full);
          if (st.size > 0 && st.size <= MAX_FILE_BYTES) {
            out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore unreadable file
        }
      } else if (entry.isDirectory() && depth > 0) {
        walk(full, depth - 1);
      }
    }
  }

  walk(root, maxDepth);
  return out
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_FILES_PER_PROVIDER);
}

function parseIso(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** Parses a Claude Code `~/.claude/projects/<slug>/<session>.jsonl` file. */
export function parseClaudeSessionFile(filePath: string): TraceEnvelope | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  const sessionId = basename(filePath, ".jsonl");
  const slug = basename(dirname(filePath));
  const spans: SpanRecord[] = [];
  let minTs = Infinity;
  let maxTs = 0;
  let totalTools = 0;
  let llmTurns = 0;
  let anyError = false;

  for (const line of lines) {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = parseIso(obj.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as Record<string, unknown>;
      const model = typeof msg.model === "string" ? msg.model : null;
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : null;

      const inputTokens =
        num(usage?.input_tokens) +
        num(usage?.cache_creation_input_tokens) +
        num(usage?.cache_read_input_tokens);
      const outputTokens = num(usage?.output_tokens);

      if ((model || inputTokens > 0 || outputTokens > 0) && spans.length < MAX_SPANS_PER_SESSION) {
        llmTurns += 1;
        const iso = new Date(ts ?? Date.now()).toISOString();
        spans.push({
          spanId: `spn_llm_${llmTurns}`,
          name: model ? `llm.${model}` : "llm.turn",
          kind: "llm",
          startedAt: iso,
          endedAt: iso,
          status: "ok",
          attributes: {
            provider: "claude-code",
            ...(model ? { model } : {}),
            inputTokens,
            outputTokens,
            cacheReadTokens: num(usage?.cache_read_input_tokens),
          },
        });
      }

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "tool_use"
          ) {
            totalTools += 1;
            const toolName = String((block as Record<string, unknown>).name ?? "tool");
            if (spans.length < MAX_SPANS_PER_SESSION) {
              const iso = new Date(ts ?? Date.now()).toISOString();
              spans.push({
                spanId: `spn_tool_${totalTools}`,
                name: `tool.${toolName}`,
                kind: "tool",
                startedAt: iso,
                endedAt: iso,
                status: "ok",
                attributes: { provider: "claude-code", tool: toolName },
              });
            }
          }
        }
      }
    }

    if (obj.isApiErrorMessage === true) {
      anyError = true;
    }
  }

  if (spans.length === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  const projectLabel = slug.split("--").at(-1) || slug;

  return {
    schemaVersion: 1,
    trace: {
      traceId: `local_claude_${sessionId}`,
      name: `claude-code · ${projectLabel}`.slice(0, 120),
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      environment: "local",
      metadata: {
        provider: "claude-code",
        source: "local-sync",
        workspace: projectLabel,
        llmTurns,
        toolCalls: totalTools,
      },
    },
    spans,
  };
}

/** Parses a Codex `~/.codex/sessions/.../*.jsonl` file. */
export function parseCodexSessionFile(filePath: string): TraceEnvelope | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  const fallbackId = basename(filePath, ".jsonl");
  let sessionId = fallbackId;
  let repoName = "workspace";
  let model: string | null = null;
  let minTs = Infinity;
  let maxTs = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let cachedInput = 0;
  let toolCount = 0;
  let anyError = false;
  const toolSpans: SpanRecord[] = [];

  for (const line of lines) {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = parseIso(obj.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const payload =
      obj.payload && typeof obj.payload === "object"
        ? (obj.payload as Record<string, unknown>)
        : null;
    if (!payload) continue;

    if (obj.type === "session_meta") {
      if (typeof payload.session_id === "string" && payload.session_id) {
        sessionId = payload.session_id;
      } else if (typeof payload.id === "string" && payload.id) {
        sessionId = payload.id;
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        repoName = basename(payload.cwd) || repoName;
      }
    }

    if (obj.type === "turn_context") {
      if (typeof payload.model === "string" && payload.model) {
        model = payload.model;
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        repoName = basename(payload.cwd) || repoName;
      }
    }

    if (obj.type === "event_msg" && payload.type === "token_count") {
      const info =
        payload.info && typeof payload.info === "object"
          ? (payload.info as Record<string, unknown>)
          : null;
      const usage =
        info?.total_token_usage && typeof info.total_token_usage === "object"
          ? (info.total_token_usage as Record<string, unknown>)
          : null;
      if (usage) {
        totalInput = Math.max(totalInput, num(usage.input_tokens));
        cachedInput = Math.max(cachedInput, num(usage.cached_input_tokens));
        totalOutput = Math.max(
          totalOutput,
          num(usage.output_tokens) + num(usage.reasoning_output_tokens),
        );
      }
    }

    if (obj.type === "event_msg" && payload.type === "turn_aborted") {
      anyError = true;
    }

    if (
      obj.type === "response_item" &&
      (payload.type === "function_call" || payload.type === "custom_tool_call")
    ) {
      toolCount += 1;
      const toolName = typeof payload.name === "string" ? payload.name : "tool";
      if (toolSpans.length < MAX_SPANS_PER_SESSION - 1) {
        const iso = new Date(ts ?? Date.now()).toISOString();
        toolSpans.push({
          spanId: `spn_tool_${toolCount}`,
          name: `tool.${toolName}`,
          kind: "tool",
          startedAt: iso,
          endedAt: iso,
          status: "ok",
          attributes: { provider: "codex", tool: toolName },
        });
      }
    }
  }

  if (totalInput === 0 && totalOutput === 0 && toolSpans.length === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  const spans: SpanRecord[] = [];
  if (totalInput > 0 || totalOutput > 0 || model) {
    spans.push({
      spanId: "spn_llm_summary",
      name: model ? `llm.${model}` : "llm.codex",
      kind: "llm",
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      attributes: {
        provider: "codex",
        model: model ?? "codex",
        inputTokens: totalInput,
        outputTokens: totalOutput,
        cachedInputTokens: cachedInput,
      },
    });
  }
  spans.push(...toolSpans);

  return {
    schemaVersion: 1,
    trace: {
      traceId: `local_codex_${sessionId}`,
      name: `codex · ${repoName}`.slice(0, 120),
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      environment: "local",
      metadata: {
        provider: "codex",
        source: "local-sync",
        workspace: repoName,
        model: model ?? "codex",
        toolCalls: toolCount,
      },
    },
    spans,
  };
}

/** Parses an Antigravity `brain/<convId>/.system_generated/logs/transcript.jsonl` file. */
export function parseAntigravityTranscript(filePath: string): TraceEnvelope | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  // Path shape: .../brain/<convId>/.system_generated/logs/transcript.jsonl
  const convId = basename(dirname(dirname(dirname(filePath))));
  const spans: SpanRecord[] = [];
  let minTs = Infinity;
  let maxTs = 0;
  let llmTurns = 0;
  let toolCount = 0;
  let anyError = false;

  for (const line of lines) {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = parseIso(obj.created_at);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    if (obj.type === "PLANNER_RESPONSE") {
      const model = typeof obj.model === "string" && obj.model ? obj.model : "antigravity";
      const inputTokens = num(obj.input_tokens);
      const outputTokens = num(obj.output_tokens);
      const cacheReadTokens = num(obj.cache_read_tokens);
      const isErr = String(obj.status ?? "").toLowerCase().includes("error");
      if (isErr) anyError = true;

      llmTurns += 1;
      if (spans.length < MAX_SPANS_PER_SESSION) {
        const iso = new Date(ts ?? Date.now()).toISOString();
        spans.push({
          spanId: `spn_llm_${llmTurns}`,
          name: `llm.${model}`,
          kind: "llm",
          startedAt: iso,
          endedAt: iso,
          status: isErr ? "error" : "ok",
          attributes: {
            provider: "antigravity",
            model,
            inputTokens,
            outputTokens,
            cacheReadTokens,
          },
        });
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const call of obj.tool_calls) {
          toolCount += 1;
          const rec = call && typeof call === "object" ? (call as Record<string, unknown>) : null;
          const toolName = String(rec?.name ?? rec?.tool_name ?? "tool");
          if (spans.length < MAX_SPANS_PER_SESSION) {
            const iso = new Date(ts ?? Date.now()).toISOString();
            spans.push({
              spanId: `spn_tool_${toolCount}`,
              name: `tool.${toolName}`,
              kind: "tool",
              startedAt: iso,
              endedAt: iso,
              status: "ok",
              attributes: { provider: "antigravity", tool: toolName },
            });
          }
        }
      }
    }
  }

  if (spans.length === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  return {
    schemaVersion: 1,
    trace: {
      traceId: `local_antigravity_${convId}`,
      name: `antigravity · ${convId.slice(0, 8)}`,
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      environment: "local",
      metadata: {
        provider: "antigravity",
        source: "local-sync",
        conversationId: convId,
        llmTurns,
        toolCalls: toolCount,
      },
    },
    spans,
  };
}

/** Collects recent sessions across Claude Code, Codex, and Antigravity. */
export function scanLocalAgentSessions(
  options: { home?: string } = {},
): SyncedSession[] {
  const home = options.home ?? homedir();
  const sessions: SyncedSession[] = [];

  // 1. Claude Code
  const claudeFiles = collectFiles(
    join(home, ".claude", "projects"),
    (name) => name.endsWith(".jsonl"),
    3,
  );
  for (const file of claudeFiles) {
    const env = parseClaudeSessionFile(file.path);
    if (env) sessions.push({ provider: "claude", envelope: env });
  }

  // 2. Codex
  const codexFiles = collectFiles(
    join(home, ".codex", "sessions"),
    (name) => name.endsWith(".jsonl"),
    5,
  );
  for (const file of codexFiles) {
    const env = parseCodexSessionFile(file.path);
    if (env) sessions.push({ provider: "codex", envelope: env });
  }

  // 3. Antigravity
  const agyFiles = collectFiles(
    join(home, ".t3", "userdata", "providers", "antigravity"),
    (name) => name === "transcript.jsonl",
    6,
  );
  for (const file of agyFiles) {
    const env = parseAntigravityTranscript(file.path);
    if (env) sessions.push({ provider: "antigravity", envelope: env });
  }

  return sessions;
}
