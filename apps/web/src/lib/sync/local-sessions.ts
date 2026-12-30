import "server-only";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SpanRecord, TraceEnvelope } from "@hextrail/sdk";

import { estimateSpanCostUsd, type CostOptions } from "@/lib/queries/pricing";

/**
 * Privacy-safe local session importer for Claude Code, Codex, Antigravity,
 * and Gemini CLI.
 *
 * Reads ONLY structural telemetry (timestamps, model, token counts, tool names,
 * workspace basename, error flags, and normalized skill slugs) from local logs.
 * Never stores raw user prompts, file contents, or tool arguments.
 */

export type SyncProvider = "claude" | "codex" | "antigravity" | "gemini";

export interface SyncedSession {
  provider: SyncProvider;
  envelope: TraceEnvelope;
  filePath: string;
  mtimeMs: number;
  fileSize: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCostUsd: number;
  skillsUsed: string[];
}

export interface ScanLocalSessionsOptions {
  home?: string;
  maxFilesPerProvider?: number;
  sinceMtimeByPath?: ReadonlyMap<string, number>;
}

interface ModelBreakdownBucket {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

interface ParsedSession {
  envelope: TraceEnvelope;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCostUsd: number;
  skillsUsed: string[];
}

interface FileEntry {
  path: string;
  mtimeMs: number;
  size: number;
}

const DEFAULT_MAX_FILES_PER_PROVIDER = 100;
const MAX_FILE_BYTES = 256 * 1024 * 1024; // Safety guard; long sessions reach 90 MB.
/** Files above this size are re-read at most every `LARGE_FILE_RESYNC_MS` while they grow. */
const LARGE_FILE_BYTES = 25 * 1024 * 1024;
const LARGE_FILE_RESYNC_MS = 5 * 60_000;

/** Raise when a parser change must correct sessions that are already imported. */
export const SYNC_PARSER_VERSION = 4;
const MAX_SPANS_PER_SESSION = 60;
const MAX_INDIVIDUAL_SPANS_PER_SESSION = 55;

const SKILL_PATH_REGEX =
  /(?:^|[^a-zA-Z0-9_-])skills\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,80})\/SKILL\.md(?=$|[^a-zA-Z0-9_.-])/gi;
const SKILL_TOOL_NAMES = new Set(["skill", "activate_skill", "use_skill"]);
const SKILL_SLUG_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,80}$/;

function collectFiles(
  root: string,
  predicate: (name: string, fullPath: string) => boolean,
  maxDepth: number,
  maxFiles = DEFAULT_MAX_FILES_PER_PROVIDER,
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
      if (entry.isFile() && predicate(entry.name, full)) {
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
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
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

/** Cross-platform basename that handles both `/` and `\` regardless of host OS. */
function crossPlatformBasename(p: string): string {
  const trimmed = p.replace(/[/\\]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[/\\]+/);
  return parts.at(-1) ?? "";
}

function addSkillSlug(slug: string, out: Set<string>): void {
  const normalized = slug.trim().toLowerCase();
  if (!normalized || normalized === "." || normalized === "..") return;
  out.add(normalized);
}

function extractSkillsFromPathOrText(raw: string, out: Set<string>): void {
  if (!raw || !raw.toLowerCase().includes("skill")) return;
  const normalized = raw.replace(/\\\//g, "/").replace(/\\+/g, "/");
  SKILL_PATH_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SKILL_PATH_REGEX.exec(normalized)) !== null) {
    if (match[1]) {
      addSkillSlug(match[1], out);
    }
  }
}

function extractSkillsFromToolCall(toolName: string, argsRaw: unknown, out: Set<string>): void {
  let parsed: unknown = argsRaw;
  if (typeof argsRaw === "string") {
    extractSkillsFromPathOrText(argsRaw, out);
    const trimmed = argsRaw.trim();
    if (trimmed.startsWith("{")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = trimmed;
      }
    }
  }

  const isSkillTool = SKILL_TOOL_NAMES.has(toolName.trim().toLowerCase());

  if (typeof parsed === "string") {
    extractSkillsFromPathOrText(parsed, out);
    if (isSkillTool && SKILL_SLUG_REGEX.test(parsed.trim())) {
      addSkillSlug(parsed, out);
    }
    return;
  }

  if (!parsed || typeof parsed !== "object") return;
  const rec = parsed as Record<string, unknown>;

  for (const val of Object.values(rec)) {
    if (typeof val === "string") {
      extractSkillsFromPathOrText(val, out);
    }
  }

  if (isSkillTool) {
    for (const key of ["skill", "name", "skill_name", "slug", "skillSlug", "id"]) {
      const candidate = rec[key];
      if (typeof candidate === "string" && candidate.trim()) {
        const beforeCount = out.size;
        extractSkillsFromPathOrText(candidate, out);
        if (out.size === beforeCount && SKILL_SLUG_REGEX.test(candidate.trim())) {
          addSkillSlug(candidate, out);
        }
      }
    }
  }
}

