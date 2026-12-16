import {
  PROVIDERS,
  type EventKind,
  type Provider,
  type StatsDailyRow,
  type StatsModelRow,
  type StatsProviderRow,
  type StatsResponse,
  type StatsStatusCounts,
  type StatsTokenFields,
  type StatsToolRow,
  type StatsTotals,
  type ThreadStatus,
} from '@hextrail/protocol';
import { redactSecrets } from './redact.js';

export const MS_PER_DAY = 86_400_000;
export const MIN_STATS_WINDOW_DAYS = 1;
export const MAX_STATS_WINDOW_DAYS = 30;
export const MAX_BY_MODEL_ROWS = 20;
export const MAX_BY_TOOL_ROWS = 20;

const VALID_PROVIDERS = new Set<string>(PROVIDERS);

export interface StatsEventInput {
  id: number;
  thread_id: string;
  kind: EventKind;
  payload_json: string;
  created_at: number;
  provider: Provider | string;
  model: string | null;
}

export interface StatsThreadInput {
  status: ThreadStatus;
}

export interface BuildStatsInput {
  events: ReadonlyArray<StatsEventInput>;
  threads: ReadonlyArray<StatsThreadInput>;
  now: number;
  windowDays: number;
}

export interface ExtractedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  turns: number;
  reportedCostUsd: number | null;
  model: string | null;
}

export type UsageEventSource =
  | { kind: EventKind; payload_json: string; data?: undefined }
  | { kind: EventKind; data: Record<string, unknown>; payload_json?: undefined };

export interface ModelPricing {
  /** Catalog identifier (for documentation and tests). */
  id: string;
  /** Case-insensitive matcher against the normalized model label. */
  pattern: RegExp;
  /** Approximate USD per 1,000,000 uncached input tokens. */
  inputPer1M: number;
  /** Approximate USD per 1,000,000 output tokens. */
  outputPer1M: number;
  /** Approximate USD per 1,000,000 cache-read tokens. */
  cacheReadPer1M: number;
  /** Approximate USD per 1,000,000 cache-write tokens. */
  cacheWritePer1M: number;
}

/**
 * Compact, local-only approximate pricing catalog (USD per 1M tokens).
 * Ordered most-specific first. Used only when an event does not carry a
 * provider-reported `totalCostUsd` / `total_cost_usd`.
 *
 * Unknown models remain unpriced (tokens are still counted, estimated cost is 0,
 * and the model name is surfaced in `unpricedModels`).
 */
