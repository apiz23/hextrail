/**
 * Built-in LLM pricing estimator (USD per 1M tokens) with prompt-cache support.
 *
 * Used as a fallback when a span includes `model` + token counts without an
 * explicit `costUsd` attribute. Local/open-weight models (Ollama, Llama, Qwen,
 * Mistral, LM Studio) default to $0.
 */

export interface CustomModelPrice {
  id?: string;
  label: string;
  provider?: string;
  /** Case-insensitive regex pattern matched against model identifiers. */
  pattern: string;
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
  /** Claude 1-hour cache writes; `cacheWritePer1M` is the 5-minute rate. */
  cacheWrite1hPer1M?: number;
  /** Rates for a whole request once its prompt is longer than `aboveInputTokens`. */
  longPrompt?: LongPromptRates;
}

export interface LongPromptRates {
  aboveInputTokens: number;
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  cacheWritePer1M: number;
  cacheWrite1hPer1M?: number;
}

export interface CostOptions {
  /**
   * Set when the token counts belong to one API request. Long-prompt rates
   * depend on the size of a single prompt, so they never apply to sums.
   */
  singleRequest?: boolean;
  /** Part of `cacheWriteTokens` that was written with the 1-hour duration. */
  cacheWrite1hTokens?: number;
}

export interface CostBreakdown {
  totalCostUsd: number;
  inputCostUsd: number;
  outputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWriteCostUsd: number;
  cacheSavingsUsd: number;
}

interface CompiledModelPrice {
  match: RegExp;
  rawPattern: string;
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  cacheWritePer1M: number;
  cacheWrite1hPer1M: number;
  longPrompt?: LongPromptRates;
}

type ExtraRates = Pick<CustomModelPrice, "cacheWrite1hPer1M" | "longPrompt">;

function price(
  provider: string,
  id: string,
  label: string,
  pattern: string,
  [inputPer1M, outputPer1M, cacheReadPer1M, cacheWritePer1M = inputPer1M]: readonly [
    input: number,
    output: number,
    cacheRead: number,
    cacheWrite?: number,
  ],
  extra: ExtraRates = {},
): CustomModelPrice {
  return {
    id,
    label,
    provider,
    pattern,
    inputPer1M,
    outputPer1M,
    cacheReadPer1M,
    cacheWritePer1M,
    ...extra,
  };
}

/** Claude cache writes cost 1.25x input for 5 minutes and 2x input for 1 hour. */
function claude(
  id: string,
  label: string,
  pattern: string,
  [input, output, cacheRead]: readonly [input: number, output: number, cacheRead: number],
  longPrompt?: LongPromptRates,
): CustomModelPrice {
  return price("Anthropic", id, label, pattern, [input, output, cacheRead, input * 1.25], {
    cacheWrite1hPer1M: input * 2,
    ...(longPrompt ? { longPrompt } : {}),
  });
}

/** OpenAI requests above 272K input tokens: 2x input and cache rates, 1.5x output. */
function openAiLong(
  id: string,
  label: string,
  pattern: string,
  [input, output, cacheRead, cacheWrite = input]: readonly [
    input: number,
    output: number,
    cacheRead: number,
    cacheWrite?: number,
  ],
): CustomModelPrice {
  return price("OpenAI", id, label, pattern, [input, output, cacheRead, cacheWrite], {
    longPrompt: {
      aboveInputTokens: 272_000,
      inputPer1M: input * 2,
      outputPer1M: output * 1.5,
      cacheReadPer1M: cacheRead * 2,
      cacheWritePer1M: cacheWrite * 2,
    },
  });
}

/**
 * Default model pricing catalog (USD per 1M tokens).
 * Ordered from most specific pattern to least specific fallback.
 */
