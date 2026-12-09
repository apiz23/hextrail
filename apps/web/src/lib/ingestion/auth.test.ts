import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getDb, resetSqliteClient } from "@/lib/db";
import { authenticateApiKey, hashApiKey, readBearerToken } from "./auth";

const VALID_KEY = "hx_live_1234567890abcdefghijklmnopqrstuv";

function seedKey(rawKey: string, revokedAt: string | null = null) {
  const db = getDb();
  const now = new Date().toISOString();
  const userId = randomUUID();
  const projectId = randomUUID();
  const keyId = randomUUID();

  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, ?)`,
  ).run(userId, `${userId}@example.test`, now, now);
  db.prepare(
    `INSERT INTO hx_projects (id, owner_id, name, created_at, updated_at)
     VALUES (?, ?, 'Project 1', ?, ?)`,
  ).run(projectId, userId, now, now);
  db.prepare(
    `INSERT INTO hx_api_keys (id, project_id, name, key_hash, key_prefix, revoked_at, created_at)
     VALUES (?, ?, 'default', ?, ?, ?, ?)`,
  ).run(keyId, projectId, hashApiKey(rawKey), rawKey.slice(0, 12), revokedAt, now);

  return { userId, projectId, keyId };
}

beforeEach(() => {
  resetSqliteClient();
});

afterEach(() => {
  resetSqliteClient();
});

describe("readBearerToken", () => {
  it("extracts a bearer token", () => {
    expect(readBearerToken("Bearer abc123")).toBe("abc123");
  });

  it("is case-insensitive on the scheme", () => {
    expect(readBearerToken("bearer abc123")).toBe("abc123");
  });

  it("returns null when the header is missing", () => {
    expect(readBearerToken(null)).toBeNull();
  });

  it("returns null for a non-bearer scheme", () => {
    expect(readBearerToken("Basic abc123")).toBeNull();
  });

  it("returns null for an empty bearer value", () => {
    expect(readBearerToken("Bearer ")).toBeNull();
  });
});

describe("hashApiKey", () => {
  it("produces a 64-character hex digest", () => {
    const hash = hashApiKey(VALID_KEY);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic", () => {
    expect(hashApiKey(VALID_KEY)).toBe(hashApiKey(VALID_KEY));
  });

  it("differs for different keys", () => {
    expect(hashApiKey(VALID_KEY)).not.toBe(hashApiKey(VALID_KEY + "x"));
  });
});

describe("authenticateApiKey", () => {
  it("rejects a key without the expected prefix", async () => {
    const result = await authenticateApiKey("wrongprefix_1234567890abcdefghijklmnop");
    expect(result).toBeNull();
  });

  it("rejects a key that is too short", async () => {
    const result = await authenticateApiKey("hx_live_short");
    expect(result).toBeNull();
  });

  it("returns the project and updates last_used_at for a valid key", async () => {
    const { projectId, keyId } = seedKey(VALID_KEY);

    const result = await authenticateApiKey(VALID_KEY);
    expect(result).toEqual({ projectId, apiKeyId: keyId });

    const row = getDb()
      .prepare(`SELECT last_used_at FROM hx_api_keys WHERE id = ?`)
      .get(keyId) as { last_used_at: string | null };
    expect(row.last_used_at).not.toBeNull();
  });

  it("returns null when the key is unknown", async () => {
    expect(await authenticateApiKey(VALID_KEY)).toBeNull();
  });

  it("returns null when the key is revoked", async () => {
    seedKey(VALID_KEY, new Date().toISOString());
    expect(await authenticateApiKey(VALID_KEY)).toBeNull();
  });
});