export const MODEL_PRICING_CATALOG: readonly ModelPricing[] = [
  // Anthropic Claude (approximate per-1M rates)
  {
    id: 'claude-opus',
    pattern: /claude.*opus/i,
    inputPer1M: 15,
    outputPer1M: 75,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
  },
  {
    id: 'claude-sonnet',
    pattern: /claude.*sonnet/i,
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
  },
  {
    id: 'claude-haiku',
    pattern: /claude.*haiku/i,
    inputPer1M: 0.8,
    outputPer1M: 4,
    cacheReadPer1M: 0.08,
    cacheWritePer1M: 1.0,
  },

  // OpenAI GPT-5 / GPT-6 / Luna (approximate per-1M rates)
  {
    id: 'gpt-5-mini',
    pattern: /gpt[-_.]?5(?:[._-]\d+)?[-_.]?(?:mini|nano)/i,
    inputPer1M: 0.25,
    outputPer1M: 2,
    cacheReadPer1M: 0.025,
    cacheWritePer1M: 0.25,
  },
  {
    id: 'gpt-5',
    pattern: /gpt[-_.]?5(?:$|[-_.])/i,
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.125,
    cacheWritePer1M: 1.25,
  },
  {
    id: 'gpt-6',
    pattern: /gpt[-_.]?6(?:$|[-_.])/i,
    inputPer1M: 2.5,
    outputPer1M: 15,
    cacheReadPer1M: 0.25,
    cacheWritePer1M: 2.5,
  },
  {
    id: 'luna',
    pattern: /(?:^|[-_/.])luna(?:$|[-_.\d])/i,
    inputPer1M: 1.5,
    outputPer1M: 10,
    cacheReadPer1M: 0.15,
    cacheWritePer1M: 1.5,
  },

  // OpenAI o3 / o4 reasoning series (approximate per-1M rates)
  {
    id: 'o4-mini',
    pattern: /(?:^|[-_/.])o4[-_.]?mini/i,
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.275,
    cacheWritePer1M: 1.1,
  },
  {
    id: 'o4',
    pattern: /(?:^|[-_/.])o4(?:$|[-_.])/i,
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    cacheWritePer1M: 2,
  },
  {
    id: 'o3-mini',
    pattern: /(?:^|[-_/.])o3[-_.]?mini/i,
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.55,
    cacheWritePer1M: 1.1,
  },
  {
    id: 'o3',
    pattern: /(?:^|[-_/.])o3(?:$|[-_.])/i,
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    cacheWritePer1M: 2,
  },

  // OpenAI GPT-4o / GPT-4.1 fallback (approximate per-1M rates)
  {
    id: 'gpt-4-mini',
    pattern: /gpt[-_.]?(?:4o|4\.1)[-_.]?(?:mini|nano)/i,
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cacheReadPer1M: 0.075,
    cacheWritePer1M: 0.15,
  },
  {
    id: 'gpt-4',
    pattern: /gpt[-_.]?(?:4o|4\.1)(?:$|[-_.])/i,
    inputPer1M: 2.5,
    outputPer1M: 10,
    cacheReadPer1M: 1.25,
    cacheWritePer1M: 2.5,
  },

  // DeepSeek (approximate per-1M rates)
  {
    id: 'deepseek-reasoner',
    pattern: /deepseek[-_.]?(?:r1|reasoner)/i,
    inputPer1M: 0.55,
    outputPer1M: 2.19,
    cacheReadPer1M: 0.14,
    cacheWritePer1M: 0.55,
  },
  {
    id: 'deepseek',
    pattern: /deepseek/i,
    inputPer1M: 0.27,
    outputPer1M: 1.1,
    cacheReadPer1M: 0.07,
    cacheWritePer1M: 0.27,
  },

  // Qwen (approximate per-1M rates)
  {
    id: 'qwen',
    pattern: /qwen/i,
    inputPer1M: 0.4,
    outputPer1M: 1.2,
    cacheReadPer1M: 0.1,
    cacheWritePer1M: 0.4,
  },
];

export function findModelPricing(model: string): ModelPricing | null {
  const normalized = model.trim();
  if (!normalized || normalized.toLowerCase() === 'unknown') {
    return null;
  }
  for (const entry of MODEL_PRICING_CATALOG) {
    if (entry.pattern.test(normalized)) {
      return entry;
    }
  }
  return null;
}

export function estimateCostUsd(
  tokens: Pick<
    ExtractedUsage,
    'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
  >,
  pricing: ModelPricing,
): number {
  const raw =
    (tokens.inputTokens * pricing.inputPer1M +
      tokens.outputTokens * pricing.outputPer1M +
      tokens.cacheReadTokens * pricing.cacheReadPer1M +
      tokens.cacheWriteTokens * pricing.cacheWritePer1M) /
    1_000_000;
  return roundUsd(Math.max(0, raw));
}

/**
 * Extracts normalized token usage and optional provider-reported cost from a
 * single daemon event (`status_change` carrying Claude `usage` or Codex
 * `tokenUsage`). Returns `null` for non-usage-bearing events.
 */