function scanObjectForSkills(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > 8 || node === null || node === undefined) return;
  if (typeof node === "string") {
    extractSkillsFromPathOrText(node, out);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      scanObjectForSkills(item, out, depth + 1);
    }
    return;
  }
  if (typeof node === "object") {
    for (const val of Object.values(node as Record<string, unknown>)) {
      scanObjectForSkills(val, out, depth + 1);
    }
  }
}

function recordModelTurn(
  buckets: Map<string, ModelBreakdownBucket>,
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  explicitCostUsd?: number | null,
  options: CostOptions = { singleRequest: true },
): number {
  const costUsd = estimateSpanCostUsd(
    model,
    inputTokens,
    outputTokens,
    explicitCostUsd,
    cacheReadTokens,
    cacheWriteTokens,
    undefined,
    options,
  );
  const key = model ?? "unknown";
  const bucket = buckets.get(key) ?? {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  };
  bucket.calls += 1;
  bucket.inputTokens += inputTokens;
  bucket.outputTokens += outputTokens;
  bucket.cacheReadTokens += cacheReadTokens;
  bucket.cacheWriteTokens += cacheWriteTokens;
  bucket.costUsd += costUsd;
  buckets.set(key, bucket);
  return costUsd;
}

function pickPrimaryModel(
  buckets: ReadonlyMap<string, ModelBreakdownBucket>,
  fallback: string | null,
): string | null {
  let bestKey: string | null = null;
  let bestScore = -1;
  for (const [key, bucket] of buckets.entries()) {
    if (key === "unknown") continue;
    const score = bucket.inputTokens + bucket.outputTokens + bucket.calls;
    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }
  return bestKey ?? fallback;
}

function serializeBreakdown(
  buckets: ReadonlyMap<string, ModelBreakdownBucket>,
): Record<string, ModelBreakdownBucket> {
  const out: Record<string, ModelBreakdownBucket> = {};
  for (const [key, bucket] of buckets.entries()) {
    out[key] = bucket;
  }
  return out;
}

interface OverflowBucket {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  explicitCostUsd: number;
  allExplicitCost: boolean;
  anyError: boolean;
  minTs: number;
  maxTs: number;
}

function recordOverflowTurn(
  overflowByModel: Map<string, OverflowBucket>,
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  turnCost: number,
  ts: number,
  explicitCost: number | null = null,
  isError = false,
): void {
  const key = model ?? "unknown";
  const bucket = overflowByModel.get(key) ?? {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    explicitCostUsd: 0,
    allExplicitCost: true,
    anyError: false,
    minTs: ts,
    maxTs: ts,
  };
  bucket.calls += 1;
  bucket.inputTokens += inputTokens;
  bucket.outputTokens += outputTokens;
  bucket.cacheReadTokens += cacheReadTokens;
  bucket.cacheWriteTokens += cacheWriteTokens;
  bucket.costUsd += turnCost;
  if (explicitCost !== null) {
    bucket.explicitCostUsd += explicitCost;
  } else {
    bucket.allExplicitCost = false;
  }
  if (isError) bucket.anyError = true;
  if (ts < bucket.minTs) bucket.minTs = ts;
  if (ts > bucket.maxTs) bucket.maxTs = ts;
  overflowByModel.set(key, bucket);
}

function appendOverflowSpans(
  spans: SpanRecord[],
  overflowByModel: ReadonlyMap<string, OverflowBucket>,
  providerAttr: string,
): void {
  let idx = 0;
  for (const [modelKey, bucket] of overflowByModel.entries()) {
    idx += 1;
    const startIso = new Date(bucket.minTs).toISOString();
    const endIso = new Date(Math.max(bucket.minTs, bucket.maxTs)).toISOString();
    spans.push({
      spanId: `spn_llm_overflow_${idx}`,
      name:
        modelKey !== "unknown"
          ? `llm.${modelKey} (+${bucket.calls} turns)`
          : `llm.overflow (+${bucket.calls} turns)`,
      kind: "llm",
      startedAt: startIso,
      endedAt: endIso,
      status: bucket.anyError ? "error" : "ok",
      attributes: {
        provider: providerAttr,
        ...(modelKey !== "unknown" ? { model: modelKey } : {}),
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cacheReadTokens: bucket.cacheReadTokens,
        cacheWriteTokens: bucket.cacheWriteTokens,
        overflowTurns: bucket.calls,
        ...(bucket.allExplicitCost
          ? { costUsd: bucket.explicitCostUsd }
          : { estimatedCostUsd: bucket.costUsd }),
      },
    });
  }
}

