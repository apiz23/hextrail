import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { getSqliteClient } from "@/lib/db/sqlite";

/**
 * Server-only database client.
 *
 * LOCAL-FIRST DEFAULT:
 *   When `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are not
 *   configured (or `HEXTRAIL_DB_DRIVER=sqlite`), Hextrail runs against a local
 *   SQLite database (`.hextrail/hextrail.db`) via Node's built-in `node:sqlite`.
 *   Zero accounts, zero Docker, zero `.env` required.
 *
 * CLOUD / SUPABASE MODE:
 *   When both Supabase env vars are present (and `HEXTRAIL_DB_DRIVER` is not
 *   pinned to `sqlite`), it connects to Supabase Postgres using the
 *   service-role key.
 */
let cachedSupabase: SupabaseClient | null = null;

export function getStorageMode(): "sqlite" | "supabase" {
  if (
    process.env.HEXTRAIL_DB_DRIVER === "supabase" &&
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.SUPABASE_SERVICE_ROLE_KEY
  ) {
    return "supabase";
  }
  return "sqlite";
}

export function getServiceClient(): SupabaseClient {
  if (getStorageMode() === "sqlite") {
    return getSqliteClient() as unknown as SupabaseClient;
  }

  if (cachedSupabase) return cachedSupabase;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

  cachedSupabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedSupabase;
}
