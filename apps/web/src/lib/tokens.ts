export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/**
 * All prompt tokens. Stored input already includes cache reads and writes, so
 * they are not added again. Some external senders report cache apart from
 * input; then the cache sum can be the larger number.
 */
export function promptTokens(counts: TokenCounts): number {
  return Math.max(
    counts.inputTokens,
    (counts.cacheReadTokens ?? 0) + (counts.cacheWriteTokens ?? 0),
  );
}

/** Prompt plus output tokens, with every token counted once. */
export function totalTokens(counts: TokenCounts): number {
  return promptTokens(counts) + counts.outputTokens;
}

/** Prompt tokens that were neither read from nor written to the cache. */
export function uncachedInputTokens(counts: TokenCounts): number {
  return (
    promptTokens(counts) -
    (counts.cacheReadTokens ?? 0) -
    (counts.cacheWriteTokens ?? 0)
  );
}

/** SQL twin of `totalTokens` for `hx_traces` rows aliased as `t`. */
export const TRACE_TOTAL_TOKENS_SQL = `MAX(
             COALESCE(t.total_input_tokens, 0),
             COALESCE(t.total_cache_read_tokens, 0) + COALESCE(t.total_cache_write_tokens, 0)
           ) + COALESCE(t.total_output_tokens, 0)`;
