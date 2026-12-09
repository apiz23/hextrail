import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getDb, resetSqliteClient } from "@/lib/db";
import { hashApiKey } from "@/lib/ingestion/auth";
import {
  DISPLAY_PREFIX_LENGTH,
  KEY_PREFIX,
  createApiKey,
  displayPrefix,
  generateApiKey,
  listApiKeys,
  revokeApiKey,
} from "./keys";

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

function seedUsersAndProject() {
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
}

beforeEach(() => {
  resetSqliteClient();
  seedUsersAndProject();
});

afterEach(() => {
  resetSqliteClient();
});

describe("generateApiKey", () => {
  it("uses the hx_live_ prefix that ingestion authentication requires", () => {
    expect(generateApiKey().startsWith(KEY_PREFIX)).toBe(true);
    expect(KEY_PREFIX).toBe("hx_live_");
  });

  it("is long enough for the length check in authenticateApiKey", () => {
    expect(generateApiKey().length).toBeGreaterThanOrEqual(32);
  });

  it("is url-safe, so it survives an Authorization header unescaped", () => {
    const key = generateApiKey();
    expect(key).toMatch(/^hx_live_[A-Za-z0-9_-]+$/);
    expect(key).not.toContain("+");
    expect(key).not.toContain("/");
    expect(key).not.toContain("=");
  });

  it("does not repeat across many calls", () => {
    const keys = new Set(Array.from({ length: 500 }, () => generateApiKey()));
    expect(keys.size).toBe(500);
  });

  it("has no obvious structure — the suffix is not sequential or zero-padded", () => {
    const keys = Array.from({ length: 20 }, () => generateApiKey());
    const suffixes = keys.map((key) => key.slice(KEY_PREFIX.length));
    expect(new Set(suffixes.map((s) => s.slice(0, 8))).size).toBeGreaterThan(15);
  });
});

describe("displayPrefix", () => {
  it("returns a prefix inside the column's 8..16 constraint", () => {
    const prefix = displayPrefix(generateApiKey());
    expect(prefix.length).toBe(DISPLAY_PREFIX_LENGTH);
    expect(prefix.length).toBeGreaterThanOrEqual(8);
    expect(prefix.length).toBeLessThanOrEqual(16);
    expect(prefix.startsWith(KEY_PREFIX)).toBe(true);
  });

  it("leaves the vast majority of the key secret", () => {
    const key = generateApiKey();
    const prefix = displayPrefix(key);
    expect(key.slice(prefix.length).length).toBeGreaterThan(30);
  });
});

describe("hashing contract", () => {
  it("hashes to 64 hex characters, matching the key_hash constraint", () => {
    expect(hashApiKey(generateApiKey())).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic, so a stored hash can authenticate the same key", () => {
    const key = generateApiKey();
    expect(hashApiKey(key)).toBe(hashApiKey(key));
  });

  it("does not contain the raw key", () => {
    const key = generateApiKey();
    expect(hashApiKey(key)).not.toContain(key);
    expect(hashApiKey(key)).not.toContain(key.slice(KEY_PREFIX.length));
  });
});

describe("createApiKey", () => {
  it("returns the raw key once and stores only hash and prefix", async () => {
    const result = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "  agent  ",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.rawKey).toMatch(/^hx_live_[A-Za-z0-9_-]{43}$/);
    expect(result.data.key.name).toBe("agent");
    expect(result.data.key.projectName).toBe("Project A");

    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM hx_api_keys WHERE id = ?`)
      .get(result.data.key.id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(result.data.rawKey);
    expect(row.key_hash).toBe(hashApiKey(result.data.rawKey));
    expect(row.key_prefix).toBe(displayPrefix(result.data.rawKey));
  });

  it("refuses to mint a key for another user's project", async () => {
    const result = await createApiKey(USER_B, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("not_found");
  });

  it("requires a session user", async () => {
    const result = await createApiKey(
      { ...USER_A, id: "" },
      { projectId: PROJECT_A, name: "agent" },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("unauthorized");
  });

  it("rejects empty or overly long names", async () => {
    expect(
      (await createApiKey(USER_A, { projectId: PROJECT_A, name: "   " })).ok,
    ).toBe(false);
    expect(
      (
        await createApiKey(USER_A, {
          projectId: PROJECT_A,
          name: "x".repeat(101),
        })
      ).ok,
    ).toBe(false);
  });
});

describe("listApiKeys", () => {
  it("scopes keys to the user's projects and never exposes key_hash", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);

    const listA = await listApiKeys(USER_A);
    expect(listA.ok).toBe(true);
    if (!listA.ok) return;
    expect(listA.data).toHaveLength(1);
    expect(listA.data[0].projectName).toBe("Project A");
    expect(listA.data[0]).not.toHaveProperty("keyHash");
    expect(listA.data[0]).not.toHaveProperty("key_hash");

    // USER_B owns no projects, sees nothing.
    const listB = await listApiKeys(USER_B);
    expect(listB).toEqual({ ok: true, data: [] });
  });

  it("requires a session user", async () => {
    const result = await listApiKeys({ ...USER_A, id: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("unauthorized");
  });
});

describe("revokeApiKey", () => {
  it("revokes a live key idempotently and enforces ownership", async () => {
    const created = await createApiKey(USER_A, {
      projectId: PROJECT_A,
      name: "agent",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const keyId = created.data.key.id;

    // Another user cannot revoke it.
    const denied = await revokeApiKey(USER_B, keyId);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.kind).toBe("not_found");

    // Owner revokes it.
    const first = await revokeApiKey(USER_A, keyId);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(Number.isFinite(Date.parse(first.data.revokedAt))).toBe(true);

    // Second revoke preserves original timestamp.
    const second = await revokeApiKey(USER_A, keyId);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.revokedAt).toBe(first.data.revokedAt);

    // Unknown key id returns not_found.
    const missing = await revokeApiKey(USER_A, randomUUID());
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.kind).toBe("not_found");
  });
});