function extractAntigravityConvId(filePath: string): string {
  const parts = filePath.split(/[/\\]+/).filter(Boolean);
  const brainIdx = parts.lastIndexOf("brain");
  if (brainIdx !== -1 && brainIdx + 1 < parts.length) {
    return parts[brainIdx + 1];
  }
  const fallback = basename(dirname(dirname(dirname(filePath))));
  return fallback || basename(dirname(filePath)) || "antigravity";
}

function parseClaudeSessionDetailed(filePath: string): ParsedSession | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  const sessionId = basename(filePath, ".jsonl");
  const slug = basename(dirname(filePath));
  const spans: SpanRecord[] = [];
  const skillsSet = new Set<string>();
  const modelBuckets = new Map<string, ModelBreakdownBucket>();
  const overflowByModel = new Map<string, OverflowBucket>();

  let minTs = Infinity;
  let maxTs = 0;
  let totalTools = 0;
  let llmTurns = 0;
  let anyError = false;
  let cwdWorkspace = "";
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;
  const countedMessageIds = new Set<string>();

  for (const line of lines) {
    extractSkillsFromPathOrText(line, skillsSet);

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

    if (!cwdWorkspace && typeof obj.cwd === "string" && obj.cwd.trim()) {
      cwdWorkspace = crossPlatformBasename(obj.cwd.trim());
    }

    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as Record<string, unknown>;
      const model = typeof msg.model === "string" && msg.model ? msg.model : null;
      const usage =
        msg.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : null;

      const uncachedInput = num(usage?.input_tokens);
      const cacheRead = num(usage?.cache_read_input_tokens);
      const cacheWrite = num(usage?.cache_creation_input_tokens);
      const cacheWriteByDuration =
        usage?.cache_creation && typeof usage.cache_creation === "object"
          ? (usage.cache_creation as Record<string, unknown>)
          : null;
      const inputTokens = uncachedInput + cacheRead + cacheWrite;
      const outputTokens = num(usage?.output_tokens);
      const explicitCost =
        typeof obj.costUSD === "number" && Number.isFinite(obj.costUSD) && obj.costUSD >= 0
          ? obj.costUSD
          : null;

      // A reply is logged as one line per content block, each repeating the usage
      // of the whole reply, so usage counts once per message id.
      const messageId = typeof msg.id === "string" && msg.id ? msg.id : null;
      const alreadyCounted = messageId !== null && countedMessageIds.has(messageId);
      if (messageId !== null) countedMessageIds.add(messageId);

      if (!alreadyCounted && (model || inputTokens > 0 || outputTokens > 0)) {
        llmTurns += 1;
        totalInputTokens += inputTokens;
        totalOutputTokens += outputTokens;
        totalCacheReadTokens += cacheRead;
        totalCacheWriteTokens += cacheWrite;

        const turnCost = recordModelTurn(
          modelBuckets,
          model,
          inputTokens,
          outputTokens,
          cacheRead,
          cacheWrite,
          explicitCost,
          {
            singleRequest: true,
            cacheWrite1hTokens: num(cacheWriteByDuration?.ephemeral_1h_input_tokens),
          },
        );
        totalCostUsd += turnCost;

        const turnTs = ts ?? (Number.isFinite(minTs) ? Math.max(minTs, maxTs) : Date.now());
        if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
          const iso = new Date(turnTs).toISOString();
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
              cacheReadTokens: cacheRead,
              cacheWriteTokens: cacheWrite,
              ...(explicitCost !== null
                ? { costUsd: explicitCost }
                : { estimatedCostUsd: turnCost }),
            },
          });
        } else {
          recordOverflowTurn(
            overflowByModel,
            model,
            inputTokens,
            outputTokens,
            cacheRead,
            cacheWrite,
            turnCost,
            turnTs,
            explicitCost,
          );
        }
      }

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "tool_use"
          ) {
            totalTools += 1;
            const rec = block as Record<string, unknown>;
            const toolName = String(rec.name ?? "tool");
            extractSkillsFromToolCall(toolName, rec.input, skillsSet);
            if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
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

  if (llmTurns === 0 && totalTools === 0 && spans.length === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  appendOverflowSpans(spans, overflowByModel, "claude-code");

  const projectLabel = cwdWorkspace || slug.split("--").at(-1) || slug;
  const primaryModel = pickPrimaryModel(modelBuckets, null);
  const skillsUsed = [...skillsSet].sort();

  const envelope: TraceEnvelope = {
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
        ...(primaryModel ? { model: primaryModel } : {}),
        llmTurns,
        toolCalls: totalTools,
        totalInputTokens,
        totalOutputTokens,
        totalCacheReadTokens,
        totalCacheWriteTokens,
        totalCostUsd,
        skillsUsed,
        modelBreakdown: serializeBreakdown(modelBuckets),
      },
    },
    spans,
  };

  return {
    envelope,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalCostUsd,
    skillsUsed,
  };
}

