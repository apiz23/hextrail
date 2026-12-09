import "server-only";

import { randomBytes, randomUUID } from "node:crypto";

import type { SessionUser } from "@/lib/auth/session";
import { getDb, sqlInPlaceholders } from "@/lib/db";
import { hashApiKey } from "@/lib/ingestion/auth";
import { ownedProjectIds } from "@/lib/queries/traces";
import type { QueryResult } from "@/lib/queries/types";

/**
 * API key management backed directly by local SQLite (`hx_api_keys`).
 *
 * KEY FORMAT:
 *   `hx_live_` + 32 random bytes as base64url (256 bits of entropy).
 *   Only the SHA-256 hash and the 12-character display prefix are persisted.
 *
 * AUTHORIZATION:
 *   Every operation takes the authenticated `SessionUser` and scopes reads and
 *   writes to projects owned by `user.id`.
 */

export const KEY_PREFIX = "hx_live_";
export const DISPLAY_PREFIX_LENGTH = 12;
const KEY_BYTES = 32;

export function generateApiKey(): string {
  return `${KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
}

export function displayPrefix(rawKey: string): string {
  return rawKey.slice(0, DISPLAY_PREFIX_LENGTH);
}

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  projectId: string;
  projectName: string;
}

export interface CreatedApiKey {
  key: ApiKeySummary;
  rawKey: string;
}

interface ApiKeyRow {
  id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function unauthorized(): QueryResult<never> {
  return {
    ok: false,
    error: { kind: "unauthorized", message: "Not signed in." },
  };
}

function notFound(message: string): QueryResult<never> {
  return { ok: false, error: { kind: "not_found", message } };
}

function databaseError(message: string): QueryResult<never> {
  return { ok: false, error: { kind: "database", message } };
}

function toSummary(
  row: ApiKeyRow,
  projectNames: Map<string, string>,
): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    projectId: row.project_id,
    projectName: projectNames.get(row.project_id) ?? "Unknown project",
  };
}

/**
 * Lists every key belonging to the user's projects, newest first.
 * Never selects `key_hash`.
 */
export async function listApiKeys(
  user: SessionUser,
): Promise<QueryResult<ApiKeySummary[]>> {
  if (!user?.id) return unauthorized();

  const owned = await ownedProjectIds(user);
  if (!owned.ok) return owned;
  if (owned.data.length === 0) return { ok: true, data: [] };

  try {
    const db = getDb();
    const placeholders = sqlInPlaceholders(owned.data);

    const rows = db
      .prepare(
        `SELECT id, project_id, name, key_prefix, created_at, last_used_at, revoked_at
         FROM hx_api_keys
         WHERE project_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...owned.data) as unknown as ApiKeyRow[];

    const projects = db
      .prepare(`SELECT id, name FROM hx_projects WHERE owner_id = ?`)
      .all(user.id) as { id: string; name: string }[];
    const projectNames = new Map(projects.map((p) => [p.id, p.name]));

    return { ok: true, data: rows.map((row) => toSummary(row, projectNames)) };
  } catch {
    return databaseError("Could not load API keys.");
  }
}

export interface CreateApiKeyInput {
  projectId: string;
  name: string;
}

/**
 * Creates a key for one of the user's projects.
 * Verifies ownership against `hx_projects.owner_id` before inserting.
 */
export async function createApiKey(
  user: SessionUser,
  input: CreateApiKeyInput,
): Promise<QueryResult<CreatedApiKey>> {
  if (!user?.id) return unauthorized();

  const name = input.name.trim();
  if (name.length === 0) {
    return notFound("A key name is required.");
  }
  if (name.length > 100) {
    return notFound("Key name is too long (max 100).");
  }

  try {
    const db = getDb();
    const project = db
      .prepare(
        `SELECT id, name FROM hx_projects WHERE id = ? AND owner_id = ?`,
      )
      .get(input.projectId, user.id) as { id: string; name: string } | undefined;

    if (!project) return notFound("Project not found.");

    const rawKey = generateApiKey();
    const id = randomUUID();
    const keyHash = hashApiKey(rawKey);
    const keyPrefix = displayPrefix(rawKey);
    const createdAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO hx_api_keys (
        id, project_id, name, key_hash, key_prefix, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, project.id, name, keyHash, keyPrefix, createdAt);

    const created: ApiKeyRow = {
      id,
      project_id: project.id,
      name,
      key_prefix: keyPrefix,
      created_at: createdAt,
      last_used_at: null,
      revoked_at: null,
    };

    return {
      ok: true,
      data: {
        key: toSummary(created, new Map([[project.id, project.name]])),
        rawKey,
      },
    };
  } catch {
    return databaseError("Could not create the API key.");
  }
}

/**
 * Revokes a key immediately (idempotent and ownership-scoped).
 */
export async function revokeApiKey(
  user: SessionUser,
  keyId: string,
): Promise<QueryResult<{ id: string; revokedAt: string }>> {
  if (!user?.id) return unauthorized();

  const owned = await ownedProjectIds(user);
  if (!owned.ok) return owned;
  if (owned.data.length === 0) return notFound("API key not found.");

  try {
    const db = getDb();
    const placeholders = sqlInPlaceholders(owned.data);

    const existing = db
      .prepare(
        `SELECT id, revoked_at
         FROM hx_api_keys
         WHERE id = ? AND project_id IN (${placeholders})`,
      )
      .get(keyId, ...owned.data) as
      | { id: string; revoked_at: string | null }
      | undefined;

    if (!existing) return notFound("API key not found.");

    if (existing.revoked_at) {
      return {
        ok: true,
        data: { id: existing.id, revokedAt: existing.revoked_at },
      };
    }

    const revokedAt = new Date().toISOString();
    db.prepare(
      `UPDATE hx_api_keys
       SET revoked_at = ?
       WHERE id = ? AND project_id IN (${placeholders}) AND revoked_at IS NULL`,
    ).run(revokedAt, keyId, ...owned.data);

    return { ok: true, data: { id: keyId, revokedAt } };
  } catch {
    return databaseError("Could not revoke the API key.");
  }
}