export function extractUsageFromEvent(event: UsageEventSource): ExtractedUsage | null {
  if (event.kind !== 'status_change') {
    return null;
  }

  const payload =
    event.data !== undefined ? event.data : safeParsePayload(event.payload_json ?? '');
  if (!payload) {
    return null;
  }

  const model = readNonEmptyString(payload, 'model') ?? null;

  // 1. Claude Code result status_change (`usage` snake_case or camelCase + optional totalCostUsd)
  const rawUsage = isRecord(payload.usage) ? payload.usage : null;
  const reportedCostUsd =
    readNonNegativeNumber(payload, 'totalCostUsd', 'total_cost_usd') ??
    (rawUsage ? readNonNegativeNumber(rawUsage, 'totalCostUsd', 'total_cost_usd') : null);

  if (rawUsage) {
    const parsed = parseClaudeUsageFields(rawUsage);
    if (parsed !== null) {
      return {
        ...parsed,
        turns: 1,
        reportedCostUsd,
        model,
      };
    }
  }

  // 2. Codex turn/completed status_change (`tokenUsage.last` preferred, fallback `tokenUsage.total`)
  const rawTokenUsage = isRecord(payload.tokenUsage) ? payload.tokenUsage : null;
  if (rawTokenUsage) {
    const parsed = parseCodexTokenUsage(rawTokenUsage);
    if (parsed !== null) {
      return {
        ...parsed,
        turns: 1,
        reportedCostUsd,
        model,
      };
    }
  }

  // 3. Usage-less Claude result carrying only a reported cost
  if (reportedCostUsd !== null) {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      turns: 1,
      reportedCostUsd,
      model,
    };
  }

  return null;
}

/**
 * Pure read-only stats aggregator producing a protocol-valid `StatsResponse`.
 */