export const DEFAULT_MODEL_PRICING: readonly CustomModelPrice[] = [
  // Local runtime prefixes (ensure e.g. `ollama/deepseek-r1` stays $0)
  price("Local", "local-runtime-prefix", "Local Runtime Prefix (Ollama / LM Studio)", "^(?:ollama|lmstudio|local)[:/]", [0, 0, 0]),

  // OpenAI - https://developers.openai.com/api/docs/pricing
  openAiLong("gpt-6.2-astra", "GPT-6.2 / 6.3 Astra", "gpt-6\\.[23]-astra", [8, 40, 0.4, 10]),
  openAiLong("gpt-6-astra", "GPT-6 Astra", "gpt-6(?:\\.\\d+)?-astra", [10, 50, 1, 12.5]),
  openAiLong("gpt-6-terra", "GPT-6.1 Terra", "gpt-6(?:\\.\\d+)?-terra", [1, 5, 0.05, 1.25]),
  openAiLong("gpt-6-luna", "GPT-6 Luna", "gpt-6(?:\\.\\d+)?-luna", [0.1, 0.5, 0.01, 0.125]),
  openAiLong("gpt-6-sol", "GPT-6 Sol", "gpt-6-sol", [2, 10, 0.2, 2.5]),
  openAiLong("gpt-6.1-sol", "GPT-6.1 / 6.2 Sol", "gpt-6\\.\\d+-sol", [2, 10, 0.1, 2.5]),
  openAiLong("gpt-6-fallback", "GPT-6 (Fallback, Sol rate)", "gpt-6", [2, 10, 0.1, 2.5]),
  openAiLong("gpt-5.6-terra", "GPT-5.6 Terra", "gpt-5\\.6-terra", [2, 12, 0.2, 2.5]),
  openAiLong("gpt-5.6-luna", "GPT-5.6 Luna", "gpt-5\\.6-luna", [0.2, 1.2, 0.02, 0.25]),
  openAiLong("gpt-5.6-sol", "GPT-5.6 Sol", "gpt-5\\.6", [5, 30, 0.5, 6.25]),
  openAiLong("gpt-5.4-pro", "GPT-5.4 / 5.5 Pro", "gpt-5\\.[45]-pro", [30, 180, 30]),
  openAiLong("gpt-5.5", "GPT-5.5", "gpt-5\\.5", [5, 30, 0.5]),
  price("OpenAI", "gpt-5.4-mini", "GPT-5.4 mini", "gpt-5\\.4-mini", [0.75, 4.5, 0.075]),
  price("OpenAI", "gpt-5.4-nano", "GPT-5.4 nano", "gpt-5\\.4-nano", [0.2, 1.25, 0.02]),
  openAiLong("gpt-5.4", "GPT-5.4", "gpt-5\\.4", [2.5, 15, 0.25]),
  price("OpenAI", "gpt-5.2-pro", "GPT-5.2 Pro", "gpt-5\\.2-pro", [21, 168, 21]),
  price("OpenAI", "gpt-5.2", "GPT-5.2 / 5.3 Codex", "gpt-5\\.[23]", [1.75, 14, 0.175]),
  price("OpenAI", "gpt-5-pro", "GPT-5 Pro", "gpt-5-pro", [15, 120, 15]),
  price("OpenAI", "gpt-5-nano", "GPT-5 nano", "gpt-5-nano", [0.05, 0.4, 0.005]),
  price("OpenAI", "gpt-5-mini", "GPT-5 mini", "gpt-5(?:\\.1)?(?:-codex)?-mini", [0.25, 2, 0.025]),
  price("OpenAI", "gpt-5", "GPT-5 / 5.1", "gpt-5", [1.25, 10, 0.125]),
  price("OpenAI", "gpt-4.1-nano", "GPT-4.1 nano", "gpt-4\\.1-nano", [0.1, 0.4, 0.025]),
  price("OpenAI", "gpt-4.1-mini", "GPT-4.1 mini", "gpt-4\\.1-mini", [0.4, 1.6, 0.1]),
  price("OpenAI", "gpt-4.1", "GPT-4.1", "gpt-4\\.1", [2, 8, 0.5]),
  price("OpenAI", "gpt-4o-mini", "GPT-4o mini", "gpt-4o-mini", [0.15, 0.6, 0.075]),
  price("OpenAI", "gpt-4o", "GPT-4o", "gpt-4o", [2.5, 10, 1.25]),
  price("OpenAI", "o3-pro", "o3-pro", "\\bo3-pro\\b", [20, 80, 20]),
  price("OpenAI", "o3-mini", "o3-mini", "\\bo3-mini\\b", [1.1, 4.4, 0.55]),
  price("OpenAI", "o3", "o3", "\\bo3\\b", [2, 8, 0.5]),
  price("OpenAI", "o4-mini", "o4-mini", "\\bo4-mini\\b", [1.1, 4.4, 0.275]),
  price("OpenAI", "codex-mini", "Codex mini", "codex-mini", [1.5, 6, 0.375]),

  // Anthropic - https://platform.claude.com/docs/en/about-claude/pricing
  claude("claude-fable-5.2", "Claude Fable / Mythos 5.2", "claude-(?:fable|mythos)-5[.-]2\\b", [8, 40, 0.2]),
  claude("claude-fable-5.1", "Claude Fable / Mythos 5.1", "claude-(?:fable|mythos)-5[.-]1\\b", [10, 50, 0.25]),
  claude("claude-fable-5", "Claude Fable / Mythos 5", "claude-(?:fable|mythos)-5(?![.-]\\d\\b)", [10, 50, 1]),
  claude("claude-opus-5.5", "Claude Opus 5.5 / 5.6", "claude-opus-5[.-][56]\\b", [4, 20, 0.2]),
  claude("claude-opus-5", "Claude Opus 5", "claude-opus-5(?![.-]\\d\\b)", [5, 25, 0.5]),
  claude("claude-opus-4.5", "Claude Opus 4.5 - 4.8", "claude-(?:opus-4[.-][5-8]\\b|4[.-][5-8]-opus)", [5, 25, 0.5]),
  claude("claude-opus-4", "Claude Opus 4 / 4.1", "claude-(?:opus-4|4(?:[.-]\\d+)?-opus)", [15, 75, 1.5]),
  claude("claude-sonnet-5.5", "Claude Sonnet 5.5 / 5.6", "claude-sonnet-5[.-][56]\\b", [2, 10, 0.1]),
  claude("claude-sonnet-5", "Claude Sonnet 5", "claude-sonnet-5(?![.-]\\d\\b)", [2, 10, 0.2]),
  claude("claude-sonnet-4", "Claude Sonnet 4 - 4.6", "claude-(?:sonnet-4|4(?:[.-]\\d+)?-sonnet)", [3, 15, 0.3]),
  claude("claude-3.5-sonnet", "Claude 3.5 / 3.7 Sonnet", "claude-3[.-][57]-sonnet", [3, 15, 0.3]),
  claude("claude-haiku-5.5", "Claude Haiku 5.5", "claude-haiku-5[.-]5\\b", [0.1, 0.5, 0.01], {
    aboveInputTokens: 100_000,
    inputPer1M: 0.5,
    outputPer1M: 2.5,
    cacheReadPer1M: 0.05,
    cacheWritePer1M: 0.625,
    cacheWrite1hPer1M: 1,
  }),
  claude("claude-haiku-4", "Claude Haiku 4.5", "claude-(?:haiku-4|4(?:[.-]\\d+)?-haiku)", [1, 5, 0.1]),
  claude("claude-3.5-haiku", "Claude 3.5 Haiku", "claude-3[.-]5-haiku", [0.8, 4, 0.08]),
  // Unknown versions use the rate of the current model in the family.
  claude("claude-fable-fallback", "Claude Fable / Mythos (Fallback)", "claude-(?:fable|mythos)", [8, 40, 0.2]),
  claude("claude-opus-fallback", "Claude Opus (Fallback)", "claude-opus", [4, 20, 0.2]),
  claude("claude-sonnet-fallback", "Claude Sonnet (Fallback)", "claude-sonnet", [2, 10, 0.1]),
  claude("claude-haiku-fallback", "Claude Haiku (Fallback)", "claude-haiku", [0.1, 0.5, 0.01]),

  // Google - https://ai.google.dev/gemini-api/docs/pricing
  price("Google", "gemini-4-carbon", "Gemini 4 Carbon", "gemini-(?:4-)?carbon", [4, 20, 0.2]),
  price("Google", "gemini-4-neon", "Gemini 4 Neon", "gemini-(?:4-)?neon", [3, 15, 0.15]),
  price("Google", "gemini-4-hydrogen", "Gemini 4 Hydrogen", "gemini-(?:4-)?hydrogen", [1.5, 7.5, 0.075]),
  price("Google", "gemini-helium", "Gemini Helium", "gemini-(?:4-)?helium", [1.5, 7.5, 0.075]),
  price("Google", "gemini-4", "Gemini 4 (Fallback, Hydrogen rate)", "gemini-4", [1.5, 7.5, 0.075]),
  price("Google", "gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", "gemini-3\\.5-flash-lite", [0.3, 2.5, 0.03]),
  price("Google", "gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", "gemini-3.*flash-lite", [0.25, 1.5, 0.025]),
  // Rate from 2027-01-01. The introductory rate, half of this, ends 2026-12-31.
  price("Google", "gemini-3.8-flash", "Gemini 3.6 / 3.8 Flash", "gemini-3\\.[68]-flash", [1.5, 7.5, 0.15]),
  price("Google", "gemini-3-flash", "Gemini 3 Flash", "gemini-3.*flash", [0.5, 3, 0.05]),
  price("Google", "gemini-3", "Gemini 3 / 3.1 Pro", "gemini-3", [2, 12, 0.2], {
    longPrompt: {
      aboveInputTokens: 200_000,
      inputPer1M: 4,
      outputPer1M: 18,
      cacheReadPer1M: 0.4,
      cacheWritePer1M: 4,
    },
  }),
  price("Google", "gemini-2.5-flash-lite", "Gemini 2.5 Flash-Lite", "gemini-2\\.5-flash-lite", [0.1, 0.4, 0.01]),
  price("Google", "gemini-2.5-flash", "Gemini 2.5 Flash", "gemini-2\\.5-flash", [0.3, 2.5, 0.03]),
  price("Google", "gemini-2.5-pro", "Gemini 2.5 Pro", "gemini-2\\.5-pro", [1.25, 10, 0.125], {
    longPrompt: {
      aboveInputTokens: 200_000,
      inputPer1M: 2.5,
      outputPer1M: 15,
      cacheReadPer1M: 0.25,
      cacheWritePer1M: 2.5,
    },
  }),
  // Retired models keep their last known rate.
  price("Google", "gemini-2.0-flash", "Gemini 2.0 Flash", "gemini-2\\.0-flash", [0.1, 0.4, 0.025]),
  price("Google", "gemini-1.5-pro", "Gemini 1.5 Pro", "gemini-1\\.5-pro", [1.25, 5, 0.3125]),
  price("Google", "gemini-1.5-flash", "Gemini 1.5 Flash", "gemini-1\\.5-flash", [0.075, 0.3, 0.01875]),

  // DeepSeek - https://api-docs.deepseek.com/quick_start/pricing
  // Off-peak rates. Weekday peak hours (01:00-04:00, 06:00-10:00 UTC) cost double.
  price("DeepSeek", "deepseek-v4-pro", "DeepSeek V4 Pro (off-peak)", "deepseek-v4-pro", [0.66, 1.98, 0.022]),
  price("DeepSeek", "deepseek-r1", "DeepSeek R1 / Reasoner (retired)", "deepseek-(?:r1|reasoner)", [0.55, 2.19, 0.14]),
  price("DeepSeek", "deepseek-v3", "DeepSeek V3 / Chat (retired)", "deepseek-(?:v3|chat)", [0.27, 1.1, 0.07]),
  price("DeepSeek", "deepseek-fallback", "DeepSeek Flash (off-peak)", "deepseek", [0.15, 0.6, 0.003]),

  // Local / Open-Weight
  price("Local", "local-open-weight", "Local / Open-Weight Models", "ollama|llama|qwen|mistral|local|lmstudio", [0, 0, 0]),
];

