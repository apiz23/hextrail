import { describe, expect, it } from "vitest";

import { totalTokens, uncachedInputTokens } from "./tokens";

describe("token totals", () => {
  it("does not add cache tokens again when input includes them", () => {
    const counts = {
      inputTokens: 1_000,
      outputTokens: 50,
      cacheReadTokens: 900,
      cacheWriteTokens: 60,
    };
    expect(totalTokens(counts)).toBe(1_050);
    expect(uncachedInputTokens(counts)).toBe(40);
  });

  it("keeps cache tokens when a sender reports input without them", () => {
    const counts = {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 900,
      cacheWriteTokens: 100,
    };
    expect(totalTokens(counts)).toBe(1_005);
    expect(uncachedInputTokens(counts)).toBe(0);
  });
});
