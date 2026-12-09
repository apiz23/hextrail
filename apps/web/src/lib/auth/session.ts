import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

import { SESSION_COOKIE, isAuthRequired } from "@/lib/auth/cookie";
import {
  SESSION_TTL_MS,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  safeEqual,
  verifyPassword,
} from "@/lib/auth/password";
import { getDb, isUniqueConstraintError } from "@/lib/db";

/**
 * Local-first session authentication backed directly by SQLite (`hx_users`,
 * `hx_sessions`).
 *
 * LOCAL MODE (default, `isAuthRequired() === false`):
 *   - If a valid `hx_session` cookie is present, it is honored.
 *   - Otherwise, `getSession()` returns the local auto-session
 *     (`local@hextrail.local`), creating the user and default `"Local AI Agents"`
 *     project idempotently on first access.
 *
 * SELF-HOSTED LOCK MODE (`HEXTRAIL_AUTH_MODE=required` or `HEXTRAIL_PASSWORD`):
 *   - `getSession()` strictly requires a valid `hx_session` cookie and returns
 *     `null` otherwise.
 *   - Every query remains scoped by `session.user.id`.
 */

export { SESSION_COOKIE, isAuthRequired };

export const LOCAL_USER_EMAIL = "local@hextrail.local";
export const LOCAL_USER_DISPLAY_NAME = "Local Developer";
export const DEFAULT_LOCAL_PROJECT_NAME = "Local AI Agents";

export interface SessionUser {
  id: string;
  email: string;
  displayName: string | null;
}

export interface Session {
  user: SessionUser;
  sessionId: string;
}

interface SessionJoinRow {
  id: string;
  expires_at: string;
  revoked_at: string | null;
  user_id: string | null;
  user_email: string | null;
  user_display_name: string | null;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string | null;
}

/**
 * Idempotently creates/returns the default local user (`local@hextrail.local`)
 * and ensures a default `"Local AI Agents"` project exists when the user has 0
 * projects.
 */