export function buildStatsResponse(input: BuildStatsInput): StatsResponse {
  const ts = Number.isFinite(input.now) ? Math.max(0, Math.floor(input.now)) : 0;
  const windowDays = clampWindowDays(input.windowDays);
  const windowStart = Math.max(0, ts - windowDays * MS_PER_DAY);

  const statusCounts = computeStatusCounts(input.threads);

  const totalsAcc = createMutableTokenBucket();
  let toolCalls = 0;
  let approvalRequests = 0;
  let errors = 0;

  const byProviderMap = new Map<Provider, MutableTokenBucket>();
  const byModelMap = new Map<string, { provider: Provider; model: string; bucket: MutableTokenBucket }>();
  const byToolMap = new Map<string, { calls: number; errors: number }>();
  const unpricedModelsSet = new Set<string>();

  // Prepare zero-filled UTC day buckets from windowStart through now (at most 30 rows, ascending).
  const dailyMap = new Map<string, MutableTokenBucket>();
  const endDayMs = utcDayStartMs(ts);
  const rawStartDayMs = utcDayStartMs(windowStart);
  const minStartDayMs = endDayMs - (MAX_STATS_WINDOW_DAYS - 1) * MS_PER_DAY;
  const startDayMs = Math.max(rawStartDayMs, minStartDayMs);
  for (let dayMs = startDayMs; dayMs <= endDayMs; dayMs += MS_PER_DAY) {
    dailyMap.set(formatUtcDay(dayMs), createMutableTokenBucket());
  }

  // Track tool_call correlation IDs (e.g. Claude `toolUseId`, Codex `itemId`) per thread
  // so failed `tool_result` events without an inline tool name attribute to the right tool.
  const toolByCorrelationId = new Map<string, string>();

  // Process events chronologically for deterministic correlation & aggregation.
  const inWindowEvents = input.events
    .filter((ev) => Number.isFinite(ev.created_at) && ev.created_at >= windowStart)
    .sort((a, b) => a.created_at - b.created_at || a.id - b.id);

  for (const event of inWindowEvents) {
    const payload = safeParsePayload(event.payload_json) ?? {};

    if (event.kind === 'tool_call') {
      toolCalls += 1;
      const toolName = sanitizeLabel(
        readNonEmptyString(payload, 'tool', 'toolName', 'name') ?? 'unknown',
      );
      const toolEntry = getOrCreateTool(byToolMap, toolName);
      toolEntry.calls += 1;

      const corrId = readNonEmptyString(payload, 'toolUseId', 'tool_use_id', 'itemId', 'item_id');
      if (corrId) {
        toolByCorrelationId.set(`${event.thread_id}\0${corrId}`, toolName);
      }
      continue;
    }

    if (event.kind === 'tool_result') {
      const failed =
        payload.ok === false || payload.isError === true || payload.is_error === true;
      if (failed) {
        const directTool = readNonEmptyString(payload, 'tool', 'toolName', 'name');
        let resolvedTool = directTool ? sanitizeLabel(directTool) : null;
        if (!resolvedTool) {
          const corrId = readNonEmptyString(
            payload,
            'toolUseId',
            'tool_use_id',
            'itemId',
            'item_id',
          );
          if (corrId) {
            resolvedTool = toolByCorrelationId.get(`${event.thread_id}\0${corrId}`) ?? null;
          }
        }
        const toolName = resolvedTool ?? 'unknown';
        const toolEntry = getOrCreateTool(byToolMap, toolName);
        toolEntry.errors += 1;
      }
      continue;
    }

    if (event.kind === 'approval_requested') {
      approvalRequests += 1;
      continue;
    }

    if (event.kind === 'error') {
      errors += 1;
      const directTool = readNonEmptyString(payload, 'tool', 'toolName', 'name');
      if (directTool) {
        const toolName = sanitizeLabel(directTool);
        const toolEntry = getOrCreateTool(byToolMap, toolName);
        toolEntry.errors += 1;
      }
      continue;
    }

    if (event.kind === 'status_change') {
      if (payload.status === 'error') {
        errors += 1;
      }

      const usage = extractUsageFromEvent({ kind: event.kind, data: payload });
      if (!usage) {
        continue;
      }

      const provider = resolveProvider(event.provider);
      const rawModel = usage.model ?? (nonEmptyTrimmed(event.model) ?? 'unknown');
      const model = sanitizeLabel(rawModel);

      const eventTotalTokens =
        usage.inputTokens +
        usage.outputTokens +
        usage.cacheReadTokens +
        usage.cacheWriteTokens;

      let reportedCostUsd = 0;
      let estimatedCostUsd = 0;
      if (usage.reportedCostUsd !== null) {
        reportedCostUsd = roundUsd(usage.reportedCostUsd);
      } else {
        const pricing = findModelPricing(model);
        if (pricing) {
          estimatedCostUsd = estimateCostUsd(usage, pricing);
        } else if (eventTotalTokens > 0) {
          unpricedModelsSet.add(model);
        }
      }

      const delta: UsageDelta = {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        turns: usage.turns,
        reportedCostUsd,
        estimatedCostUsd,
      };

      addToBucket(totalsAcc, delta);

      let providerBucket = byProviderMap.get(provider);
      if (!providerBucket) {
        providerBucket = createMutableTokenBucket();
        byProviderMap.set(provider, providerBucket);
      }
      addToBucket(providerBucket, delta);

      const modelKey = `${provider}\0${model}`;
      let modelEntry = byModelMap.get(modelKey);
      if (!modelEntry) {
        modelEntry = { provider, model, bucket: createMutableTokenBucket() };
        byModelMap.set(modelKey, modelEntry);
      }
      addToBucket(modelEntry.bucket, delta);

      const dayKey = formatUtcDay(event.created_at);
      const dailyBucket = dailyMap.get(dayKey);
      if (dailyBucket) {
        addToBucket(dailyBucket, delta);
      }
    }
  }

  const totals: StatsTotals = {
    ...finalizeTokenBucket(totalsAcc),
    toolCalls,
    approvalRequests,
    errors,
  };

  const byProvider: StatsProviderRow[] = Array.from(byProviderMap.entries())
    .map(([provider, bucket]) => ({
      provider,
      ...finalizeTokenBucket(bucket),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || compareAscii(a.provider, b.provider));

  const byModel: StatsModelRow[] = Array.from(byModelMap.values())
    .map(({ provider, model, bucket }) => ({
      provider,
      model,
      ...finalizeTokenBucket(bucket),
    }))
    .sort(
      (a, b) =>
        b.totalTokens - a.totalTokens ||
        compareAscii(a.provider, b.provider) ||
        compareAscii(a.model, b.model),
    )
    .slice(0, MAX_BY_MODEL_ROWS);

  const byTool: StatsToolRow[] = Array.from(byToolMap.entries())
    .map(([tool, counts]) => ({
      tool,
      calls: counts.calls,
      errors: counts.errors,
    }))
    .sort((a, b) => b.calls - a.calls || compareAscii(a.tool, b.tool))
    .slice(0, MAX_BY_TOOL_ROWS);

  const daily: StatsDailyRow[] = Array.from(dailyMap.entries()).map(([day, bucket]) => ({
    day,
    ...finalizeTokenBucket(bucket),
  }));

  const unpricedModels = Array.from(unpricedModelsSet).sort(compareAscii);

  return {
    ts,
    windowDays,
    windowStart,
    totals,
    statusCounts,
    byProvider,
    byModel,
    byTool,
    daily,
    unpricedModels,
  };
}

interface MutableTokenBucket {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  turns: number;
  reportedCostUsd: number;
  estimatedCostUsd: number;
}

interface UsageDelta {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  turns: number;
  reportedCostUsd: number;
  estimatedCostUsd: number;
}

function createMutableTokenBucket(): MutableTokenBucket {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turns: 0,
    reportedCostUsd: 0,
    estimatedCostUsd: 0,
  };
}

function addToBucket(bucket: MutableTokenBucket, delta: UsageDelta): void {
  bucket.inputTokens += delta.inputTokens;
  bucket.outputTokens += delta.outputTokens;
  bucket.cacheReadTokens += delta.cacheReadTokens;
  bucket.cacheWriteTokens += delta.cacheWriteTokens;
  bucket.turns += delta.turns;
  bucket.reportedCostUsd += delta.reportedCostUsd;
  bucket.estimatedCostUsd += delta.estimatedCostUsd;
}

function finalizeTokenBucket(bucket: MutableTokenBucket): StatsTokenFields {
  const inputTokens = Math.max(0, Math.floor(bucket.inputTokens));
  const outputTokens = Math.max(0, Math.floor(bucket.outputTokens));
  const cacheReadTokens = Math.max(0, Math.floor(bucket.cacheReadTokens));
  const cacheWriteTokens = Math.max(0, Math.floor(bucket.cacheWriteTokens));
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheDenominator = inputTokens + cacheReadTokens;
  const cacheHitRate =
    cacheDenominator > 0 ? clamp01(cacheReadTokens / cacheDenominator) : 0;
  const reportedCostUsd = roundUsd(Math.max(0, bucket.reportedCostUsd));
  const estimatedCostUsd = roundUsd(Math.max(0, bucket.estimatedCostUsd));
  const totalCostUsd = roundUsd(reportedCostUsd + estimatedCostUsd);

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cacheHitRate,
    turns: Math.max(0, Math.floor(bucket.turns)),
    reportedCostUsd,
    estimatedCostUsd,
    totalCostUsd,
  };
}