function compileRate(entry: CustomModelPrice): CompiledModelPrice {
  let match: RegExp;
  try {
    match = new RegExp(entry.pattern, "i");
  } catch {
    const escaped = entry.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    match = new RegExp(escaped, "i");
  }

  const inputPer1M = Math.max(0, Number.isFinite(entry.inputPer1M) ? entry.inputPer1M : 0);
  const outputPer1M = Math.max(0, Number.isFinite(entry.outputPer1M) ? entry.outputPer1M : 0);
  const cacheReadPer1M =
    typeof entry.cacheReadPer1M === "number" && Number.isFinite(entry.cacheReadPer1M)
      ? Math.max(0, entry.cacheReadPer1M)
      : inputPer1M;
  const cacheWritePer1M =
    typeof entry.cacheWritePer1M === "number" && Number.isFinite(entry.cacheWritePer1M)
      ? Math.max(0, entry.cacheWritePer1M)
      : inputPer1M;
  const cacheWrite1hPer1M =
    typeof entry.cacheWrite1hPer1M === "number" && Number.isFinite(entry.cacheWrite1hPer1M)
      ? Math.max(0, entry.cacheWrite1hPer1M)
      : cacheWritePer1M;

  return {
    match,
    rawPattern: entry.pattern,
    inputPer1M,
    outputPer1M,
    cacheReadPer1M,
    cacheWritePer1M,
    cacheWrite1hPer1M,
    ...(entry.longPrompt ? { longPrompt: entry.longPrompt } : {}),
  };
}