export function ensureLocalUser(): SessionUser {
  const db = getDb();
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    let user = db
      .prepare(
        `SELECT id, email, display_name FROM hx_users WHERE email = ?`,
      )
      .get(LOCAL_USER_EMAIL) as
      | { id: string; email: string; display_name: string | null }
      | undefined;

    if (!user) {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO hx_users (
          id, email, password_hash, display_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        LOCAL_USER_EMAIL,
        "!local-auto-session!",
        LOCAL_USER_DISPLAY_NAME,
        now,
        now,
      );
      user = {
        id,
        email: LOCAL_USER_EMAIL,
        display_name: LOCAL_USER_DISPLAY_NAME,
      };
    }

    const projectCount = db
      .prepare(`SELECT COUNT(*) AS count FROM hx_projects WHERE owner_id = ?`)
      .get(user.id) as { count: number } | undefined;

    if (Number(projectCount?.count ?? 0) === 0) {
      db.prepare(
        `INSERT INTO hx_projects (
          id, owner_id, name, description, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        randomUUID(),
        user.id,
        DEFAULT_LOCAL_PROJECT_NAME,
        "Default local project for AI agent traces and synced coding sessions.",
        now,
        now,
      );
    }

    db.exec("COMMIT");

    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback failure.
    }
    throw err;
  }
}

/**
 * Resolves the current session from the request cookie.
 *
 * - If a valid `hx_session` cookie exists, always returns that session.
 * - Else if `!isAuthRequired()`, returns the local auto-session.
 * - Else returns `null`.
 */
export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const rawToken = store.get(SESSION_COOKIE)?.value;

  if (rawToken) {
    const validated = await validateSessionToken(rawToken);
    if (validated) return validated;
  }

  if (!isAuthRequired()) {
    return {
      sessionId: "local",
      user: ensureLocalUser(),
    };
  }

  return null;
}

/**
 * Strictly validates a raw session token against SQLite (`hx_sessions`).
 *
 * Separated from `getSession` so tests and callers can exercise strict cookie
 * validation independent of `isAuthRequired()`.
 */
export async function validateSessionToken(
  rawToken: string,
): Promise<Session | null> {
  if (!rawToken || rawToken.length < 20) return null;

  const tokenHash = hashSessionToken(rawToken);
  try {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT
           s.id,
           s.expires_at,
           s.revoked_at,
           u.id AS user_id,
           u.email AS user_email,
           u.display_name AS user_display_name
         FROM hx_sessions s
         LEFT JOIN hx_users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as SessionJoinRow | undefined;

    if (!row) return null;
    if (row.revoked_at !== null) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    if (!row.user_id || !row.user_email) return null;

    return {
      sessionId: row.id,
      user: {
        id: row.user_id,
        email: row.user_email,
        displayName: row.user_display_name,
      },
    };
  } catch {
    return null;
  }
}

export interface SignInResult {
  ok: boolean;
  /** Raw token — set as a cookie by the caller. Never persisted in this form. */
  token?: string;
  expiresAt?: Date;
  user?: SessionUser;
}

function issueSession(user: SessionUser): SignInResult {
  const db = getDb();
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO hx_sessions (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    user.id,
    hashSessionToken(token),
    expiresAt.toISOString(),
    now,
  );

  return {
    ok: true,
    token,
    expiresAt,
    user,
  };
}

/**
 * Verifies credentials and creates a session.
 *
 * Returns `{ ok: false }` for both "no such user" and "wrong password", and
 * runs a bcrypt comparison in the first case too, so neither the response body
 * nor the response time reveals whether an email is registered.
 */
export async function signIn(
  email: string,
  password: string,
): Promise<SignInResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const configuredPassword = process.env.HEXTRAIL_PASSWORD?.trim();

  if (
    configuredPassword &&
    normalizedEmail === LOCAL_USER_EMAIL &&
    safeEqual(password, configuredPassword)
  ) {
    const localUser = ensureLocalUser();
    return issueSession(localUser);
  }

  const db = getDb();
  const user = db
    .prepare(
      `SELECT id, email, password_hash, display_name
       FROM hx_users
       WHERE email = ?`,
    )
    .get(normalizedEmail) as UserRow | undefined;

  const isBcryptHash =
    typeof user?.password_hash === "string" &&
    user.password_hash.startsWith("$2");
  const valid = await verifyPassword(
    password,
    isBcryptHash ? user!.password_hash : null,
  );
  if (!valid || !user) return { ok: false };

  return issueSession({
    id: user.id,
    email: user.email,
    displayName: user.display_name,
  });
}

/** Revokes a session by its raw token. Idempotent. */
export async function signOut(rawToken: string): Promise<void> {
  if (!rawToken) return;
  const db = getDb();
  db.prepare(
    `UPDATE hx_sessions
     SET revoked_at = ?
     WHERE token_hash = ? AND revoked_at IS NULL`,
  ).run(new Date().toISOString(), hashSessionToken(rawToken));
}

export type SignUpResult =
  | { ok: true; token: string; expiresAt: Date; user: SessionUser }
  | { ok: false; reason: "email_taken" };

/**
 * Registers a new user and immediately creates a session.
 * Returns `{ ok: false, reason: "email_taken" }` on duplicate email.
 */
export async function signUp(
  email: string,
  password: string,
  displayName?: string,
): Promise<SignUpResult> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const id = randomUUID();
  const cleanName = displayName?.trim() || null;

  try {
    db.prepare(
      `INSERT INTO hx_users (
        id, email, password_hash, display_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, normalizedEmail, passwordHash, cleanName, now, now);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { ok: false, reason: "email_taken" };
    }
    throw new Error(
      `user creation failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const user: SessionUser = {
    id,
    email: normalizedEmail,
    displayName: cleanName,
  };
  const issued = issueSession(user);

  return {
    ok: true,
    token: issued.token!,
    expiresAt: issued.expiresAt!,
    user,
  };
}

/**
 * Creates a user with a hashed password. Used by scripts and tests.
 */
export async function createUser(
  email: string,
  password: string,
  displayName?: string,
): Promise<SessionUser> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const id = randomUUID();
  const cleanName = displayName ?? null;

  db.prepare(
    `INSERT INTO hx_users (
      id, email, password_hash, display_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, normalizedEmail, passwordHash, cleanName, now, now);

  return {
    id,
    email: normalizedEmail,
    displayName: cleanName,
  };
}

/**
 * Timing-safe check that a session token matches an expected hash.
 */
export function tokenMatchesHash(rawToken: string, hash: string): boolean {
  return safeEqual(hashSessionToken(rawToken), hash);
}