function parseClaudeUsageFields(
  obj: Record<string, unknown>,
): Omit<ExtractedUsage, 'turns' | 'reportedCostUsd' | 'model'> | null {
  const inputTokens = readNonNegativeInt(obj, 'input_tokens', 'inputTokens');
  const outputTokens = readNonNegativeInt(obj, 'output_tokens', 'outputTokens');
  const cacheReadTokens = readNonNegativeInt(
    obj,
    'cache_read_input_tokens',
    'cacheReadInputTokens',
    'cache_read_tokens',
    'cacheReadTokens',
  );
  const cacheWriteTokens = readNonNegativeInt(
    obj,
    'cache_creation_input_tokens',
    'cacheCreationInputTokens',
    'cache_write_input_tokens',
    'cacheWriteInputTokens',
    'cache_write_tokens',
    'cacheWriteTokens',
    'cache_creation_tokens',
    'cacheCreationTokens',
  );

  if (
    inputTokens === null &&
    outputTokens === null &&
    cacheReadTokens === null &&
    cacheWriteTokens === null
  ) {
    return null;
  }

  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cacheReadTokens: cacheReadTokens ?? 0,
    cacheWriteTokens: cacheWriteTokens ?? 0,
  };
}

function parseCodexTokenUsage(
  tokenUsage: Record<string, unknown>,
): Omit<ExtractedUsage, 'turns' | 'reportedCostUsd' | 'model'> | null {
  const candidates: Array<Record<string, unknown>> = [];
  if (isRecord(tokenUsage.last)) {
    candidates.push(tokenUsage.last);
  }
  if (isRecord(tokenUsage.total)) {
    candidates.push(tokenUsage.total);
  }
  candidates.push(tokenUsage);

  for (const candidate of candidates) {
    const inputTokens = readNonNegativeInt(candidate, 'inputTokens', 'input_tokens');
    const outputTokens = readNonNegativeInt(candidate, 'outputTokens', 'output_tokens');
    const cacheReadTokens = readNonNegativeInt(
      candidate,
      'cachedInputTokens',
      'cached_input_tokens',
      'cacheReadInputTokens',
      'cache_read_input_tokens',
      'cacheReadTokens',
      'cache_read_tokens',
    );
    const cacheWriteTokens = readNonNegativeInt(
      candidate,
      'cacheWriteInputTokens',
      'cache_write_input_tokens',
      'cacheWriteTokens',
      'cache_write_tokens',
      'cacheCreationInputTokens',
      'cache_creation_input_tokens',
    );

    if (
      inputTokens !== null ||
      outputTokens !== null ||
      cacheReadTokens !== null ||
      cacheWriteTokens !== null
    ) {
      return {
        inputTokens: inputTokens ?? 0,
        outputTokens: outputTokens ?? 0,
        cacheReadTokens: cacheReadTokens ?? 0,
        cacheWriteTokens: cacheWriteTokens ?? 0,
      };
    }
  }

  return null;
}