/** Parses a Claude Code `~/.claude/projects/<slug>/<session>.jsonl` file. */
export function parseClaudeSessionFile(filePath: string): TraceEnvelope | null {
  return parseClaudeSessionDetailed(filePath)?.envelope ?? null;
}

function parseCodexSessionDetailed(filePath: string): ParsedSession | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  const fallbackId = basename(filePath, ".jsonl");
  const skillsSet = new Set<string>();
  const modelBuckets = new Map<string, ModelBreakdownBucket>();

  let sessionId = fallbackId;
  let sawSessionMeta = false;
  let repoName = "workspace";
  let model: string | null = null;
  let minTs = Infinity;
  let maxTs = 0;

  /** Cumulative session usage from the latest `total_token_usage`. */
  let seen = { input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: 0 };
  let finalInput = 0;
  let finalOutput = 0;
  let finalCacheRead = 0;
  let finalCacheWrite = 0;
  let finalReasoning = 0;
  let totalCostUsd = 0;

  let turnCount = 0;
  let toolCount = 0;
  let anyError = false;
  const toolSpans: SpanRecord[] = [];

  for (const line of lines) {
    extractSkillsFromPathOrText(line, skillsSet);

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
      // The first record describes this file. A subagent log also holds its parent's
      // record and shares its `session_id`; only `id` is unique per log.
      if (!sawSessionMeta) {
        const ownId = [payload.id, payload.session_id].find(
          (id): id is string => typeof id === "string" && id.length > 0,
        );
        sessionId = ownId ?? sessionId;
        sawSessionMeta = true;
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        repoName = crossPlatformBasename(payload.cwd) || repoName;
      }
    }

    if (obj.type === "turn_context") {
      turnCount += 1;
      if (typeof payload.model === "string" && payload.model) {
        model = payload.model;
      }
      if (typeof payload.cwd === "string" && payload.cwd) {
        repoName = crossPlatformBasename(payload.cwd) || repoName;
      }
    }

    if (obj.type === "event_msg" && payload.type === "token_count") {
      const info =
        payload.info && typeof payload.info === "object"
          ? (payload.info as Record<string, unknown>)
          : null;
      const totalUsage =
        info?.total_token_usage && typeof info.total_token_usage === "object"
          ? (info.total_token_usage as Record<string, unknown>)
          : null;
      const lastUsage =
        info?.last_token_usage && typeof info.last_token_usage === "object"
          ? (info.last_token_usage as Record<string, unknown>)
          : null;

      // Usage per request: the growth of the session total. An event can repeat the
      // same total, which adds nothing. Codex already includes reasoning tokens in
      // `output_tokens`.
      let request: typeof seen | null = null;
      if (totalUsage) {
        const next = {
          input: Math.max(seen.input, num(totalUsage.input_tokens)),
          output: Math.max(seen.output, num(totalUsage.output_tokens)),
          cached: Math.max(seen.cached, num(totalUsage.cached_input_tokens)),
          cacheWrite: Math.max(seen.cacheWrite, num(totalUsage.cache_write_input_tokens)),
          reasoning: Math.max(seen.reasoning, num(totalUsage.reasoning_output_tokens)),
        };
        request = {
          input: next.input - seen.input,
          output: next.output - seen.output,
          cached: next.cached - seen.cached,
          cacheWrite: next.cacheWrite - seen.cacheWrite,
          reasoning: next.reasoning - seen.reasoning,
        };
        seen = next;
      } else if (lastUsage) {
        request = {
          input: num(lastUsage.input_tokens),
          output: num(lastUsage.output_tokens),
          cached: num(lastUsage.cached_input_tokens),
          cacheWrite: num(lastUsage.cache_write_input_tokens),
          reasoning: num(lastUsage.reasoning_output_tokens),
        };
      }

      if (request && (request.input > 0 || request.output > 0 || request.cached > 0)) {
        const input = Math.max(request.input, request.cached + request.cacheWrite);
        finalInput += input;
        finalOutput += request.output;
        finalCacheRead += request.cached;
        finalCacheWrite += request.cacheWrite;
        finalReasoning += request.reasoning;
        totalCostUsd += recordModelTurn(
          modelBuckets,
          model ?? "codex",
          input,
          request.output,
          request.cached,
          request.cacheWrite,
          null,
          // Without `last_token_usage` the growth can cover several requests.
          { singleRequest: lastUsage !== null },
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
      extractSkillsFromToolCall(toolName, payload.arguments ?? payload.input, skillsSet);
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

  if (finalInput === 0 && finalOutput === 0 && toolCount === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  const resolvedModel = model ?? "codex";
  const llmTurns = Math.max(turnCount, finalInput > 0 || finalOutput > 0 ? 1 : 0);
  const skillsUsed = [...skillsSet].sort();

  const spans: SpanRecord[] = [];
  // One summary span per model, so a session that switches model keeps its split.
  const modelRows: Array<[string, Omit<ModelBreakdownBucket, "calls">]> =
    modelBuckets.size > 0
      ? [...modelBuckets]
      : model
        ? [
            [
              model,
              { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
            ],
          ]
        : [];
  for (const [index, [rowModel, bucket]] of modelRows.entries()) {
    spans.push({
      spanId: index === 0 ? "spn_llm_summary" : `spn_llm_summary_${index + 1}`,
      name: `llm.${rowModel}`,
      kind: "llm",
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      attributes: {
        provider: "codex",
        model: rowModel,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cachedInputTokens: bucket.cacheReadTokens,
        cacheReadTokens: bucket.cacheReadTokens,
        cacheWriteTokens: bucket.cacheWriteTokens,
        ...(finalReasoning > 0 && modelRows.length === 1
          ? { reasoningOutputTokens: finalReasoning }
          : {}),
        estimatedCostUsd: bucket.costUsd,
      },
    });
  }
  spans.push(...toolSpans.slice(0, MAX_SPANS_PER_SESSION - spans.length));

  const envelope: TraceEnvelope = {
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
        model: resolvedModel,
        llmTurns,
        toolCalls: toolCount,
        totalInputTokens: finalInput,
        totalOutputTokens: finalOutput,
        totalCacheReadTokens: finalCacheRead,
        totalCacheWriteTokens: finalCacheWrite,
        ...(finalReasoning > 0 ? { reasoningOutputTokens: finalReasoning } : {}),
        totalCostUsd,
        skillsUsed,
        modelBreakdown: serializeBreakdown(modelBuckets),
      },
    },
    spans,
  };

  return {
    envelope,
    totalInputTokens: finalInput,
    totalOutputTokens: finalOutput,
    totalCacheReadTokens: finalCacheRead,
    totalCacheWriteTokens: finalCacheWrite,
    totalCostUsd,
    skillsUsed,
  };
}

/** Parses a Codex `~/.codex/sessions/.../*.jsonl` file. */
export function parseCodexSessionFile(filePath: string): TraceEnvelope | null {
  return parseCodexSessionDetailed(filePath)?.envelope ?? null;
}

function parseAntigravityTranscriptDetailed(filePath: string): ParsedSession | null {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return null;
  }

  const convId = extractAntigravityConvId(filePath);
  const spans: SpanRecord[] = [];
  const skillsSet = new Set<string>();
  const modelBuckets = new Map<string, ModelBreakdownBucket>();
  const overflowByModel = new Map<string, OverflowBucket>();

  let minTs = Infinity;
  let maxTs = 0;
  let llmTurns = 0;
  let toolCount = 0;
  let anyError = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;

  for (const line of lines) {
    extractSkillsFromPathOrText(line, skillsSet);

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = parseIso(obj.created_at ?? obj.timestamp);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    if (obj.type === "PLANNER_RESPONSE") {
      const model = typeof obj.model === "string" && obj.model ? obj.model : "antigravity";
      const cacheReadTokens = num(obj.cache_read_tokens ?? obj.cache_read_input_tokens);
      const cacheWriteTokens = num(obj.cache_write_tokens ?? obj.cache_creation_input_tokens);
      const inputTokens = Math.max(num(obj.input_tokens), cacheReadTokens + cacheWriteTokens);
      const outputTokens = num(obj.output_tokens);
      const isErr = String(obj.status ?? "").toLowerCase().includes("error");
      if (isErr) anyError = true;

      llmTurns += 1;
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalCacheWriteTokens += cacheWriteTokens;

      const turnCost = recordModelTurn(
        modelBuckets,
        model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      );
      totalCostUsd += turnCost;

      const turnTs = ts ?? (Number.isFinite(minTs) ? Math.max(minTs, maxTs) : Date.now());
      if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
        const iso = new Date(turnTs).toISOString();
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
            cacheWriteTokens,
            estimatedCostUsd: turnCost,
          },
        });
      } else {
        recordOverflowTurn(
          overflowByModel,
          model,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          turnCost,
          turnTs,
          null,
          isErr,
        );
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const call of obj.tool_calls) {
          toolCount += 1;
          const rec = call && typeof call === "object" ? (call as Record<string, unknown>) : null;
          const toolName = String(rec?.name ?? rec?.tool_name ?? "tool");
          extractSkillsFromToolCall(
            toolName,
            rec?.arguments ?? rec?.args ?? rec?.input,
            skillsSet,
          );
          if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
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

  if (llmTurns === 0 && toolCount === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  appendOverflowSpans(spans, overflowByModel, "antigravity");

  const primaryModel = pickPrimaryModel(modelBuckets, "antigravity");
  const skillsUsed = [...skillsSet].sort();

  const envelope: TraceEnvelope = {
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
        workspace: "antigravity",
        conversationId: convId,
        ...(primaryModel ? { model: primaryModel } : {}),
        llmTurns,
        toolCalls: toolCount,
        totalInputTokens,
        totalOutputTokens,
        totalCacheReadTokens,
        totalCacheWriteTokens,
        totalCostUsd,
        skillsUsed,
        modelBreakdown: serializeBreakdown(modelBuckets),
      },
    },
    spans,
  };

  return {
    envelope,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalCostUsd,
    skillsUsed,
  };
}

