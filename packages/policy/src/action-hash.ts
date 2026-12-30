import { createHash } from 'node:crypto';
import type { PolicyRequest } from './types.js';

/**
 * SHA-256 over tool + canonical JSON args + cwd.
 * Byte-compatible with the Phase 1 contract skeleton — do not change the algorithm.
 */
export function actionHash(req: PolicyRequest): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(req.inputJson);
  } catch {
    parsed = req.inputJson;
  }
  const canon = JSON.stringify(stable(parsed));
  return createHash('sha256').update(`${req.tool}\n${canon}\n${req.cwd}`).digest('hex');
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(value).sort()) {
      out[k] = stable((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}
