import type { ChartConfig } from "@/components/ui/chart";
import {
  PROVIDER_KEYS,
  providerKey,
  providerKeyLabel,
  providerSeriesColor,
} from "@/components/usage/provider-colors";

/**
 * Turns rows with a `byProvider` count into one flat numeric field per provider,
 * for stacked charts. Raw ids of the same provider are added together.
 */
export function stackByProvider<T extends { byProvider: Record<string, number> }>(
  rows: readonly T[],
): { keys: string[]; config: ChartConfig; data: (T & Record<string, unknown>)[] } {
  const used = new Set<string>();
  const counted = rows.map((row) => {
    const counts: Record<string, number> = {};
    for (const [raw, count] of Object.entries(row.byProvider)) {
      const key = providerKey(raw);
      counts[key] = (counts[key] ?? 0) + count;
      if (count > 0) used.add(key);
    }
    return { row, counts };
  });

  const keys = PROVIDER_KEYS.filter((key) => used.has(key));
  return {
    keys,
    config: Object.fromEntries(
      keys.map((key) => [
        key,
        { label: providerKeyLabel(key), color: providerSeriesColor(key) },
      ]),
    ),
    data: counted.map(({ row, counts }) => ({
      ...row,
      ...Object.fromEntries(keys.map((key) => [key, counts[key] ?? 0])),
    })),
  };
}
