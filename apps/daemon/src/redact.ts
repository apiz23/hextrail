import { redactSecrets } from '@hextrail/policy';

/**
 * Recursively applies `@hextrail/policy`'s `redactSecrets` to every string
 * inside an arbitrary JSON-serializable value without mutating the input.
 */
export function redactValue<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(v);
    }
    return out as T;
  }
  return value;
}

export { redactSecrets };
