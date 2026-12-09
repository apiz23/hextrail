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
}

/**
 * Default model pricing catalog (USD per 1M tokens).
 * Ordered from most specific pattern to least specific fallback.
 */
export const DEFAULT_MODEL_PRICING: readonly CustomModelPrice[] = [
  // Local runtime prefixes (ensure e.g. `ollama/deepseek-r1` stays $0)
  {
    id: "local-runtime-prefix",
    label: "Local Runtime Prefix (Ollama / LM Studio)",
    provider: "Local",
    pattern: "^(?:ollama|lmstudio|local)[:/]",
    inputPer1M: 0,
    outputPer1M: 0,
    cacheReadPer1M: 0,
    cacheWritePer1M: 0,
  },

  // OpenAI
  {
    id: "gpt-5-mini",
    label: "GPT-5 mini",
    provider: "OpenAI",
    pattern: "gpt-5-mini",
    inputPer1M: 0.25,
    outputPer1M: 2.0,
    cacheReadPer1M: 0.025,
    cacheWritePer1M: 0.25,
  },
  {
    id: "gpt-5",
    label: "GPT-5",
    provider: "OpenAI",
    pattern: "gpt-5",
    inputPer1M: 1.25,
    outputPer1M: 10.0,
    cacheReadPer1M: 0.125,
    cacheWritePer1M: 1.25,
  },
  {
    id: "gpt-4.1-nano",
    label: "GPT-4.1 nano",
    provider: "OpenAI",
    pattern: "gpt-4\\.1-nano",
    inputPer1M: 0.1,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.025,
    cacheWritePer1M: 0.1,
  },
  {
    id: "gpt-4.1-mini",
    label: "GPT-4.1 mini",
    provider: "OpenAI",
    pattern: "gpt-4\\.1-mini",
    inputPer1M: 0.4,
    outputPer1M: 1.6,
    cacheReadPer1M: 0.1,
    cacheWritePer1M: 0.4,
  },
  {
    id: "gpt-4.1",
    label: "GPT-4.1",
    provider: "OpenAI",
    pattern: "gpt-4\\.1",
    inputPer1M: 2.0,
    outputPer1M: 8.0,
    cacheReadPer1M: 0.5,
    cacheWritePer1M: 2.0,
  },
  {
    id: "gpt-4o-mini",
    label: "GPT-4o mini",
    provider: "OpenAI",
    pattern: "gpt-4o-mini",
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cacheReadPer1M: 0.075,
    cacheWritePer1M: 0.15,
  },
  {
    id: "gpt-4o",
    label: "GPT-4o",
    provider: "OpenAI",
    pattern: "gpt-4o",
    inputPer1M: 2.5,
    outputPer1M: 10.0,
    cacheReadPer1M: 1.25,
    cacheWritePer1M: 2.5,
  },
  {
    id: "o3-mini",
    label: "o3-mini",
    provider: "OpenAI",
    pattern: "\\bo3-mini\\b",
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.55,
    cacheWritePer1M: 1.1,
  },
  {
    id: "o3",
    label: "o3",
    provider: "OpenAI",
    pattern: "\\bo3\\b",
    inputPer1M: 2.0,
    outputPer1M: 8.0,
    cacheReadPer1M: 0.5,
    cacheWritePer1M: 2.0,
  },
  {
    id: "o4-mini",
    label: "o4-mini",
    provider: "OpenAI",
    pattern: "\\bo4-mini\\b",
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.275,
    cacheWritePer1M: 1.1,
  },
  {
    id: "codex-mini",
    label: "Codex mini",
    provider: "OpenAI",
    pattern: "codex-mini",
    inputPer1M: 1.5,
    outputPer1M: 6.0,
    cacheReadPer1M: 0.375,
    cacheWritePer1M: 1.5,
  },

  // Anthropic
  {
    id: "claude-opus-4",
    label: "Claude Opus 4",
    provider: "Anthropic",
    pattern: "claude-(?:opus-4|4(?:\\.\\d+)?-opus)",
    inputPer1M: 15.0,
    outputPer1M: 75.0,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
  },
  {
    id: "claude-sonnet-4",
    label: "Claude Sonnet 4",
    provider: "Anthropic",
    pattern: "claude-(?:sonnet-4|4(?:\\.\\d+)?-sonnet)",
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
  },
  {
    id: "claude-haiku-4",
    label: "Claude Haiku 4",
    provider: "Anthropic",
    pattern: "claude-(?:haiku-4|4(?:\\.\\d+)?-haiku)",
    inputPer1M: 1.0,
    outputPer1M: 5.0,
    cacheReadPer1M: 0.1,
    cacheWritePer1M: 1.25,
  },
  {
    id: "claude-3.7-sonnet",
    label: "Claude 3.7 Sonnet",
    provider: "Anthropic",
    pattern: "claude-3[.-]7-sonnet",
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
  },
  {
    id: "claude-3.5-sonnet",
    label: "Claude 3.5 Sonnet",
    provider: "Anthropic",
    pattern: "claude-3[.-]5-sonnet",
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
  },
  {
    id: "claude-3.5-haiku",
    label: "Claude 3.5 Haiku",
    provider: "Anthropic",
    pattern: "claude-3[.-]5-haiku",
    inputPer1M: 0.8,
    outputPer1M: 4.0,
    cacheReadPer1M: 0.08,
    cacheWritePer1M: 1.0,
  },
  {
    id: "claude-opus-fallback",
    label: "Claude Opus (Fallback)",
    provider: "Anthropic",
    pattern: "claude-opus",
    inputPer1M: 15.0,
    outputPer1M: 75.0,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
  },
  {
    id: "claude-sonnet-fallback",
    label: "Claude Sonnet (Fallback)",
    provider: "Anthropic",
    pattern: "claude-sonnet",
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
  },
  {
    id: "claude-haiku-fallback",
    label: "Claude Haiku (Fallback)",
    provider: "Anthropic",
    pattern: "claude-haiku",
    inputPer1M: 0.8,
    outputPer1M: 4.0,
    cacheReadPer1M: 0.08,
    cacheWritePer1M: 1.0,
  },

  // Google
  {
    id: "gemini-4-flash",
    label: "Gemini 4 Flash (Est.)",
    provider: "Google",
    pattern: "gemini-4.*flash",
    inputPer1M: 0.3,
    outputPer1M: 1.5,
    cacheReadPer1M: 0.075,
    cacheWritePer1M: 0.3,
  },
  {
    id: "gemini-4",
    label: "Gemini 4 (Est.)",
    provider: "Google",
    pattern: "gemini-4",
    inputPer1M: 2.0,
    outputPer1M: 12.0,
    cacheReadPer1M: 0.5,
    cacheWritePer1M: 2.0,
  },
  {
    id: "gemini-3-flash",
    label: "Gemini 3 Flash (Est.)",
    provider: "Google",
    pattern: "gemini-3.*flash",
    inputPer1M: 0.25,
    outputPer1M: 1.25,
    cacheReadPer1M: 0.0625,
    cacheWritePer1M: 0.25,
  },
  {
    id: "gemini-3",
    label: "Gemini 3 (Est.)",
    provider: "Google",
    pattern: "gemini-3",
    inputPer1M: 1.5,
    outputPer1M: 10.0,
    cacheReadPer1M: 0.375,
    cacheWritePer1M: 1.5,
  },
  {
    id: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash-Lite",
    provider: "Google",
    pattern: "gemini-2\\.5-flash-lite",
    inputPer1M: 0.1,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.025,
    cacheWritePer1M: 0.1,
  },
  {
    id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    provider: "Google",
    pattern: "gemini-2\\.5-flash",
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cacheReadPer1M: 0.0375,
    cacheWritePer1M: 0.15,
  },
  {
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    provider: "Google",
    pattern: "gemini-2\\.5-pro",
    inputPer1M: 1.25,
    outputPer1M: 10.0,
    cacheReadPer1M: 0.3125,
    cacheWritePer1M: 1.25,
  },
  {
    id: "gemini-2.0-flash",
    label: "Gemini 2.0 Flash",
    provider: "Google",
    pattern: "gemini-2\\.0-flash",
    inputPer1M: 0.1,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.025,
    cacheWritePer1M: 0.1,
  },
  {
    id: "gemini-1.5-pro",
    label: "Gemini 1.5 Pro",
    provider: "Google",
    pattern: "gemini-1\\.5-pro",
    inputPer1M: 1.25,
    outputPer1M: 5.0,
    cacheReadPer1M: 0.3125,
    cacheWritePer1M: 1.25,
  },
  {
    id: "gemini-1.5-flash",
    label: "Gemini 1.5 Flash",
    provider: "Google",
    pattern: "gemini-1\\.5-flash",
    inputPer1M: 0.075,
    outputPer1M: 0.3,
    cacheReadPer1M: 0.01875,
    cacheWritePer1M: 0.075,
  },

  // DeepSeek
  {
    id: "deepseek-r1",
    label: "DeepSeek R1 / Reasoner",
    provider: "DeepSeek",
    pattern: "deepseek-(?:r1|reasoner)",
    inputPer1M: 0.55,
    outputPer1M: 2.19,
    cacheReadPer1M: 0.14,
    cacheWritePer1M: 0.55,
  },
  {
    id: "deepseek-v3",
    label: "DeepSeek V3 / Chat",
    provider: "DeepSeek",
    pattern: "deepseek-(?:v3|chat)",
    inputPer1M: 0.27,
    outputPer1M: 1.1,
    cacheReadPer1M: 0.07,
    cacheWritePer1M: 0.27,
  },
  {
    id: "deepseek-fallback",
    label: "DeepSeek (Fallback)",
    provider: "DeepSeek",
    pattern: "deepseek",
    inputPer1M: 0.27,
    outputPer1M: 1.1,
    cacheReadPer1M: 0.07,
    cacheWritePer1M: 0.27,
  },

  // Local / Open-Weight
  {
    id: "local-open-weight",
    label: "Local / Open-Weight Models",
    provider: "Local",
    pattern: "ollama|llama|qwen|mistral|local|lmstudio",
    inputPer1M: 0,
    outputPer1M: 0,
    cacheReadPer1M: 0,
    cacheWritePer1M: 0,
  },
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

  return {
    match,
    rawPattern: entry.pattern,
    inputPer1M,
    outputPer1M,
    cacheReadPer1M,
    cacheWritePer1M,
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
): CostBreakdown {
  const safeInput = safeTokens(inputTokens);
  const safeOutput = safeTokens(outputTokens);
  const safeCacheRead = safeTokens(cacheReadTokens);
  const safeCacheWrite = safeTokens(cacheWriteTokens);

  const matched = model ? findModelPrice(model, customRates) : null;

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
  const cacheWriteCostUsd = (safeCacheWrite / 1_000_000) * matched.cacheWritePer1M;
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
): number {
  return estimateCostBreakdown(
    model,
    inputTokens,
    outputTokens,
    explicitCostUsd,
    cacheReadTokens,
    cacheWriteTokens,
    customRates,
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
