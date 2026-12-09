import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getDb, resetSqliteClient } from "@/lib/db";
import { authenticateApiKey } from "@/lib/ingestion/auth";
import { createApiKey, revokeApiKey } from "./keys";

/**
 * Revocation takes effect immediately for ingestion, verified against real
 * in-memory SQLite.
 */

const USER_A = {
  id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  email: "a@example.test",
  displayName: "A",
};

const USER_B = {
  id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  email: "b@example.test",
  displayName: "B",
};

const PROJECT_A = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  resetSqliteClient();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, ?, ?)`,
  ).run(USER_A.id, USER_A.email, USER_A.displayName, now, now);
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, ?, ?)`,
  ).run(USER_B.id, USER_B.email, USER_B.displayName, now, now);
  db.prepare(
    `INSERT INTO hx_projects (id, owner_id, name, created_at, updated_at)
     VALUES (?, ?, 'Project A', ?, ?)`,
  ).run(PROJECT_A, USER_A.id, now, now);
});

afterEach(() => {
  resetSqliteClient();
});

describe("revocation is immediate for ingestion", () => {
  it("a freshly created key authenticates", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const auth = await authenticateApiKey(created.data.rawKey);
    expect(auth).not.toBeNull();
    expect(auth?.projectId).toBe(PROJECT_A);
  });

  it("the same key is rejected immediately after revocation", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const rawKey = created.data.rawKey;
    const keyId = created.data.key.id;

    expect(await authenticateApiKey(rawKey)).not.toBeNull();

    const revoked = await revokeApiKey(USER_A, keyId);
    expect(revoked.ok).toBe(true);

    expect(await authenticateApiKey(rawKey)).toBeNull();
  });

  it("another user cannot revoke someone else's key, and it stays live", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const revoked = await revokeApiKey(USER_B, created.data.key.id);
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.error.kind).toBe("not_found");

    expect(await authenticateApiKey(created.data.rawKey)).not.toBeNull();
  });

  it("a revoked key cannot be revived by revoking it again", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const first = await revokeApiKey(USER_A, created.data.key.id);
    const second = await revokeApiKey(USER_A, created.data.key.id);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.data.revokedAt).toBe(first.data.revokedAt);
    }
    expect(await authenticateApiKey(created.data.rawKey)).toBeNull();
  });
});
