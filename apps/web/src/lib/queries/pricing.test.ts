import { describe, expect, it } from "vitest";

import {
  DEFAULT_MODEL_PRICING,
  estimateCostBreakdown,
  estimateSpanCostUsd,
  formatTokenCount,
  formatUsd,
  type CustomModelPrice,
} from "./pricing";

describe("pricing", () => {
  describe("estimateSpanCostUsd backward compatibility (3 & 4 args)", () => {
    it("computes standard input/output cost with 3 args", () => {
      const cost = estimateSpanCostUsd("gpt-4o", 1_000_000, 500_000);
      // 1M * $2.50 + 0.5M * $10.00 = $7.50
      expect(cost).toBeCloseTo(7.5, 6);
    });

    it("returns explicitCostUsd when provided as 4th arg (including 0)", () => {
      expect(estimateSpanCostUsd("claude-opus-4", 1_000_000, 1_000_000, 0.42)).toBe(0.42);
      expect(estimateSpanCostUsd("claude-opus-4", 1_000_000, 1_000_000, 0)).toBe(0);
    });

    it("falls back to model rates when explicitCostUsd is null, undefined, or negative", () => {
      const expected = 2.5 + 10.0;
      expect(estimateSpanCostUsd("gpt-4o", 1_000_000, 1_000_000, null)).toBeCloseTo(expected, 6);
      expect(estimateSpanCostUsd("gpt-4o", 1_000_000, 1_000_000, undefined)).toBeCloseTo(
        expected,
        6,
      );
      expect(estimateSpanCostUsd("gpt-4o", 1_000_000, 1_000_000, -1)).toBeCloseTo(expected, 6);
    });

    it("returns 0 for unknown or null models and zero tokens", () => {
      expect(estimateSpanCostUsd(null, 10_000, 10_000)).toBe(0);
      expect(estimateSpanCostUsd("unknown-model-xyz", 10_000, 10_000)).toBe(0);
      expect(estimateSpanCostUsd("gpt-4o", 0, 0)).toBe(0);
    });
  });

  describe("provider model coverage and specificity", () => {
    it("distinguishes OpenAI model variants accurately", () => {
      expect(estimateSpanCostUsd("gpt-5", 1_000_000, 1_000_000)).toBeCloseTo(11.25, 6);
      expect(estimateSpanCostUsd("gpt-5-mini", 1_000_000, 1_000_000)).toBeCloseTo(2.25, 6);
      expect(estimateSpanCostUsd("gpt-4.1", 1_000_000, 1_000_000)).toBeCloseTo(10.0, 6);
      expect(estimateSpanCostUsd("gpt-4.1-mini", 1_000_000, 1_000_000)).toBeCloseTo(2.0, 6);
      expect(estimateSpanCostUsd("gpt-4.1-nano", 1_000_000, 1_000_000)).toBeCloseTo(0.5, 6);
      expect(estimateSpanCostUsd("gpt-4o-mini", 1_000_000, 1_000_000)).toBeCloseTo(0.75, 6);
      expect(estimateSpanCostUsd("o3", 1_000_000, 1_000_000)).toBeCloseTo(10.0, 6);
      expect(estimateSpanCostUsd("o3-mini", 1_000_000, 1_000_000)).toBeCloseTo(5.5, 6);
      expect(estimateSpanCostUsd("o4-mini", 1_000_000, 1_000_000)).toBeCloseTo(5.5, 6);
      expect(estimateSpanCostUsd("codex-mini-latest", 1_000_000, 1_000_000)).toBeCloseTo(7.5, 6);
    });

    it("matches Anthropic Claude 4, 3.7, 3.5, and fallback families", () => {
      expect(estimateSpanCostUsd("claude-opus-4-20250514", 1_000_000, 1_000_000)).toBeCloseTo(
        90.0,
        6,
      );
      expect(estimateSpanCostUsd("claude-4-opus", 1_000_000, 1_000_000)).toBeCloseTo(90.0, 6);
      expect(estimateSpanCostUsd("claude-sonnet-4-20250514", 1_000_000, 1_000_000)).toBeCloseTo(
        18.0,
        6,
      );
      expect(estimateSpanCostUsd("claude-4-sonnet", 1_000_000, 1_000_000)).toBeCloseTo(18.0, 6);
      expect(estimateSpanCostUsd("claude-3-7-sonnet", 1_000_000, 1_000_000)).toBeCloseTo(18.0, 6);
      expect(estimateSpanCostUsd("claude-3-5-sonnet", 1_000_000, 1_000_000)).toBeCloseTo(18.0, 6);
      expect(estimateSpanCostUsd("claude-3-5-haiku", 1_000_000, 1_000_000)).toBeCloseTo(4.8, 6);
      expect(estimateSpanCostUsd("claude-haiku-4-5", 1_000_000, 1_000_000)).toBeCloseTo(6.0, 6);
      expect(estimateSpanCostUsd("claude-opus", 1_000_000, 1_000_000)).toBeCloseTo(90.0, 6);
      expect(estimateSpanCostUsd("claude-sonnet", 1_000_000, 1_000_000)).toBeCloseTo(18.0, 6);
    });

    it("matches Google Gemini 1.5, 2.0, 2.5, 3, and 4 models", () => {
      expect(estimateSpanCostUsd("gemini-2.5-flash-lite", 1_000_000, 1_000_000)).toBeCloseTo(
        0.5,
        6,
      );
      expect(estimateSpanCostUsd("gemini-2.5-flash", 1_000_000, 1_000_000)).toBeCloseTo(0.75, 6);
      expect(estimateSpanCostUsd("gemini-2.5-pro", 1_000_000, 1_000_000)).toBeCloseTo(11.25, 6);
      expect(estimateSpanCostUsd("gemini-2.0-flash", 1_000_000, 1_000_000)).toBeCloseTo(0.5, 6);
      expect(estimateSpanCostUsd("gemini-1.5-pro", 1_000_000, 1_000_000)).toBeCloseTo(6.25, 6);
      expect(estimateSpanCostUsd("gemini-1.5-flash", 1_000_000, 1_000_000)).toBeCloseTo(0.375, 6);
      expect(estimateSpanCostUsd("gemini-3-pro", 1_000_000, 1_000_000)).toBeGreaterThan(0);
      expect(estimateSpanCostUsd("gemini-4-hydrogen", 1_000_000, 1_000_000)).toBeGreaterThan(0);
    });

    it("matches DeepSeek R1/Reasoner and V3/Chat", () => {
      expect(estimateSpanCostUsd("deepseek-r1", 1_000_000, 1_000_000)).toBeCloseTo(2.74, 6);
      expect(estimateSpanCostUsd("deepseek-reasoner", 1_000_000, 1_000_000)).toBeCloseTo(2.74, 6);
      expect(estimateSpanCostUsd("deepseek-v3", 1_000_000, 1_000_000)).toBeCloseTo(1.37, 6);
      expect(estimateSpanCostUsd("deepseek-chat", 1_000_000, 1_000_000)).toBeCloseTo(1.37, 6);
    });

    it("prices local and open-weight models at $0", () => {
      for (const localModel of [
        "ollama/llama3.3",
        "ollama:deepseek-r1",
        "llama-3.1-70b",
        "qwen2.5-coder-32b",
        "mistral-large",
        "local-model",
        "lmstudio/qwen",
      ]) {
        expect(estimateSpanCostUsd(localModel, 1_000_000, 1_000_000)).toBe(0);
      }
    });
  });

  describe("estimateCostBreakdown and prompt cache savings", () => {
    it("computes uncached input, cache read, cache write, output, and cache savings", () => {
      // Claude Sonnet 4: input $3/1M, output $15/1M, cacheRead $0.30/1M, cacheWrite $3.75/1M
      // Total input: 1,000,000 = 100k uncached + 700k cacheRead + 200k cacheWrite
      // Output: 100k
      const b = estimateCostBreakdown(
        "claude-sonnet-4",
        1_000_000,
        100_000,
        null,
        700_000,
        200_000,
      );

      expect(b.inputCostUsd).toBeCloseTo(0.3, 6); // 0.1M * $3.00
      expect(b.cacheReadCostUsd).toBeCloseTo(0.21, 6); // 0.7M * $0.30
      expect(b.cacheWriteCostUsd).toBeCloseTo(0.75, 6); // 0.2M * $3.75
      expect(b.outputCostUsd).toBeCloseTo(1.5, 6); // 0.1M * $15.00
      expect(b.totalCostUsd).toBeCloseTo(2.76, 6);

      // Without caching: 1M * $3.00 + 0.1M * $15.00 = $4.50
      // Net savings: $4.50 - $2.76 = $1.74
      expect(b.cacheSavingsUsd).toBeCloseTo(1.74, 6);
      expect(
        estimateSpanCostUsd("claude-sonnet-4", 1_000_000, 100_000, null, 700_000, 200_000),
      ).toBeCloseTo(b.totalCostUsd, 6);
    });

    it("supports custom pricing overrides and handles invalid regex safely", () => {
      const customRates: CustomModelPrice[] = [
        {
          id: "override-gpt4o",
          label: "Custom GPT-4o",
          pattern: "gpt-4o",
          inputPer1M: 1.0,
          outputPer1M: 4.0,
          cacheReadPer1M: 0.1,
          cacheWritePer1M: 1.0,
        },
        {
          label: "Broken regex entry",
          pattern: "[unclosed",
          inputPer1M: 5.0,
          outputPer1M: 10.0,
        },
      ];

      const b = estimateCostBreakdown("gpt-4o", 1_000_000, 500_000, null, 500_000, 0, customRates);
      // 500k uncached * $1 + 500k cacheRead * $0.10 + 500k output * $4 = $0.50 + $0.05 + $2.00 = $2.55
      expect(b.totalCostUsd).toBeCloseTo(2.55, 6);
      expect(b.cacheSavingsUsd).toBeCloseTo(0.45, 6);

      // Fallback literal match on invalid regex pattern
      expect(estimateSpanCostUsd("model-[unclosed-v1", 1_000_000, 0, null, 0, 0, customRates)).toBe(
        5.0,
      );
    });
  });

  describe("DEFAULT_MODEL_PRICING catalog", () => {
    it("exports structured default pricing entries for Settings", () => {
      expect(DEFAULT_MODEL_PRICING.length).toBeGreaterThan(20);
      for (const item of DEFAULT_MODEL_PRICING) {
        expect(item.label.length).toBeGreaterThan(0);
        expect(item.pattern.length).toBeGreaterThan(0);
        expect(item.inputPer1M).toBeGreaterThanOrEqual(0);
        expect(item.outputPer1M).toBeGreaterThanOrEqual(0);
        expect(item.cacheReadPer1M).toBeGreaterThanOrEqual(0);
        expect(item.cacheWritePer1M).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe("formatters", () => {
    it("formats USD amounts cleanly", () => {
      expect(formatUsd(0)).toBe("$0.00");
      expect(formatUsd(-1)).toBe("$0.00");
      expect(formatUsd(0.0025)).toBe("$0.0025");
      expect(formatUsd(1.234)).toBe("$1.23");
    });

    it("formats token counts cleanly", () => {
      expect(formatTokenCount(0)).toBe("0");
      expect(formatTokenCount(-10)).toBe("0");
      expect(formatTokenCount(Number.NaN)).toBe("0");
      expect(formatTokenCount(820)).toBe("820");
      expect(formatTokenCount(1_000)).toBe("1K");
      expect(formatTokenCount(45_300)).toBe("45.3K");
      expect(formatTokenCount(1_200_000)).toBe("1.2M");
      expect(formatTokenCount(2_500_000_000)).toBe("2.5B");
    });
  });
});
