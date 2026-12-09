import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb, resetSqliteClient } from "@/lib/db";

const cookieValue = vi.hoisted(() => ({ current: undefined as string | undefined }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "hx_session" && cookieValue.current !== undefined
        ? { name, value: cookieValue.current }
        : undefined,
  }),
}));

const {
  DEFAULT_LOCAL_PROJECT_NAME,
  LOCAL_USER_EMAIL,
  SESSION_COOKIE,
  createUser,
  ensureLocalUser,
  getSession,
  isAuthRequired,
  signIn,
  signOut,
  signUp,
  validateSessionToken,
} = await import("./session");
const { hashSessionToken } = await import("./password");

function insertSession(
  userId: string,
  rawToken: string,
  overrides: { expiresAt?: string; revokedAt?: string | null } = {},
) {
  const db = getDb();
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO hx_sessions (id, user_id, token_hash, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    userId,
    hashSessionToken(rawToken),
    overrides.expiresAt ?? new Date(Date.now() + 60_000).toISOString(),
    overrides.revokedAt ?? null,
    now,
  );
  return id;
}

beforeEach(() => {
  resetSqliteClient();
  cookieValue.current = undefined;
  delete process.env.HEXTRAIL_AUTH_MODE;
  delete process.env.HEXTRAIL_PASSWORD;
});

afterEach(() => {
  resetSqliteClient();
  delete process.env.HEXTRAIL_AUTH_MODE;
  delete process.env.HEXTRAIL_PASSWORD;
});

describe("zero-login local mode", () => {
  it("defaults to local mode (isAuthRequired = false)", () => {
    expect(isAuthRequired()).toBe(false);
  });

  it("auto-provisions local user and default project when no cookie is present", async () => {
    const session = await getSession();
    expect(session).not.toBeNull();
    expect(session?.sessionId).toBe("local");
    expect(session?.user.email).toBe(LOCAL_USER_EMAIL);

    const db = getDb();
    const projects = db
      .prepare(`SELECT name FROM hx_projects WHERE owner_id = ?`)
      .all(session!.user.id) as { name: string }[];
    expect(projects.map((p) => p.name)).toEqual([DEFAULT_LOCAL_PROJECT_NAME]);

    // Calling ensureLocalUser again is idempotent.
    const second = ensureLocalUser();
    expect(second.id).toBe(session!.user.id);
    const projectsAfter = db
      .prepare(`SELECT name FROM hx_projects WHERE owner_id = ?`)
      .all(session!.user.id) as { name: string }[];
    expect(projectsAfter).toHaveLength(1);
  });

  it("still honors a valid hx_session cookie in local mode", async () => {
    const user = await createUser("custom@example.test", "supersecret123", "Custom");
    const token = "a".repeat(43);
    const sessionId = insertSession(user.id, token);
    cookieValue.current = token;

    const session = await getSession();
    expect(session?.sessionId).toBe(sessionId);
    expect(session?.user.id).toBe(user.id);
    expect(session?.user.email).toBe("custom@example.test");
  });
});

describe("required auth mode & HEXTRAIL_PASSWORD", () => {
  it("enables auth when HEXTRAIL_AUTH_MODE=required", async () => {
    process.env.HEXTRAIL_AUTH_MODE = "required";
    expect(isAuthRequired()).toBe(true);
    await expect(getSession()).resolves.toBeNull();
  });

  it("enables auth when HEXTRAIL_PASSWORD is set and accepts it for local account", async () => {
    process.env.HEXTRAIL_PASSWORD = "my-selfhost-password";
    expect(isAuthRequired()).toBe(true);
    await expect(getSession()).resolves.toBeNull();

    const wrong = await signIn(LOCAL_USER_EMAIL, "wrong");
    expect(wrong.ok).toBe(false);

    const right = await signIn(LOCAL_USER_EMAIL, "my-selfhost-password");
    expect(right.ok).toBe(true);
    expect(right.user?.email).toBe(LOCAL_USER_EMAIL);
    expect(right.token).toBeDefined();

    cookieValue.current = right.token;
    const session = await getSession();
    expect(session?.user.email).toBe(LOCAL_USER_EMAIL);
  });

  it("returns null for an unknown token when auth is required", async () => {
    process.env.HEXTRAIL_AUTH_MODE = "required";
    cookieValue.current = "c".repeat(43);
    await expect(getSession()).resolves.toBeNull();
  });
});

describe("validateSessionToken", () => {
  it("rejects a token that is too short to be real", async () => {
    await expect(validateSessionToken("short")).resolves.toBeNull();
    await expect(validateSessionToken("")).resolves.toBeNull();
  });

  it("accepts a live session and looks it up by SHA-256 hash", async () => {
    const user = await createUser("user@example.test", "password123", "User");
    const token = "e".repeat(43);
    const sessionId = insertSession(user.id, token);

    const session = await validateSessionToken(token);
    expect(session?.sessionId).toBe(sessionId);
    expect(session?.user.id).toBe(user.id);

    // Raw token is never stored in hx_sessions.
    const db = getDb();
    const row = db
      .prepare(`SELECT token_hash FROM hx_sessions WHERE id = ?`)
      .get(sessionId) as { token_hash: string };
    expect(row.token_hash).toBe(hashSessionToken(token));
    expect(row.token_hash).not.toBe(token);
  });

  it("rejects an expired session", async () => {
    const user = await createUser("exp@example.test", "password123");
    const token = "f".repeat(43);
    insertSession(user.id, token, {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await expect(validateSessionToken(token)).resolves.toBeNull();
  });

  it("rejects a revoked session even when unexpired", async () => {
    const user = await createUser("rev@example.test", "password123");
    const token = "g".repeat(43);
    insertSession(user.id, token, { revokedAt: new Date().toISOString() });
    await expect(validateSessionToken(token)).resolves.toBeNull();
  });

  it("supports signUp, duplicate email detection, signIn, and signOut", async () => {
    const first = await signUp("alice@example.test", "password123", "Alice");
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const dup = await signUp("ALICE@EXAMPLE.TEST", "password123", "Alice 2");
    expect(dup).toEqual({ ok: false, reason: "email_taken" });

    expect(await validateSessionToken(first.token)).not.toBeNull();
    await signOut(first.token);
    expect(await validateSessionToken(first.token)).toBeNull();

    const login = await signIn("alice@example.test", "password123");
    expect(login.ok).toBe(true);
  });
});

describe("SESSION_COOKIE", () => {
  it("is the documented name", () => {
    expect(SESSION_COOKIE).toBe("hx_session");
  });
});
