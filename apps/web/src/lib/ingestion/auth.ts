import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { getDb } from "@/lib/db";

/** SHA-256 hex, matching the `key_hash` column in `hx_api_keys`. */
export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export interface AuthenticatedProject {
  projectId: string;
  apiKeyId: string;
}

interface ApiKeyRow {
  id: string;
  project_id: string;
  key_hash: string;
  last_used_at: string | null;
}

/** Avoid write amplification: update `last_used_at` at most once per 5 minutes. */
const LAST_USED_DEBOUNCE_MS = 5 * 60 * 1000;

/**
 * Resolves a bearer token to the project it is allowed to write to.
 *
 * Returns null when the key is missing, malformed, unknown, or revoked.
 */
export async function authenticateApiKey(
  rawKey: string,
): Promise<AuthenticatedProject | null> {
  if (!rawKey.startsWith("hx_live_") || rawKey.length < 32) return null;

  const providedHash = hashApiKey(rawKey);

  let row: ApiKeyRow | undefined;
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
    row = db
      .prepare(
        `SELECT id, project_id, key_hash, last_used_at
         FROM hx_api_keys
         WHERE key_hash = ? AND revoked_at IS NULL`,
      )
      .get(providedHash) as ApiKeyRow | undefined;
  } catch {
    return null;
  }

  if (!row) return null;

  const a = Buffer.from(row.key_hash, "utf8");
  const b = Buffer.from(providedHash, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  const lastUsedMs = row.last_used_at ? Date.parse(row.last_used_at) : NaN;
  if (
    !Number.isFinite(lastUsedMs) ||
    Date.now() - lastUsedMs >= LAST_USED_DEBOUNCE_MS
  ) {
    try {
      db.prepare(`UPDATE hx_api_keys SET last_used_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        row.id,
      );
    } catch {
      // Best-effort telemetry; authentication still succeeds.
    }
  }

  return { projectId: row.project_id, apiKeyId: row.id };
}

/** Extracts the bearer token from an Authorization header. */
export function readBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}
