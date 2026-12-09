#!/usr/bin/env node
/**
 * Creates or updates a local user + session in SQLite for self-hosted auth mode.
 *
 * USAGE:
 *   pnpm --filter @hextrail/web seed:user -- --email you@example.com --password 'secret'
 */

import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? process.argv[index + 1] : fallback;
}

function resolveDbPath() {
  if (process.env.HEXTRAIL_DB_PATH?.trim()) {
    return resolve(process.env.HEXTRAIL_DB_PATH.trim());
  }
  const cwdCandidate = resolve(process.cwd(), ".hextrail", "hextrail.db");
  if (existsSync(cwdCandidate)) return cwdCandidate;
  return join(homedir(), ".hextrail", "hextrail.db");
}

const email = arg("email");
const password = arg("password");

if (!email || !password) {
  console.error(
    "Usage: node scripts/seed-demo-user.mjs --email you@example.com --password 'secret'",
  );
  process.exit(1);
}

const dbPath = resolveDbPath();
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS hx_users (
    id             TEXT PRIMARY KEY,
    email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash  TEXT NOT NULL,
    display_name   TEXT,
    avatar_url     TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hx_sessions (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES hx_users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TEXT NOT NULL,
    revoked_at  TEXT,
    created_at  TEXT NOT NULL
  );
`);

const passwordHash = await bcrypt.hash(password, 12);
const normalized = email.trim().toLowerCase();
const now = new Date().toISOString();

const existing = db
  .prepare(`SELECT id FROM hx_users WHERE email = ?`)
  .get(normalized);

let userId = existing?.id;

if (userId) {
  db.prepare(
    `UPDATE hx_users SET password_hash = ?, updated_at = ? WHERE id = ?`,
  ).run(passwordHash, now, userId);
  console.log(`Updated password for existing user ${userId}`);
} else {
  userId = randomUUID();
  db.prepare(
    `INSERT INTO hx_users (id, email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(userId, normalized, passwordHash, arg("name", "Demo user"), now, now);
  console.log(`Created user ${userId} (${normalized})`);
}

const token = randomBytes(32).toString("base64url");
const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

db.prepare(
  `INSERT INTO hx_sessions (id, user_id, token_hash, expires_at, created_at)
   VALUES (?, ?, ?, ?, ?)`,
).run(randomUUID(), userId, tokenHash, expiresAt, now);

console.log(`\nDatabase: ${dbPath}`);
console.log(`Session token (hx_session cookie value): ${token}`);
console.log(`Expires: ${expiresAt}`);
console.log(`User id: ${userId}`);