/** Parses an Antigravity `brain/<convId>/.../transcript.jsonl` file. */
export function parseAntigravityTranscript(filePath: string): TraceEnvelope | null {
  return parseAntigravityTranscriptDetailed(filePath)?.envelope ?? null;
}

function parseGeminiSessionDetailed(filePath: string): ParsedSession | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;

  const skillsSet = new Set<string>();
  scanObjectForSkills(data, skillsSet);

  const messages = Array.isArray(data.messages)
    ? data.messages
    : Array.isArray(data.history)
      ? data.history
      : [];

  const spans: SpanRecord[] = [];
  const modelBuckets = new Map<string, ModelBreakdownBucket>();
  const overflowByModel = new Map<string, OverflowBucket>();

  let minTs = Infinity;
  let maxTs = 0;
  for (const candidate of [data.startTime, data.startedAt, data.created_at]) {
    const t = parseIso(candidate);
    if (t !== null) {
      if (t < minTs) minTs = t;
      if (t > maxTs) maxTs = t;
    }
  }
  for (const candidate of [data.lastUpdated, data.endedAt, data.updatedAt]) {
    const t = parseIso(candidate);
    if (t !== null) {
      if (t < minTs) minTs = t;
      if (t > maxTs) maxTs = t;
    }
  }

  const sessionDefaultModel =
    typeof data.model === "string" && data.model.trim() ? data.model.trim() : null;

  let llmTurns = 0;
  let toolCount = 0;
  let anyError = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCostUsd = 0;

  for (const item of messages) {
    if (!item || typeof item !== "object") continue;
    const msg = item as Record<string, unknown>;

    const ts = parseIso(msg.timestamp ?? msg.created_at);
    if (ts !== null) {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }

    const tokens =
      msg.tokens && typeof msg.tokens === "object"
        ? (msg.tokens as Record<string, unknown>)
        : null;
    const usageMeta =
      msg.usageMetadata && typeof msg.usageMetadata === "object"
        ? (msg.usageMetadata as Record<string, unknown>)
        : null;
    const usage =
      msg.usage && typeof msg.usage === "object"
        ? (msg.usage as Record<string, unknown>)
        : null;

    const msgType = String(msg.type ?? msg.role ?? "").toLowerCase();
    const isModelMessage =
      msgType === "gemini" ||
      msgType === "model" ||
      msgType === "assistant" ||
      Boolean(tokens || usageMeta || usage);

    const model =
      typeof msg.model === "string" && msg.model.trim()
        ? msg.model.trim()
        : sessionDefaultModel ?? "gemini";

    if (isModelMessage && (tokens || usageMeta || usage || typeof msg.model === "string")) {
      const cacheReadTokens = num(
        tokens?.cached ??
          tokens?.cachedTokens ??
          tokens?.cacheReadTokens ??
          usageMeta?.cachedContentTokenCount ??
          usage?.cache_read_input_tokens,
      );
      const cacheWriteTokens = num(
        tokens?.cacheWriteTokens ?? usage?.cache_creation_input_tokens,
      );
      const rawInput = num(
        tokens?.input ??
          tokens?.inputTokens ??
          usageMeta?.promptTokenCount ??
          usage?.input_tokens,
      );
      const inputTokens = Math.max(rawInput, cacheReadTokens + cacheWriteTokens);
      const outputTokens =
        num(
          tokens?.output ??
            tokens?.outputTokens ??
            usageMeta?.candidatesTokenCount ??
            usage?.output_tokens,
        ) + num(tokens?.thoughts ?? usageMeta?.thoughtsTokenCount);

      llmTurns += 1;
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalCacheWriteTokens += cacheWriteTokens;

      const turnCost = recordModelTurn(
        modelBuckets,
        model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      );
      totalCostUsd += turnCost;

      const turnTs = ts ?? (Number.isFinite(minTs) ? Math.max(minTs, maxTs) : Date.now());
      if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
        const iso = new Date(turnTs).toISOString();
        spans.push({
          spanId: `spn_llm_${llmTurns}`,
          name: `llm.${model}`,
          kind: "llm",
          startedAt: iso,
          endedAt: iso,
          status: "ok",
          attributes: {
            provider: "gemini",
            model,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            estimatedCostUsd: turnCost,
          },
        });
      } else {
        recordOverflowTurn(
          overflowByModel,
          model,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          turnCost,
          turnTs,
        );
      }
    }

    const toolCalls = Array.isArray(msg.toolCalls)
      ? msg.toolCalls
      : Array.isArray(msg.tool_calls)
        ? msg.tool_calls
        : [];

    for (const call of toolCalls) {
      if (!call || typeof call !== "object") continue;
      toolCount += 1;
      const rec = call as Record<string, unknown>;
      const fnCall =
        rec.functionCall && typeof rec.functionCall === "object"
          ? (rec.functionCall as Record<string, unknown>)
          : null;
      const toolName = String(rec.name ?? rec.toolName ?? fnCall?.name ?? "tool");
      const statusStr = String(rec.status ?? "").toLowerCase();
      const isErr = statusStr.includes("error") || statusStr === "failed";
      if (isErr) anyError = true;

      extractSkillsFromToolCall(
        toolName,
        rec.args ?? rec.arguments ?? rec.input ?? fnCall?.args,
        skillsSet,
      );

      const callTs = parseIso(rec.timestamp) ?? ts;
      if (callTs !== null) {
        if (callTs < minTs) minTs = callTs;
        if (callTs > maxTs) maxTs = callTs;
      }

      if (spans.length < MAX_INDIVIDUAL_SPANS_PER_SESSION) {
        const iso = new Date(callTs ?? Date.now()).toISOString();
        spans.push({
          spanId: `spn_tool_${toolCount}`,
          name: `tool.${toolName}`,
          kind: "tool",
          startedAt: iso,
          endedAt: iso,
          status: isErr ? "error" : "ok",
          attributes: { provider: "gemini", tool: toolName },
        });
      }
    }
  }

  if (llmTurns === 0 && toolCount === 0) return null;
  if (!Number.isFinite(minTs)) minTs = Date.now();
  if (maxTs < minTs) maxTs = minTs;

  appendOverflowSpans(spans, overflowByModel, "gemini");

  const sessionId =
    typeof data.sessionId === "string" && data.sessionId.trim()
      ? data.sessionId.trim()
      : basename(filePath, ".json");
  const chatsDir = dirname(filePath);
  const projectDir =
    basename(chatsDir) === "chats" ? basename(dirname(chatsDir)) : basename(chatsDir);
  const workspace =
    typeof data.projectHash === "string" && data.projectHash.trim()
      ? data.projectHash.trim().slice(0, 12)
      : projectDir || "gemini";

  const primaryModel = pickPrimaryModel(modelBuckets, sessionDefaultModel ?? "gemini");
  const skillsUsed = [...skillsSet].sort();

  const envelope: TraceEnvelope = {
    schemaVersion: 1,
    trace: {
      traceId: `local_gemini_${sessionId}`,
      name: `gemini · ${workspace}`.slice(0, 120),
      startedAt: new Date(minTs).toISOString(),
      endedAt: new Date(maxTs).toISOString(),
      status: anyError ? "error" : "ok",
      environment: "local",
      metadata: {
        provider: "gemini",
        source: "local-sync",
        workspace,
        ...(primaryModel ? { model: primaryModel } : {}),
        llmTurns,
        toolCalls: toolCount,
        totalInputTokens,
        totalOutputTokens,
        totalCacheReadTokens,
        totalCacheWriteTokens,
        totalCostUsd,
        skillsUsed,
        modelBreakdown: serializeBreakdown(modelBuckets),
      },
    },
    spans,
  };

  return {
    envelope,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalCostUsd,
    skillsUsed,
  };
}