function computeStatusCounts(threads: ReadonlyArray<StatsThreadInput>): StatsStatusCounts {
  const counts: StatsStatusCounts = {
    waitingApproval: 0,
    running: 0,
    error: 0,
    idle: 0,
  };

  for (const t of threads) {
    if (t.status === 'waiting_approval') counts.waitingApproval += 1;
    else if (t.status === 'running') counts.running += 1;
    else if (t.status === 'error') counts.error += 1;
    else if (t.status === 'idle') counts.idle += 1;
  }

  return counts;
}

function resolveProvider(raw: string): Provider {
  return VALID_PROVIDERS.has(raw) ? (raw as Provider) : 'shell';
}

function sanitizeLabel(raw: string): string {
  const redacted = redactSecrets(raw).trim();
  return redacted.length > 0 ? redacted : 'unknown';
}

function getOrCreateTool(
  map: Map<string, { calls: number; errors: number }>,
  tool: string,
): { calls: number; errors: number } {
  let entry = map.get(tool);
  if (!entry) {
    entry = { calls: 0, errors: 0 };
    map.set(tool, entry);
  }
  return entry;
}

function clampWindowDays(days: number): number {
  if (!Number.isFinite(days)) return MIN_STATS_WINDOW_DAYS;
  const intDays = Math.trunc(days);
  return Math.min(MAX_STATS_WINDOW_DAYS, Math.max(MIN_STATS_WINDOW_DAYS, intDays));
}

function utcDayStartMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function formatUtcDay(ms: number): string {
  const d = new Date(ms);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1e8) / 1e8;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nonEmptyTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNonEmptyString(
  obj: Record<string, unknown>,
  ...keys: string[]
): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function readNonNegativeInt(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.floor(val);
    }
  }
  return null;
}

function readNonNegativeNumber(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return null;
}

function safeParsePayload(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}
