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
import type { ImportedUsage } from './dashboard-usage.js';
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
  /** Sessions imported by the web dashboard, already limited to the window. */
  imported?: ImportedUsage;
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

function price(
  id: string,
  pattern: RegExp,
  inputPer1M: number,
  outputPer1M: number,
  cacheReadPer1M: number,
  cacheWritePer1M: number,
): ModelPricing {
  return { id, pattern, inputPer1M, outputPer1M, cacheReadPer1M, cacheWritePer1M };
}

/**
 * Compact, local-only approximate pricing catalog (USD per 1M tokens).
 * Ordered most-specific first. Used only when an event does not carry a
 * provider-reported `totalCostUsd` / `total_cost_usd`.
 *
 * One event covers a whole turn, so rates that depend on the size of a single
 * prompt (long context) are not applied. Unlisted Claude versions use the rate of
 * the current model in the family.
 *
 * Unknown models remain unpriced (tokens are still counted, estimated cost is 0,
 * and the model name is surfaced in `unpricedModels`).
 */
export const MODEL_PRICING_CATALOG: readonly ModelPricing[] = [
  // Anthropic Claude: https://platform.claude.com/docs/en/about-claude/pricing
  price('claude-fable-5.2', /claude.*(?:fable|mythos)-5[.-]2\b/i, 8, 40, 0.2, 10),
  price('claude-fable-5.1', /claude.*(?:fable|mythos)-5[.-]1\b/i, 10, 50, 0.25, 12.5),
  price('claude-fable-5', /claude.*(?:fable|mythos)-5(?![.-]\d\b)/i, 10, 50, 1, 12.5),
  price('claude-fable', /claude.*(?:fable|mythos)/i, 8, 40, 0.2, 10),
  price('claude-opus-5', /claude.*opus-5(?![.-]\d\b)/i, 5, 25, 0.5, 6.25),
  price('claude-opus-4.5', /claude.*(?:opus-4[.-][5-8]\b|4[.-][5-8]-opus)/i, 5, 25, 0.5, 6.25),
  price('claude-opus-4', /claude.*(?:opus-4|4(?:[.-]\d+)?-opus)/i, 15, 75, 1.5, 18.75),
  price('claude-opus', /claude.*opus/i, 4, 20, 0.2, 5),
  price('claude-sonnet-5', /claude.*sonnet-5(?![.-]\d\b)/i, 2, 10, 0.2, 2.5),
  price('claude-sonnet-4', /claude.*(?:sonnet-4|[34](?:[.-]\d+)?-sonnet)/i, 3, 15, 0.3, 3.75),
  price('claude-sonnet', /claude.*sonnet/i, 2, 10, 0.1, 2.5),
  price('claude-haiku-4', /claude.*(?:haiku-4|4(?:[.-]\d+)?-haiku)/i, 1, 5, 0.1, 1.25),
  price('claude-haiku-3.5', /claude.*3[.-]5-haiku/i, 0.8, 4, 0.08, 1),
  price('claude-haiku', /claude.*haiku/i, 0.1, 0.5, 0.01, 0.125),

  // OpenAI: https://developers.openai.com/api/docs/pricing
  price('gpt-6.2-astra', /gpt[-_.]?6\.[23]-astra/i, 8, 40, 0.4, 10),
  price('gpt-6-astra', /gpt[-_.]?6.*astra/i, 10, 50, 1, 12.5),
  price('gpt-6-terra', /gpt[-_.]?6.*terra/i, 1, 5, 0.05, 1.25),
  price('gpt-6-luna', /gpt[-_.]?6.*luna/i, 0.1, 0.5, 0.01, 0.125),
  price('gpt-6-sol', /gpt[-_.]?6-sol/i, 2, 10, 0.2, 2.5),
  price('gpt-6', /gpt[-_.]?6(?:$|[-_.])/i, 2, 10, 0.1, 2.5),
  price('gpt-5.6-terra', /gpt[-_.]?5\.6-terra/i, 2, 12, 0.2, 2.5),
  price('gpt-5.6-luna', /gpt[-_.]?5\.6-luna/i, 0.2, 1.2, 0.02, 0.25),
  price('gpt-5.6', /gpt[-_.]?5\.6/i, 5, 30, 0.5, 6.25),
  price('gpt-5.4-pro', /gpt[-_.]?5\.[45]-pro/i, 30, 180, 30, 30),
  price('gpt-5.5', /gpt[-_.]?5\.5/i, 5, 30, 0.5, 5),
  price('gpt-5.4-mini', /gpt[-_.]?5\.4-mini/i, 0.75, 4.5, 0.075, 0.75),
  price('gpt-5.4-nano', /gpt[-_.]?5\.4-nano/i, 0.2, 1.25, 0.02, 0.2),
  price('gpt-5.4', /gpt[-_.]?5\.4/i, 2.5, 15, 0.25, 2.5),
  price('gpt-5.2-pro', /gpt[-_.]?5\.2-pro/i, 21, 168, 21, 21),
  price('gpt-5.2', /gpt[-_.]?5\.[23]/i, 1.75, 14, 0.175, 1.75),
  price('gpt-5-pro', /gpt[-_.]?5-pro/i, 15, 120, 15, 15),
  price('gpt-5-nano', /gpt[-_.]?5[-_.]?nano/i, 0.05, 0.4, 0.005, 0.05),
  price('gpt-5-mini', /gpt[-_.]?5(?:\.1)?(?:-codex)?[-_.]?mini/i, 0.25, 2, 0.025, 0.25),
  price('gpt-5', /gpt[-_.]?5(?:$|[-_.])/i, 1.25, 10, 0.125, 1.25),
  price('luna', /(?:^|[-_/.])luna(?:$|[-_.\d])/i, 0.1, 0.5, 0.01, 0.125),
  price('o4-mini', /(?:^|[-_/.])o4[-_.]?mini/i, 1.1, 4.4, 0.275, 1.1),
  price('o3-pro', /(?:^|[-_/.])o3[-_.]?pro/i, 20, 80, 20, 20),
  price('o3-mini', /(?:^|[-_/.])o3[-_.]?mini/i, 1.1, 4.4, 0.55, 1.1),
  price('o3', /(?:^|[-_/.])o3(?:$|[-_.])/i, 2, 8, 0.5, 2),
  price('gpt-4.1-nano', /gpt[-_.]?4\.1[-_.]?nano/i, 0.1, 0.4, 0.025, 0.1),
  price('gpt-4.1-mini', /gpt[-_.]?4\.1[-_.]?mini/i, 0.4, 1.6, 0.1, 0.4),
  price('gpt-4.1', /gpt[-_.]?4\.1(?:$|[-_.])/i, 2, 8, 0.5, 2),
  price('gpt-4o-mini', /gpt[-_.]?4o[-_.]?mini/i, 0.15, 0.6, 0.075, 0.15),
  price('gpt-4o', /gpt[-_.]?4o(?:$|[-_.])/i, 2.5, 10, 1.25, 2.5),

  // DeepSeek, off-peak: https://api-docs.deepseek.com/quick_start/pricing
  price('deepseek-v4-pro', /deepseek[-_.]?v4-pro/i, 0.66, 1.98, 0.022, 0.66),
  price('deepseek-reasoner', /deepseek[-_.]?(?:r1|reasoner)/i, 0.55, 2.19, 0.14, 0.55),
  price('deepseek-v3', /deepseek[-_.]?(?:v3|chat)/i, 0.27, 1.1, 0.07, 0.27),
  price('deepseek', /deepseek/i, 0.15, 0.6, 0.003, 0.15),

  // Qwen (approximate; depends on the host)
  price('qwen', /qwen/i, 0.4, 1.2, 0.1, 0.4),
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
  const dailyProviderTokens = new Map<string, Map<Provider, MutableTokenBucket>>();
  const endDayMs = utcDayStartMs(ts);
  const rawStartDayMs = utcDayStartMs(windowStart);
  const minStartDayMs = endDayMs - (MAX_STATS_WINDOW_DAYS - 1) * MS_PER_DAY;
  const startDayMs = Math.max(rawStartDayMs, minStartDayMs);
  for (let dayMs = startDayMs; dayMs <= endDayMs; dayMs += MS_PER_DAY) {
    dailyMap.set(formatUtcDay(dayMs), createMutableTokenBucket());
  }

  const recordUsage = (
    provider: Provider,
    model: string,
    createdAt: number,
    delta: UsageDelta,
  ): void => {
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

    const dailyBucket = dailyMap.get(formatUtcDay(createdAt));
    if (dailyBucket) {
      addToBucket(dailyBucket, delta);
      const day = formatUtcDay(createdAt);
      const providers = dailyProviderTokens.get(day) ?? new Map<Provider, MutableTokenBucket>();
      dailyProviderTokens.set(day, providers);
      const dayProviderBucket = providers.get(provider) ?? createMutableTokenBucket();
      providers.set(provider, dayProviderBucket);
      addToBucket(dayProviderBucket, delta);
    }
  };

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

      recordUsage(provider, model, event.created_at, delta);
    }
  }

  if (input.imported) {
    toolCalls += input.imported.toolCalls;
    errors += input.imported.errors;
    for (const row of input.imported.tools) {
      const toolEntry = getOrCreateTool(byToolMap, sanitizeLabel(row.tool));
      toolEntry.calls += row.calls;
      toolEntry.errors += row.errors;
    }
    for (const row of input.imported.usage) {
      const model = sanitizeLabel(row.model ?? 'unknown');
      if (row.estimatedCostUsd === 0) {
        unpricedModelsSet.add(model);
      }
      recordUsage(resolveImportedProvider(row.provider), model, row.startedAt, {
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        turns: row.turns,
        reportedCostUsd: 0,
        estimatedCostUsd: row.estimatedCostUsd,
      });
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
    byProvider: Array.from(dailyProviderTokens.get(day) ?? [], ([provider, providerBucket]) => ({
      provider,
      totalTokens: finalizeTokenBucket(providerBucket).totalTokens,
    }))
      .filter((row) => row.totalTokens > 0)
      .sort((a, b) => compareAscii(a.provider, b.provider)),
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

/**
 * Maps dashboard provider labels to protocol providers. Agents the protocol does
 * not know (Antigravity, Gemini CLI) fall back to `shell`: paired apps reject a
 * response that carries an unknown provider.
 */
function resolveImportedProvider(raw: string): Provider {
  return raw === 'claude' || raw === 'claude-code' ? 'claude_code' : resolveProvider(raw);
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

/** Per-provider daily totals, aligned with `daily`; providers without tokens are left out. */
export function splitDailyByProvider(
  daily: readonly StatsDailyRow[],
): { provider: Provider; totals: number[] }[] {
  const providers = new Set(
    daily.flatMap((row) => (row.byProvider ?? []).map((part) => part.provider)),
  );
  return [...providers].sort(compareAscii).map((provider) => ({
    provider,
    totals: daily.map(
      (row) => row.byProvider?.find((part) => part.provider === provider)?.totalTokens ?? 0,
    ),
  }));
}