/** Parses a Gemini CLI `~/.gemini/tmp/<project>/chats/session-*.json` file. */
export function parseGeminiSessionFile(filePath: string): TraceEnvelope | null {
  return parseGeminiSessionDetailed(filePath)?.envelope ?? null;
}

function toSyncedSession(
  provider: SyncProvider,
  file: FileEntry,
  parsed: ParsedSession,
): SyncedSession {
  return {
    provider,
    envelope: parsed.envelope,
    filePath: file.path,
    mtimeMs: file.mtimeMs,
    fileSize: file.size,
    totalInputTokens: parsed.totalInputTokens,
    totalOutputTokens: parsed.totalOutputTokens,
    totalCacheReadTokens: parsed.totalCacheReadTokens,
    totalCacheWriteTokens: parsed.totalCacheWriteTokens,
    totalCostUsd: parsed.totalCostUsd,
    skillsUsed: parsed.skillsUsed,
  };
}

/**
 * Collects recent sessions across Claude Code, Codex, Antigravity, and Gemini CLI.
 * Supports incremental sync via `options.sinceMtimeByPath`.
 */
export function scanLocalAgentSessions(
  options: ScanLocalSessionsOptions = {},
): SyncedSession[] {
  const home = options.home ?? homedir();
  const maxFiles = Math.max(1, options.maxFilesPerProvider ?? DEFAULT_MAX_FILES_PER_PROVIDER);
  const sinceMtimeByPath = options.sinceMtimeByPath;
  const sessions: SyncedSession[] = [];

  const shouldSkip = (file: FileEntry): boolean => {
    if (!sinceMtimeByPath) return false;
    const knownMtime = sinceMtimeByPath.get(file.path);
    if (knownMtime === undefined) return false;
    if (file.mtimeMs <= knownMtime) return true;
    return file.size > LARGE_FILE_BYTES && Date.now() - knownMtime < LARGE_FILE_RESYNC_MS;
  };

  // 1. Claude Code
  const claudeFiles = collectFiles(
    join(home, ".claude", "projects"),
    (name) => name.endsWith(".jsonl"),
    3,
    maxFiles,
  );
  for (const file of claudeFiles) {
    if (shouldSkip(file)) continue;
    const parsed = parseClaudeSessionDetailed(file.path);
    if (parsed) sessions.push(toSyncedSession("claude", file, parsed));
  }

  // 2. Codex
  const codexFiles = collectFiles(
    join(home, ".codex", "sessions"),
    (name) => name.endsWith(".jsonl"),
    5,
    maxFiles,
  );
  for (const file of codexFiles) {
    if (shouldSkip(file)) continue;
    const parsed = parseCodexSessionDetailed(file.path);
    if (parsed) sessions.push(toSyncedSession("codex", file, parsed));
  }

  // 3. Antigravity (T3 userdata + standalone ~/.gemini/antigravity/brain, deduplicated by convId)
  const t3AgyFiles = collectFiles(
    join(home, ".t3", "userdata", "providers", "antigravity"),
    (name) => name === "transcript.jsonl",
    6,
    maxFiles,
  );
  const standaloneAgyFiles = collectFiles(
    join(home, ".gemini", "antigravity", "brain"),
    (name) => name === "transcript.jsonl",
    4,
    maxFiles,
  );
  const mergedAgy = [...t3AgyFiles, ...standaloneAgyFiles].sort((a, b) => b.mtimeMs - a.mtimeMs);
  const seenConvIds = new Set<string>();
  const dedupedAgyFiles: FileEntry[] = [];
  for (const file of mergedAgy) {
    const convId = extractAntigravityConvId(file.path);
    if (seenConvIds.has(convId)) continue;
    seenConvIds.add(convId);
    dedupedAgyFiles.push(file);
    if (dedupedAgyFiles.length >= maxFiles) break;
  }
  for (const file of dedupedAgyFiles) {
    if (shouldSkip(file)) continue;
    const parsed = parseAntigravityTranscriptDetailed(file.path);
    if (parsed) sessions.push(toSyncedSession("antigravity", file, parsed));
  }

  // 4. Gemini CLI
  const geminiFiles = collectFiles(
    join(home, ".gemini", "tmp"),
    (name, fullPath) =>
      name.startsWith("session-") &&
      name.endsWith(".json") &&
      basename(dirname(fullPath)) === "chats",
    4,
    maxFiles,
  );
  for (const file of geminiFiles) {
    if (shouldSkip(file)) continue;
    const parsed = parseGeminiSessionDetailed(file.path);
    if (parsed) sessions.push(toSyncedSession("gemini", file, parsed));
  }

  return sessions;
}