export const MODEL_PRICING: readonly CompiledModelPrice[] =
  DEFAULT_MODEL_PRICING.map(compileRate);

function findModelPrice(
  model: string,
  customRates?: readonly CustomModelPrice[],
): CompiledModelPrice | null {
  if (customRates && customRates.length > 0) {
    for (const custom of customRates) {
      if (!custom.pattern) continue;
      const compiled = compileRate(custom);
      if (compiled.match.test(model)) return compiled;
    }
  }

  return MODEL_PRICING.find((entry) => entry.match.test(model)) ?? null;
}

function safeTokens(n?: number | null): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Computes a full per-component cost breakdown including prompt-cache savings.
 *
 * `inputTokens` represents total input tokens (including cached read/write
 * subsets). Uncached input tokens are derived as
 * `Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens)`.
 */
export function estimateCostBreakdown(
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  explicitCostUsd?: number | null,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  customRates?: readonly CustomModelPrice[],
  options: CostOptions = {},
): CostBreakdown {
  const safeInput = safeTokens(inputTokens);
  const safeOutput = safeTokens(outputTokens);
  const safeCacheRead = safeTokens(cacheReadTokens);
  const safeCacheWrite = safeTokens(cacheWriteTokens);

  const base = model ? findModelPrice(model, customRates) : null;
  const longPrompt =
    options.singleRequest && base?.longPrompt && safeInput > base.longPrompt.aboveInputTokens
      ? base.longPrompt
      : null;
  const matched = longPrompt ?? base;

  if (
    typeof explicitCostUsd === "number" &&
    Number.isFinite(explicitCostUsd) &&
    explicitCostUsd >= 0
  ) {
    const cacheSavingsUsd = matched
      ? Math.max(
          0,
          (safeCacheRead / 1_000_000) * (matched.inputPer1M - matched.cacheReadPer1M) -
            (safeCacheWrite / 1_000_000) * (matched.cacheWritePer1M - matched.inputPer1M),
        )
      : 0;
    return {
      totalCostUsd: explicitCostUsd,
      inputCostUsd: 0,
      outputCostUsd: 0,
      cacheReadCostUsd: 0,
      cacheWriteCostUsd: 0,
      cacheSavingsUsd,
    };
  }

  if (
    !matched ||
    (safeInput <= 0 && safeOutput <= 0 && safeCacheRead <= 0 && safeCacheWrite <= 0)
  ) {
    return {
      totalCostUsd: 0,
      inputCostUsd: 0,
      outputCostUsd: 0,
      cacheReadCostUsd: 0,
      cacheWriteCostUsd: 0,
      cacheSavingsUsd: 0,
    };
  }

  const uncachedInput = Math.max(0, safeInput - safeCacheRead - safeCacheWrite);
  const inputCostUsd = (uncachedInput / 1_000_000) * matched.inputPer1M;
  const outputCostUsd = (safeOutput / 1_000_000) * matched.outputPer1M;
  const cacheReadCostUsd = (safeCacheRead / 1_000_000) * matched.cacheReadPer1M;
  const cacheWrite1h = Math.min(safeTokens(options.cacheWrite1hTokens), safeCacheWrite);
  const cacheWriteCostUsd =
    ((safeCacheWrite - cacheWrite1h) / 1_000_000) * matched.cacheWritePer1M +
    (cacheWrite1h / 1_000_000) * (matched.cacheWrite1hPer1M ?? matched.cacheWritePer1M);
  const totalCostUsd =
    inputCostUsd + outputCostUsd + cacheReadCostUsd + cacheWriteCostUsd;

  const billableInputTokens = uncachedInput + safeCacheRead + safeCacheWrite;
  const withoutCacheCost =
    (billableInputTokens / 1_000_000) * matched.inputPer1M + outputCostUsd;
  const cacheSavingsUsd = Math.max(0, withoutCacheCost - totalCostUsd);

  return {
    totalCostUsd,
    inputCostUsd,
    outputCostUsd,
    cacheReadCostUsd,
    cacheWriteCostUsd,
    cacheSavingsUsd,
  };
}

/**
 * Estimates total span cost in USD.
 * Backward compatible when called with 3 or 4 arguments.
 */
export function estimateSpanCostUsd(
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  explicitCostUsd?: number | null,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  customRates?: readonly CustomModelPrice[],
  options?: CostOptions,
): number {
  return estimateCostBreakdown(
    model,
    inputTokens,
    outputTokens,
    explicitCostUsd,
    cacheReadTokens,
    cacheWriteTokens,
    customRates,
    options,
  ).totalCostUsd;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000_000) {
    return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(n));
}
