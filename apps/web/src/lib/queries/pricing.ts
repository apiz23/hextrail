/**
 * Built-in LLM pricing estimator (USD per 1M tokens).
 *
 * Used as a fallback when a span includes `model` + token counts without an
 * explicit `costUsd` attribute. Local/open-weight models (Ollama, Llama) default
 * to $0.
 */

interface ModelPrice {
  match: RegExp;
  inputPer1M: number;
  outputPer1M: number;
}

const MODEL_PRICING: readonly ModelPrice[] = [
  { match: /gpt-4o-mini/i, inputPer1M: 0.15, outputPer1M: 0.6 },
  { match: /gpt-4o/i, inputPer1M: 2.5, outputPer1M: 10.0 },
  { match: /gpt-4\.1-mini/i, inputPer1M: 0.4, outputPer1M: 1.6 },
  { match: /gpt-4\.1/i, inputPer1M: 2.0, outputPer1M: 8.0 },
  { match: /o3-mini|o4-mini/i, inputPer1M: 1.1, outputPer1M: 4.4 },
  { match: /claude-3[.-]5-haiku|claude-haiku/i, inputPer1M: 0.8, outputPer1M: 4.0 },
  { match: /claude-3[.-]5-sonnet|claude-3[.-]7-sonnet|claude-sonnet/i, inputPer1M: 3.0, outputPer1M: 15.0 },
  { match: /claude-opus/i, inputPer1M: 15.0, outputPer1M: 75.0 },
  { match: /gemini-2\.5-flash|gemini-2\.0-flash|gemini-1\.5-flash/i, inputPer1M: 0.15, outputPer1M: 0.6 },
  { match: /gemini-2\.5-pro|gemini-1\.5-pro/i, inputPer1M: 1.25, outputPer1M: 5.0 },
  { match: /deepseek/i, inputPer1M: 0.27, outputPer1M: 1.1 },
  { match: /ollama|llama|qwen|mistral|local/i, inputPer1M: 0, outputPer1M: 0 },
];

export function estimateSpanCostUsd(
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  explicitCostUsd?: number | null,
): number {
  if (
    typeof explicitCostUsd === "number" &&
    Number.isFinite(explicitCostUsd) &&
    explicitCostUsd >= 0
  ) {
    return explicitCostUsd;
  }
  if (!model || (inputTokens <= 0 && outputTokens <= 0)) return 0;

  const matched = MODEL_PRICING.find((entry) => entry.match.test(model));
  if (!matched) return 0;

  return (
    (inputTokens / 1_000_000) * matched.inputPer1M +
    (outputTokens / 1_000_000) * matched.outputPer1M
  );
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}
